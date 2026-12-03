import { describe, expect, it } from "vitest";

import { introLine } from "./feature-intro";

/** The update the intro is due from, and pages made before and after it. */
const due = Date.parse("2026-12-03T00:00:00Z");
const before = "2026-11-20T10:00:00Z";
const after = "2026-12-03T09:00:00Z";

describe("introLine", () => {
  it("names the user's own page made before the update", () => {
    expect(introLine("install_app", before, due)).toBe("own");
  });

  it("has nothing for install_app without a page made before the update", () => {
    // A page made since: its reply already offered it.
    expect(introLine("install_app", after, due)).toBeNull();
    expect(introLine("install_app", null, due)).toBeNull();
  });

  it("keeps the servers line, page or not", () => {
    expect(introLine("servers", null, due)).toBe("generic");
    expect(introLine("servers", before, due)).toBe("generic");
  });

  it("has no line for a feature this build does not know", () => {
    expect(introLine("other", null, due)).toBeNull();
  });
});
