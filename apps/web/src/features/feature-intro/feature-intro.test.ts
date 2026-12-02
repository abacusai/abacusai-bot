import type { AbacusAccountInfo } from "@abacus-ai/contract/contracts";
import { describe, expect, it } from "vitest";

import { introLine } from "./feature-intro";

const account = (focus: AbacusAccountInfo["focus"]) =>
  ({ focus }) as AbacusAccountInfo;

describe("introLine", () => {
  it("names the user's own page, whatever their focus", () => {
    for (const focus of ["sessions", "bots", "mixed", "new", null] as const)
      expect(introLine("install_app", account(focus), true)).toBe("own");
  });

  it("shows the generic line only to users who mostly work in chats", () => {
    expect(introLine("install_app", account("sessions"), false)).toBe(
      "generic"
    );
    expect(introLine("install_app", account("mixed"), false)).toBe("generic");
    expect(introLine("install_app", account("bots"), false)).toBeNull();
    expect(introLine("install_app", account("new"), false)).toBeNull();
    expect(introLine("install_app", account(null), false)).toBeNull();
  });

  it("keeps the servers line for everyone the account turned it on for", () => {
    expect(introLine("servers", account("bots"), false)).toBe("generic");
  });

  it("has no line for a feature this build does not know", () => {
    expect(introLine("other", account("sessions"), false)).toBeNull();
  });
});
