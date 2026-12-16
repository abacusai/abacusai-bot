// @vitest-environment jsdom
/**
 * How a Discord send presses Enter, run against a real DOM.
 *
 * Enter goes through the debugger first (pressPageKey): a composer in the
 * hidden window ignored `sendInputEvent`'s Enter once that window had been
 * shown and hidden. A second, plain Enter is pressed only while our text is
 * still in the box, so a send that went out is never posted twice; and a send
 * that does not go out says which way Enter went.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {}, net: {} }));
vi.mock("../../bring-to-front", () => ({}));
vi.mock("./messaging-config-service", () => ({}));

const { DiscordWebConnector } = await import("./discord-web-connector");

type Delivery = "sends" | "ignores";

const page = () => {
  document.body.innerHTML = `
    <ol id="list"></ol>
    <form><div role="textbox" data-slate-editor="true" contenteditable="true"></div></form>`;
  return document.querySelector<HTMLElement>('[role="textbox"]')!;
};

/** Discord as far as a send sees it: Enter posts the box, or does nothing. */
const harness = (onDebuggerEnter: Delivery, onInputEnter: Delivery) => {
  const box = page();
  const logs: string[] = [];
  const presses: string[] = [];
  let attached = false;
  const enter = (how: Delivery) => {
    if (how === "ignores") return;
    const text = box.textContent ?? "";
    if (text.length === 0) return;
    const li = document.createElement("li");
    li.id = `chat-messages-${document.querySelectorAll("li").length + 1}`;
    li.textContent = text;
    document.getElementById("list")!.append(li);
    box.textContent = "";
  };
  const connector = new DiscordWebConnector({
    onMessage: () => {},
    onState: () => {},
    onLog: (line) => logs.push(line),
  }) as unknown as {
    window: unknown;
    sendChunk: (chatId: string, text: string) => Promise<void>;
  };
  connector.window = {
    isDestroyed: () => false,
    webContents: {
      // Evaluated in this DOM, as the page would run it.
      executeJavaScript: async (code: string): Promise<unknown> =>
        Function(`return ${code}`)(),
      insertText: (text: string) => {
        box.textContent = (box.textContent ?? "") + text;
      },
      sendInputEvent: (event: { type: string; keyCode?: string }) => {
        if (event.type === "keyDown" && event.keyCode === "Return") {
          presses.push("input");
          enter(onInputEnter);
        }
      },
      debugger: {
        isAttached: () => attached,
        attach: () => {
          attached = true;
        },
        detach: () => {
          attached = false;
        },
        sendCommand: async (method: string, params: { type: string }) => {
          if (
            method === "Input.dispatchKeyEvent" &&
            params.type === "keyDown"
          ) {
            presses.push("debugger");
            enter(onDebuggerEnter);
          }
          return {};
        },
      },
    },
  };
  const posted = () =>
    [...document.querySelectorAll("li")].map((li) => li.textContent);
  return {
    send: (text: string) => connector.sendChunk("123456789", text),
    logs,
    presses,
    posted,
    attached: () => attached,
  };
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("a Discord send's Enter", () => {
  it("goes through the debugger, once, and the debugger is let go", async () => {
    const page = harness("sends", "sends");
    await page.send("good morning everyone");
    expect(page.presses).toEqual(["debugger"]);
    expect(page.posted()).toEqual(["good morning everyone"]);
    expect(page.attached()).toBe(false);
  });

  it("tries a plain Enter only while the text is still in the box", async () => {
    const page = harness("ignores", "sends");
    await page.send("good morning everyone");
    expect(page.presses).toEqual(["debugger", "input"]);
    expect(page.posted()).toEqual(["good morning everyone"]);
    expect(page.logs.join("\n")).toContain("second Enter");
  });

  it("fails, saying which way Enter went, when neither sends", async () => {
    const page = harness("ignores", "ignores");
    await expect(page.send("good morning everyone")).rejects.toThrow(
      "was typed but did not send"
    );
    expect(page.presses).toEqual(["debugger", "input"]);
    expect(page.posted()).toEqual([]);
    const line = page.logs.find((l) => l.includes("kept the text"))!;
    expect(line).toContain("via debugger");
    expect(line).not.toContain("good morning");
  });
});
