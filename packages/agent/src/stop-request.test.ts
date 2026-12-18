import { describe, expect, it } from "vitest";

import { TurnReply } from "./forever/turn-reply.js";
import { isStopRequest, stopAnswer, stopConfirmation } from "./stop-request.js";

describe("isStopRequest", () => {
  it.each([
    "stop",
    "Stop",
    "STOP!!!",
    "stop.",
    "stop stop stop",
    "please stop",
    "stop it please",
    "ok, stop",
    "Stop now 🛑",
    "cancel",
    "para",
    "pare",
    "detén",
    "Arrête !",
    "stopp",
    "hör auf",
    "basta",
    "dur",
    "DURDUR",
    "İptal",
    "хватит",
    "стоп",
    "توقف",
    "بس کن",
    "बंद करो",
    "停",
    "停止",
    "やめて",
    "중지",
    "berhenti",
    "dừng lại",
  ])("%s is the Stop button", (text) => {
    expect(isStopRequest(text)).toBe(true);
  });

  it.each([
    "",
    "don't stop",
    "stop using grep and use rg instead",
    "stop?",
    "should I stop",
    "stop the server and restart it",
    "can you stop the dev server",
    "bakma",
    "wait",
    "no",
    "ok",
    "please",
    "para el script cuando termine",
    "para que sirve esto",
    "停止服务器然后重新启动它",
    "stop ".repeat(20),
  ])("%j stays a steer", (text) => {
    expect(isStopRequest(text)).toBe(false);
  });
});

describe("stopConfirmation", () => {
  it("answers in the phrase's language", () => {
    expect(stopConfirmation("dur")).toBe("Durdurdum.");
    expect(stopConfirmation("хватит")).toBe("Остановлено.");
    expect(stopConfirmation("やめて")).toBe("停止しました。");
    expect(stopConfirmation("stop")).toBe("Stopped.");
  });

  it("takes the chat's language where the phrase can be several", () => {
    expect(stopConfirmation("stop", "Turkish")).toBe("Durdurdum.");
    expect(stopConfirmation("para", "Portuguese")).toBe("Parei.");
    expect(stopConfirmation("para", "Spanish")).toBe("Me detuve.");
    // Not one the phrase can be: the phrase decides.
    expect(stopConfirmation("para", "German")).toBe("Me detuve.");
    expect(stopConfirmation("stop", "Klingon")).toBe("Stopped.");
  });
});

describe("stopAnswer", () => {
  it("lands the message and, for a sender that asked, answers and closes it", () => {
    const reply = new TurnReply();
    reply.begin("m1");

    expect(stopAnswer(reply, "stop", "m2")).toEqual([
      { type: "user_message_steered", content: "stop", messageId: "m2" },
      {
        type: "turn_answer",
        messageIds: ["m1", "m2"],
        text: "Stopped.",
        settled: true,
      },
      { type: "turn_reply", messageIds: ["m1", "m2"], text: "", failed: false },
    ]);
    // Nothing is owed after it: the Stop that follows adds no reply.
    expect(reply.take()).toBeNull();
  });

  it("goes out first with an answer the turn had already finished", () => {
    const reply = new TurnReply();
    reply.begin("m1");
    reply.textStreamed("Here it is.");
    reply.messageEnded(false);

    expect(stopAnswer(reply, "stop", "m2")[0]).toEqual({
      type: "turn_answer",
      messageIds: ["m1"],
      text: "Here it is.",
    });
  });

  it("says no line in the app's own chat, which gives no ids", () => {
    const reply = new TurnReply();
    reply.begin();

    expect(stopAnswer(reply, "stop")).toEqual([
      { type: "user_message_steered", content: "stop" },
    ]);
  });
});
