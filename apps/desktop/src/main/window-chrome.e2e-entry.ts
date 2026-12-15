import { execFile } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

import { app, BaseWindow, screen, WebContentsView } from "electron";

import { RendererHost } from "./renderer-host";
import { windowChromeOptions } from "./window-chrome-options";
import { hasOverlayGeometry, probeWindowChrome } from "./window-chrome-probe";
import {
  persistLinuxNativeFrame,
  useLinuxNativeFrame,
} from "./window-chrome-settings";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Windows: what the OS itself says is under a point of the window, and
// whether a real mouse drag there moves it. Run in PowerShell, asynchronously:
// WM_NCHITTEST is a cross-process SendMessage to this process's UI thread,
// which must keep pumping while it waits.
const WIN32 = `
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static long Hit(IntPtr h, int x, int y) { return SendMessage(h, 0x84, IntPtr.Zero, (IntPtr)((y << 16) | (x & 0xFFFF))).ToInt64(); }
}
"@
`;
const powershell = (script: string) =>
  new Promise<string>((resolve, reject) =>
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WIN32 + script],
      { timeout: 30_000 },
      (error, stdout, stderr) =>
        error
          ? reject(new Error(`${error.message}\n${stderr}`))
          : resolve(stdout.trim())
    )
  );
const hwndOf = (window: BaseWindow) => {
  const buffer = window.getNativeWindowHandle();
  return buffer.length === 8
    ? buffer.readBigUInt64LE().toString()
    : String(buffer.readUInt32LE());
};
const toScreen = (window: BaseWindow, x: number, y: number) => {
  const content = window.getContentBounds();
  return screen.dipToScreenPoint({ x: content.x + x, y: content.y + y });
};
/** WM_NCHITTEST on the top level and on the HWND under the point (2 = HTCAPTION). */
const winHitTest = async (window: BaseWindow, x: number, y: number) => {
  const point = toScreen(window, x, y);
  const out = await powershell(`
$h = [IntPtr]${hwndOf(window)}
$p = New-Object W+P; $p.X = ${point.x}; $p.Y = ${point.y}
$c = [W]::WindowFromPoint($p)
"{0}|{1}|{2}|{3}" -f [W]::Hit($h, ${point.x}, ${point.y}), [W]::Cls($c), [W]::Hit($c, ${point.x}, ${point.y}), ($c -eq $h)`);
  const [top, childClass, child, same] = out.split("|");
  return {
    top: Number(top),
    childClass,
    child: Number(child),
    same: same === "True",
  };
};
/** A real left-button drag through the OS input queue; how far the window moved. */
const winDrag = async (window: BaseWindow, x: number, y: number) => {
  const before = window.getBounds();
  const start = toScreen(window, x, y);
  await powershell(`
[W]::SetForegroundWindow([IntPtr]${hwndOf(window)}) | Out-Null
Start-Sleep -Milliseconds 200
[W]::SetCursorPos(${start.x}, ${start.y}) | Out-Null
Start-Sleep -Milliseconds 100
[W]::mouse_event(0x2, 0, 0, 0, [UIntPtr]::Zero)
for ($i = 1; $i -le 12; $i++) { Start-Sleep -Milliseconds 30; [W]::SetCursorPos(${start.x} + $i * 10, ${start.y} + $i * 5) | Out-Null }
Start-Sleep -Milliseconds 100
[W]::mouse_event(0x4, 0, 0, 0, [UIntPtr]::Zero)`);
  await sleep(300);
  const after = window.getBounds();
  window.setBounds(before);
  await sleep(200);
  return { dx: after.x - before.x, dy: after.y - before.y };
};
app.setPath("userData", process.env.CHROME_E2E_HOME!);
app.whenReady().then(async () => {
  const window = new BaseWindow({
    width: 960,
    height: 600,
    show: true,
    ...windowChromeOptions({
      platform: process.platform,
      dark: false,
      reducedTransparency: true,
      overlayHeight: 40,
      linuxMode: "overlay",
    }),
  });
  const host = new RendererHost({
    window,
    backgroundColor: "#fff",
    // Native layout probes must also advance when the desktop occludes the window.
    webPreferences: { backgroundThrottling: false },
    wire: () => {},
    readiness: { wait: async () => "ready" },
  });
  const page = pathToFileURL(process.env.CHROME_E2E_PAGE!).href;
  const geometry = () =>
    host.webContents.executeJavaScript(`(() => {
    const o = navigator.windowControlsOverlay, r = o?.getTitlebarAreaRect(), s = getComputedStyle(document.querySelector('#bar'));
    return { visible: o?.visible ?? false, x: r?.x ?? 0, width: r?.width ?? 0, height: r?.height ?? 0, windowWidth: innerWidth, left: parseFloat(s.paddingLeft), right: parseFloat(s.paddingRight), toolbar: parseFloat(s.height), events: window.geometryEvents };
  })()`);
  try {
    await host.webContents.loadURL(page);
    await sleep(250);
    const initial = await geometry();
    const winDrags: Record<string, unknown> = {};
    const probeDrag = async (stage: string) => {
      if (process.platform !== "win32") return;
      try {
        winDrags[stage] = {
          hit: await winHitTest(window, 200, 20),
          drag: await winDrag(window, 200, 20),
        };
      } catch (error) {
        winDrags[stage] = { error: String(error) };
      }
    };
    await probeDrag("initial");
    window.setSize(1040, 660);
    await sleep(250);
    const resized = await geometry();
    window.maximize();
    await sleep(250);
    const maximized = await geometry();
    window.unmaximize();
    await sleep(250);
    window.setFullScreen(true);
    await sleep(900);
    const fullscreen = await geometry();
    window.setFullScreen(false);
    await sleep(900);
    const restored = await geometry();
    const beforeSwap = await geometry();
    const swapped = await host.swap(new URL(page), {
      barrier: "subscriptions",
    });
    // The fake readiness barrier precedes Chromium's geometry event.
    // Wait for the new view's overlay before testing its CSS reservations.
    const geometryDeadline = Date.now() + 5_000;
    let afterSwap = await geometry();
    while (afterSwap.width === 0 && Date.now() < geometryDeadline) {
      await sleep(50);
      afterSwap = await geometry();
    }
    await probeDrag("afterSwap");
    const click = async (x: number, y: number) => {
      host.webContents.sendInputEvent({
        type: "mouseDown",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
      host.webContents.sendInputEvent({
        type: "mouseUp",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
      await sleep(50);
    };
    const popupClicks: string[] = [];
    for (const kind of ["popover", "dialog", "bare"]) {
      await host.webContents.executeJavaScript(
        `window.openPopup(${JSON.stringify(kind)})`
      );
      await click(500, 20);
      popupClicks.push(
        await host.webContents.executeJavaScript("window.lastDismissed")
      );
    }
    const browser = new WebContentsView({
      webPreferences: { backgroundThrottling: false },
    });
    window.contentView.addChildView(browser);
    await browser.webContents.loadURL(
      'data:text/html,<button style="position:fixed;inset:0" onclick="window.clicked=true">browser</button>'
    );
    browser.webContents.setZoomFactor(1.25);
    const browserClicks: boolean[] = [];
    for (const sidebar of [220, 80]) {
      browser.setBounds({ x: sidebar, y: 40, width: 500, height: 300 });
      // Wait for the zoomed viewport itself: occluded windows may never deliver rAF.
      await browser.webContents
        .executeJavaScript(`new Promise((resolve, reject) => {
        const deadline = performance.now() + 5000;
        const check = () => {
          const rect = document.querySelector('button').getBoundingClientRect();
          if (innerWidth === 400 && innerHeight === 240 && rect.width === 400 && rect.height === 240) resolve();
          else if (performance.now() >= deadline) reject(new Error('browser viewport did not resize'));
          else setTimeout(check, 10);
        };
        check();
      })`);
      browser.webContents.sendInputEvent({
        type: "mouseDown",
        x: 2,
        y: 2,
        button: "left",
        clickCount: 1,
      });
      browser.webContents.sendInputEvent({
        type: "mouseUp",
        x: 2,
        y: 2,
        button: "left",
        clickCount: 1,
      });
      await sleep(50);
      browserClicks.push(
        await browser.webContents.executeJavaScript("window.clicked === true")
      );
      await browser.webContents.executeJavaScript("window.clicked=false");
    }
    await probeDrag("withBrowserView");
    browser.webContents.close();
    if (process.platform === "win32") {
      // The default Windows 11 window: Mica behind a transparent page.
      const mica = new BaseWindow({
        width: 960,
        height: 600,
        x: 40,
        y: 40,
        show: true,
        ...windowChromeOptions({
          platform: "win32",
          dark: false,
          reducedTransparency: false,
          overlayHeight: 40,
        }),
      });
      const micaHost = new RendererHost({
        window: mica,
        backgroundColor: "#00000000",
        webPreferences: { backgroundThrottling: false },
        wire: () => {},
        readiness: { wait: async () => "ready" },
      });
      await micaHost.webContents.loadURL(page);
      await sleep(500);
      try {
        winDrags.mica = {
          hit: await winHitTest(mica, 200, 20),
          drag: await winDrag(mica, 200, 20),
        };
      } catch (error) {
        winDrags.mica = { error: String(error) };
      }
      micaHost.webContents.close();
      mica.destroy();
    }
    let native: unknown = null;
    if (process.platform === "linux") {
      const missing = await probeWindowChrome(async () => null);
      const full = await probeWindowChrome(async () => ({
        visible: true,
        x: 0,
        width: 100,
        height: 40,
        windowWidth: 100,
      }));
      persistLinuxNativeFrame();
      const bounds = window.getBounds();
      const replacement = new BaseWindow({
        ...bounds,
        ...windowChromeOptions({
          platform: "linux",
          dark: false,
          reducedTransparency: true,
          overlayHeight: 40,
          linuxMode: "native-frame",
        }),
      });
      native = {
        missing,
        full,
        persisted: useLinuxNativeFrame(),
        bounds: replacement.getBounds(),
        expected: bounds,
      };
      replacement.close();
    }
    fs.writeFileSync(
      process.env.CHROME_E2E_RESULT!,
      JSON.stringify({
        initial,
        resized,
        maximized,
        fullscreen,
        restored,
        beforeSwap,
        afterSwap,
        swapped,
        popupClicks,
        browserClicks,
        native,
        winDrags,
        hasGeometry: hasOverlayGeometry(initial),
      })
    );
    host.webContents.close();
    window.destroy();
    app.exit(0);
  } catch (error) {
    fs.writeFileSync(
      process.env.CHROME_E2E_RESULT!,
      JSON.stringify({ error: String(error) })
    );
    app.exit(1);
  }
});
