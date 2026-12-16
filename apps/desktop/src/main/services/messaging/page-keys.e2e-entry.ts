import fs from "node:fs";
import { pathToFileURL } from "node:url";

import { app, BrowserWindow } from "electron";

import { pressPageKey } from "./connector";

/**
 * A hidden chat-app window like the Discord connector's, with a composer that
 * ignores keys while it believes it is unfocused (it tracks focus and blur
 * itself, as Discord's does). Types into it the way the connector does and
 * presses Enter two ways: `sendInputEvent`, and pressPageKey.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PAGE = pathToFileURL(process.env.PAGE_KEYS_PAGE!).href;

const composer = async (win: BrowserWindow) =>
  (await win.webContents.executeJavaScript(
    `({ text: document.getElementById('box').textContent, ignored: window.ignored })`
  )) as { text: string; ignored: number };

const click = async (win: BrowserWindow) => {
  const at = (await win.webContents.executeJavaScript(
    `(() => { const r = document.getElementById('box').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`
  )) as { x: number; y: number };
  for (const type of ["mouseDown", "mouseUp"] as const)
    win.webContents.sendInputEvent({
      type,
      ...at,
      button: "left",
      clickCount: 1,
    });
  await sleep(150);
};

const trial = async (parent: BrowserWindow, shownFirst: boolean) => {
  const win = new BrowserWindow({
    show: false,
    parent,
    width: 800,
    height: 600,
    frame: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  await win.loadURL(PAGE);
  if (shownFirst) {
    // As signing in or linking the bot does: shown, used, hidden again.
    win.show();
    win.focus();
    await sleep(400);
    await click(win);
    win.hide();
    parent.focus();
    await sleep(400);
  }
  await click(win);
  win.webContents.insertText("hello");
  await sleep(200);
  const typed = await composer(win);

  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  win.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" });
  await sleep(300);
  const afterInputEvent = await composer(win);

  const via = await pressPageKey(win, "Enter");
  await sleep(300);
  const afterPageKey = await composer(win);
  const result = {
    typed: typed.text,
    afterInputEvent,
    via,
    afterPageKey,
    debuggerLeftAttached: win.webContents.debugger.isAttached(),
    hiddenWindowVisible: win.isVisible(),
    hiddenWindowFocused: win.isFocused(),
    parentFocused: parent.isFocused(),
  };
  win.destroy();
  return result;
};

app.whenReady().then(async () => {
  const parent = new BrowserWindow({ width: 600, height: 400, show: true });
  await parent.loadURL(PAGE);
  parent.focus();
  await sleep(300);
  const out = {
    neverShown: await trial(parent, false),
    shownThenHidden: await trial(parent, true),
  };
  fs.writeFileSync(process.env.PAGE_KEYS_RESULT!, JSON.stringify(out));
  app.exit(0);
});
