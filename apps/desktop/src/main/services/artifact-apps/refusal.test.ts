import { funnelDetail } from "@abacus-ai/contract/funnel";
import { describe, expect, it } from "vitest";

import { notKeptLine, refusalDetail, refusalTold, walkCause } from "./refusal";

describe("refusalDetail", () => {
  it("keeps the old prefix, so a count by prefix still adds every cause up", () => {
    for (const launcher of [true, false])
      for (const reason of ["too_broad", "too_big"] as const) {
        const old = launcher ? reason : `keep_${reason}`;
        expect(refusalDetail(launcher, reason)).toBe(old);
        for (const cause of [
          "outside_chat",
          "page_link",
          "uses_outside",
          "not_sent",
          "missing",
          "other_chat",
          "changed",
          "needs_server",
        ] as const) {
          const detail = refusalDetail(launcher, reason, cause);
          expect(detail).toBe(`${old}__${cause}`);
          // As the beacon sends it: unchanged, so the prefix still counts.
          expect(funnelDetail(detail)).toBe(detail);
        }
      }
  });

  it("names each walk problem as its own cause", () => {
    expect(walkCause("outside")).toBe("uses_outside");
    expect(walkCause("not-sent")).toBe("not_sent");
    expect(walkCause("other-chat")).toBe("other_chat");
    expect(walkCause("missing")).toBe("missing");
    expect(walkCause("changed")).toBe("changed");
  });
});

describe("notKeptLine", () => {
  it("gives the agent one line for the user, why only, for every cause", () => {
    for (const cause of [
      "outside_chat",
      "page_link",
      "uses_outside",
      "not_sent",
      "missing",
      "other_chat",
      "needs_server",
      "too_big",
    ] as const) {
      const line = notKeptLine({ cause, file: "../logo.png" });
      expect(line).toMatch(
        /^Not kept as an app: .+\. Tell the user that in one line, in their language; don't change the page just so it can be kept\.$/
      );
      // Nothing that asks the agent to rework the user's page.
      expect(line).not.toMatch(/present it again|make the page|put that file/);
      expect(line).not.toContain("\n");
    }
    expect(
      notKeptLine({ cause: "uses_outside", file: "../logo.png" })
    ).toContain("../logo.png");
  });

  it("asks only to show a page again that changed since it was shown", () => {
    expect(notKeptLine({ cause: "changed" })).toBe(
      "Not kept as an app: it changed since it was shown. Present it again as it is now."
    );
  });
});

describe("refusalTold", () => {
  it("says nothing of a kept page the chat did not make: it is not a refusal", () => {
    expect(refusalTold(false, "outside_chat")).toBe(false);
    expect(refusalTold(true, "outside_chat")).toBe(true);
    for (const cause of ["needs_server", "uses_outside", "too_big"] as const) {
      expect(refusalTold(false, cause)).toBe(true);
      expect(refusalTold(true, cause)).toBe(true);
    }
  });
});
