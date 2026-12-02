import type { AbacusAccountInfo } from "@abacus-ai/contract/contracts";
import { describe, expect, it } from "vitest";

import { introLine } from "./feature-intro";

const account = (focus: AbacusAccountInfo["focus"]) =>
  ({ focus }) as AbacusAccountInfo;
/** The update the intro is due from, and pages made before and after it. */
const due = Date.parse("2026-12-03T00:00:00Z");
const before = "2026-11-20T10:00:00Z";
const after = "2026-12-03T09:00:00Z";

describe("introLine", () => {
  it("names the user's own page made before the update, whatever their focus", () => {
    for (const focus of ["sessions", "bots", "mixed", "new", null] as const)
      expect(introLine("install_app", account(focus), before, due)).toBe("own");
  });

  it("never names a page made since the update: its reply already offered it", () => {
    expect(introLine("install_app", account("bots"), after, due)).toBeNull();
    expect(introLine("install_app", account("new"), after, due)).toBeNull();
    expect(introLine("install_app", account("sessions"), after, due)).toBe(
      "generic"
    );
    expect(introLine("install_app", account("mixed"), after, due)).toBe(
      "generic"
    );
  });

  it("shows the generic line only to users who mostly work in chats", () => {
    expect(introLine("install_app", account("sessions"), null, due)).toBe(
      "generic"
    );
    expect(introLine("install_app", account("mixed"), null, due)).toBe(
      "generic"
    );
    expect(introLine("install_app", account("bots"), null, due)).toBeNull();
    expect(introLine("install_app", account("new"), null, due)).toBeNull();
    expect(introLine("install_app", account(null), null, due)).toBeNull();
  });

  it("keeps the servers line for everyone the account turned it on for", () => {
    expect(introLine("servers", account("bots"), null, due)).toBe("generic");
  });

  it("has no line for a feature this build does not know", () => {
    expect(introLine("other", account("sessions"), null, due)).toBeNull();
  });
});
