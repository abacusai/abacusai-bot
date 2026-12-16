/** Which files a settled tool call adds to the artifacts ledger. */
import path from "path";

import { artifactPathLine } from "@abacus-ai/contract/deliverables";
import { describe, expect, it } from "vitest";

import { extractArtifacts } from "./session-artifacts.utils";

const WORKSPACE = "/tmp/routine";
const REPORT = `${WORKSPACE}/report.md`;
const GHOST = `${WORKSPACE}/user@example.com_user@example.com`;

const presentCall = (
  items: { path: string; label?: string }[],
  output: string
): unknown => ({
  type: "event",
  event: {
    type: "tool_result",
    toolCall: { name: "present_deliverable", args: { items } },
    result: { output },
  },
});

describe("present_deliverable", () => {
  it("files what the tool declared, in its order, with the call's labels", () => {
    const drafts = extractArtifacts(
      presentCall(
        [
          { path: REPORT, label: "Morning Brief: 15 Sep 2026" },
          { path: "https://example.com/app", label: "The app" },
        ],
        `${artifactPathLine(REPORT)}\n${artifactPathLine("https://example.com/app")}`
      ),
      WORKSPACE
    );

    expect(
      drafts.map((draft) => [draft.kind, draft.title, draft.location])
    ).toEqual([
      ["file", "Morning Brief: 15 Sep 2026", REPORT],
      ["link", "The app", "https://example.com/app"],
    ]);
  });

  it("does not file an item the tool turned away", () => {
    const drafts = extractArtifacts(
      presentCall(
        [
          { path: REPORT, label: "Morning Brief: 15 Sep 2026" },
          { path: GHOST, label: "placeholder" },
        ],
        `Not presented, because there is no file at these paths: ${GHOST}\n\n${artifactPathLine(REPORT)}`
      ),
      WORKSPACE
    );

    expect(drafts.map((draft) => draft.title)).toEqual([
      "Morning Brief: 15 Sep 2026",
    ]);
  });

  it("still reads a result from before the tool declared its items", () => {
    const drafts = extractArtifacts(
      presentCall([{ path: "report.md" }], "Listed in the chat."),
      WORKSPACE
    );

    // Resolved by the platform's path module, so `D:\tmp\…` on Windows.
    expect(drafts.map((draft) => draft.location)).toEqual([
      path.resolve(WORKSPACE, "report.md"),
    ]);
  });

  it("files nothing from a call the tool refused", () => {
    const drafts = extractArtifacts(
      {
        type: "event",
        event: {
          type: "tool_result",
          toolCall: {
            name: "present_deliverable",
            args: { items: [{ path: GHOST }] },
          },
          result: { error: "Nothing could be presented." },
        },
      },
      WORKSPACE
    );

    expect(drafts).toEqual([]);
  });
});

describe("document", () => {
  const FLYER = `${WORKSPACE}/yard-sale-flyer.pdf`;
  const documentCall = (output: string): unknown => ({
    type: "event",
    event: {
      type: "tool_result",
      toolCall: { name: "document", args: { output_path: FLYER } },
      result: { output },
    },
  });

  it("files the file it wrote, not the name it was asked for (a file of that name was there)", () => {
    const written = `${WORKSPACE}/yard-sale-flyer-2.pdf`;
    const drafts = extractArtifacts(
      documentCall(
        `Wrote 1 pages: ${written}\n\nHand it over: present_deliverable with ${written}`
      ),
      WORKSPACE
    );

    expect(drafts.map((draft) => [draft.title, draft.location])).toEqual([
      ["yard-sale-flyer-2.pdf", written],
    ]);
  });

  it("files nothing when the document was not printed", () => {
    expect(
      extractArtifacts(
        documentCall("The document could not be printed."),
        WORKSPACE
      )
    ).toEqual([]);
  });

  it("files output_path when the result carries no text", () => {
    expect(
      extractArtifacts(documentCall(""), WORKSPACE).map(
        (draft) => draft.location
      )
    ).toEqual([FLYER]);
  });
});
