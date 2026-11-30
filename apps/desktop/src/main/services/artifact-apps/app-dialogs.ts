/**
 * alert, confirm, prompt and print for agent-made pages, asked here by the
 * preload (artifact-app.ts). Electron has no prompt() (it throws), titles its
 * own boxes with the bot's name, and window.print() in a view could freeze
 * the page on Windows. Each box is parented to the page's window and titled
 * with its name. A box the agent's own browser set off (in the chat preview)
 * is not shown: alert and confirm stay Chromium's (its tools answer those),
 * a prompt gets null and a print nothing, so its test never waits on one.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  app,
  BaseWindow,
  BrowserWindow,
  dialog,
  shell,
  type WebContents,
} from "electron";

import { isNotchWindow } from "../../notch/registry";
import { nativeT } from "../config/native-language";
import { safeFileName } from "./launchers";
import { agentActing, agentDrives } from "./store";

/** The window that shows `contents` (a view in it). */
const windowOf = (contents: WebContents): BaseWindow | undefined =>
  BaseWindow.getAllWindows().find(
    (w) =>
      !isNotchWindow(w) &&
      !w.isDestroyed() &&
      w.contentView.children.some(
        (v) => "webContents" in v && v.webContents === contents
      )
  );

/** A message box over `parent` when there is one. */
export const showBox = (
  parent: BaseWindow | undefined,
  options: Electron.MessageBoxOptions
): Promise<Electron.MessageBoxReturnValue> =>
  parent
    ? dialog.showMessageBox(parent, options)
    : dialog.showMessageBox(options);

/** The small page that asks for text: resolves to it, or null on Cancel. */
const ASK = `new Promise((done) => {
  const [message, value, ok, cancel] = ARGS;
  document.title = "";
  document.body.innerHTML = '<form><p></p><input><div><button type="button"></button><button type="submit"></button></div></form>';
  const s = document.createElement("style");
  s.textContent = "body{font:14px system-ui,sans-serif;margin:16px;color:#111;background:#fff}@media (prefers-color-scheme:dark){body{color:#eee;background:#222}input{color:#eee;background:#333}}p{margin:0 0 10px;white-space:pre-wrap;max-height:90px;overflow:auto}input{width:100%;box-sizing:border-box;padding:6px;font:inherit;border:1px solid #999;border-radius:4px}div{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}button{font:inherit;padding:5px 14px}";
  document.head.append(s);
  const [form, p, input, no, yes] = ["form", "p", "input", "button[type=button]", "button[type=submit]"].map((q) => document.querySelector(q));
  p.textContent = message; input.value = value; no.textContent = cancel; yes.textContent = ok;
  input.focus(); input.select();
  form.onsubmit = (e) => { e.preventDefault(); done(input.value); };
  no.onclick = () => done(null);
  addEventListener("keydown", (e) => { if (e.key === "Escape") done(null); });
})`;

const askText = (
  contents: WebContents,
  message: string,
  value: string
): Promise<string | null> => {
  const parent = windowOf(contents);
  const ask = new BrowserWindow({
    width: 420,
    height: 190,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: parent?.getTitle() ?? "",
    ...(parent ? { parent, modal: true } : {}),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: "artifact-app-prompt",
      spellcheck: false,
    },
  });
  ask.setMenu(null);
  ask.webContents.on("will-navigate", (e) => e.preventDefault());
  ask.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  ask.once("ready-to-show", () => ask.show());
  return new Promise((resolve) => {
    let answered = false;
    const answer = (text: unknown): void => {
      if (answered) return;
      answered = true;
      resolve(typeof text === "string" ? text : null);
      if (!ask.isDestroyed()) ask.close();
    };
    ask.on("closed", () => answer(null));
    contents.once("destroyed", () => answer(null));
    ask
      .loadURL(
        "data:text/html;charset=utf-8,<!doctype html><meta charset=utf-8><body>"
      )
      .then(() =>
        ask.webContents.executeJavaScript(
          // A function, so "$&" or "$'" in the page's text stays as written.
          ASK.replace("ARGS", () =>
            JSON.stringify([
              message,
              value,
              nativeT("installedAppOk"),
              nativeT("installedAppCancel"),
            ])
          )
        )
      )
      .then(answer, () => answer(null));
  });
};

