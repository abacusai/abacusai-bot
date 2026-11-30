import { describe, expect, it } from "vitest";

import {
  guardStep,
  next,
  ONBOARDING_FLOW,
  resumeStep,
  type FlowFacts,
} from "./machine";
const facts: FlowFacts[] = [false, true].flatMap((signedIn) =>
  [false, true].flatMap((payingTier) =>
    [false, true].map((ownsBot) => ({ signedIn, payingTier, ownsBot }))
  )
);
describe("R6-T4 step machine and R6-T5 resume", () => {
  it("has six steps and resumes the retired done URL at final setup", () => {
    expect(ONBOARDING_FLOW).toEqual([
      "welcome",
      "connect",
      "connected",
      "connectors",
      "offer",
      "first-bot",
    ]);
    expect(resumeStep({ step: "done", flow: 2 })).toBe("first-bot");
    // A profile saved on the retired providers step resumes at connectors,
    // or at the welcome once signed out.
    expect(resumeStep({ step: "models", flow: 2 })).toBe("connectors");
    expect(
      guardStep(
        "connectors",
        { signedIn: false, payingTier: false, ownsBot: false },
        { signIn: null, createdBotId: null }
      )
    ).toBe("welcome");
    expect(
      guardStep(
        "done",
        { signedIn: true, payingTier: false, ownsBot: false },
        { signIn: null, createdBotId: null }
      )
    ).toBe("first-bot");
    expect(next("first-bot", { type: "next" }, facts[0]!, null)).toBe(
      "complete"
    );
  });
  it.each(facts)("covers transition branches with %j", (f) => {
    expect(next("welcome", { type: "skip" }, f, null)).toBe("ignore");
    expect(next("welcome", { type: "sign-in", attempt: "a" }, f, "a")).toBe(
      "connect"
    );
    expect(next("connect", { type: "auth-ok", attempt: "a" }, f, "a")).toBe(
      "connected"
    );
    expect(next("connect", { type: "auth-failed", attempt: "a" }, f, "a")).toBe(
      "connect"
    );
    expect(next("connect", { type: "auth-ok", attempt: "old" }, f, "a")).toBe(
      "ignore"
    );
    // No providers step: every plan goes from the welcome to connectors.
    expect(next("connected", { type: "next" }, f, null)).toBe("connectors");
    expect(next("connectors", { type: "next" }, f, null)).toBe("first-bot");
    // Only an account the platform offers it sees it, and either way it ends at the first-run screen.
    expect(
      next("connectors", { type: "next" }, { ...f, offer: true }, null)
    ).toBe("offer");
    expect(next("offer", { type: "next" }, f, null)).toBe("first-bot");
    expect(next("offer", { type: "back" }, f, null)).toBe("connectors");
    expect(guardStep("offer", f, { signIn: null, createdBotId: null })).toBe(
      f.signedIn ? "first-bot" : "welcome"
    );
    expect(next("connectors", { type: "back" }, f, null)).toBe("connected");
    expect(next("first-bot", { type: "tour" }, f, null)).toBe("complete");
    expect(next("done", { type: "next" }, f, null)).toBe("complete");
  });
  it("keeps failed attempts and own optimistic bot creation valid", () => {
    const f = { signedIn: true, payingTier: false, ownsBot: true };
    expect(
      guardStep("connect", f, {
        signIn: { status: "failed" },
        createdBotId: null,
      })
    ).toBe("connect");
    expect(guardStep("connect", f, { signIn: null, createdBotId: null })).toBe(
      "connected"
    );
    expect(
      guardStep("first-bot", f, { signIn: null, createdBotId: "client" })
    ).toBe("first-bot");
    expect(
      guardStep("first-bot", f, { signIn: null, createdBotId: null })
    ).toBe("first-bot");
  });
  it.each(ONBOARDING_FLOW)("resumes canonical %s only in flow 2", (step) => {
    expect(resumeStep({ step, flow: 2 })).toBe(
      step === "connect" ? "welcome" : step
    );
    expect(resumeStep({ step, flow: null })).toBe("welcome");
  });
});
