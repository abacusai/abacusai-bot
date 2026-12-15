/** The artifacts ledger: one row per thing a chat touched, and what it was. */
import fs from "fs";
import os from "os";
import path from "path";

import { artifactPathLine } from "@abacus-ai/contract/deliverables";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, unknown>();
vi.mock("./workspace-store", () => ({
  workspaceStore: {
    get: (key: string) => stored.get(key),
    set: (key: string, value: unknown) => stored.set(key, value),
  },
}));

const { SessionArtifactsService } = await import("./session-artifacts-service");

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  stored.clear();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const call = (name: string, args: Record<string, unknown>, output = "") => ({
  type: "event",
  event: { type: "tool_result", toolCall: { name, args }, result: { output } },
});

describe("a page handed over, then edited", () => {
  it("is still the page handed over, freshly stamped", () => {
    const page = path.join(dir, "index.html");
    fs.writeFileSync(page, "<title>Tip calculator</title>");
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => undefined,
    });
    ledger.initialize(["w"]);
    ledger.recordFromNdjson(
      "w",
      "s1",
      call(
        "present_deliverable",
        {
          items: [{ path: page, label: "Tip calculator" }],
        },
        artifactPathLine(page)
      )
    );
    const presented = ledger.list()[0]!;
    vi.useFakeTimers({ now: Date.now() + 60_000 });
    try {
      ledger.recordFromNdjson("w", "s1", call("edit", { file_path: page }));
    } finally {
      vi.useRealTimers();
    }
    const [row] = ledger.list();
    expect(row).toMatchObject({
      toolName: "present_deliverable",
      title: "Tip calculator",
    });
    expect(row!.updatedAt > presented.updatedAt).toBe(true);
  });

  it("a file only written stays work along the way", () => {
    const helper = path.join(dir, "check.html");
    fs.writeFileSync(helper, "<p>check</p>");
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => undefined,
    });
    ledger.initialize(["w"]);
    ledger.recordFromNdjson("w", "s1", call("write", { file_path: helper }));
    ledger.recordFromNdjson("w", "s1", call("edit", { file_path: helper }));
    expect(ledger.list()[0]).toMatchObject({ toolName: "edit" });
  });
});

describe("a ledger from before rows were marked", () => {
  it("reads each row's hand-over from its tool, and keeps it once marked", () => {
    const page = path.join(dir, "index.html");
    const helper = path.join(dir, "check.html");
    for (const file of [page, helper]) fs.writeFileSync(file, "<p>x</p>");
    // As 1.1.23 stored them: no handedOver field.
    const old = (location: string, toolName: string) => ({
      id: `s1::${location}`,
      workspaceId: "w",
      sessionId: "s1",
      kind: "file",
      title: path.basename(location),
      location,
      toolName,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    stored.set("localCode.sessionArtifacts", [
      old(page, "present_deliverable"),
      old(helper, "write"),
    ]);
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => undefined,
    });
    ledger.initialize(["w"]);
    const by = (file: string) =>
      ledger.list().find((row) => row.location === file);
    expect(by(page)).toMatchObject({ handedOver: true });
    expect(by(helper)).toMatchObject({ handedOver: false });
    ledger.recordFromNdjson("w", "s1", call("edit", { file_path: page }));
    expect(by(page)).toMatchObject({ handedOver: true });
  });
});