export const serveDialogs = (contents: WebContents): void => {
  // In the chat preview the agent's browser drives the page too: a box shows
  // only for the user's own gesture, never at the agent (its CDP session
  // would hang on a window it cannot see).
  const forUser = (userGesture: boolean): boolean =>
    !agentActing(contents) && (!agentDrives(contents) || userGesture);
  contents.ipc.on(
    "artifact-app:dialog",
    (
      event,
      kind: unknown,
      message: unknown,
      value: unknown,
      gesture: unknown
    ) => {
      // A sync call: the page waits until returnValue is set, so it always is.
      try {
        answerDialog(
          event,
          kind,
          String(message ?? ""),
          value,
          gesture === true
        );
      } catch (error) {
        console.warn("[installed-app] dialog failed:", error);
        event.returnValue =
          kind === "prompt" ? { value: null } : { native: true };
      }
    }
  );
  const answerDialog = (
    event: Electron.IpcMainEvent,
    kind: unknown,
    text: string,
    value: unknown,
    gesture: boolean
  ): void => {
    if (event.senderFrame !== contents.mainFrame) {
      event.returnValue = { native: true };
      return;
    }
    if (kind === "prompt") {
      if (!forUser(gesture)) {
        event.returnValue = { value: null };
        return;
      }
      void askText(contents, text, String(value ?? "")).then(
        (answer) => {
          event.returnValue = { value: answer };
        },
        () => {
          event.returnValue = { value: null };
        }
      );
      return;
    }
    // Not the user's: Chromium's own box (the agent's tools answer it).
    if (!forUser(gesture) || (kind !== "alert" && kind !== "confirm")) {
      event.returnValue = { native: true };
      return;
    }
    const parent = windowOf(contents);
    const options: Electron.MessageBoxOptions = {
      type: "none",
      title: parent?.getTitle() ?? "",
      message: text,
      buttons:
        kind === "confirm"
          ? [nativeT("installedAppOk"), nativeT("installedAppCancel")]
          : [nativeT("installedAppOk")],
      defaultId: 0,
      cancelId: kind === "confirm" ? 1 : 0,
      noLink: true,
    };
    void showBox(parent, options).then(
      ({ response }) => {
        event.returnValue = {
          value: kind === "confirm" ? response === 0 : true,
        };
      },
      () => {
        event.returnValue = { value: kind === "confirm" ? false : true };
      }
    );
  };
  // The system's print dialog, never Chromium's print preview (which opened
  // hidden on Windows and froze the page). The page does not wait on it.
  contents.ipc.on("artifact-app:print", (event, gesture: unknown) => {
    if (event.senderFrame !== contents.mainFrame || !forUser(gesture === true))
      return;
    // No printer here: the page as a PDF, opened to print from there.
    const asPdf = (): void => {
      const name = safeFileName(windowOf(contents)?.getTitle() ?? "");
      const file = join(app.getPath("temp"), `${name}.pdf`);
      void contents
        .printToPDF({ printBackground: true })
        .then((pdf) => writeFile(file, pdf))
        .then(() => shell.openPath(file))
        .catch((error: unknown) =>
          console.warn("[installed-app] print to PDF failed:", error)
        );
    };
    void contents.getPrintersAsync().then(
      (printers) => {
        if (printers.length === 0) return asPdf();
        contents.print({ silent: false }, (ok, reason) => {
          if (!ok)
            console.warn("[installed-app] print did not finish:", reason);
        });
      },
      () => asPdf()
    );
  });
};
