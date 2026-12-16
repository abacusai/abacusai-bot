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
  it("shows its rows as before the update, of every kind, but not code only written", () => {
    const page = path.join(dir, "index.html");
    const notes = path.join(dir, "notes.md");
    const report = path.join(dir, "report.docx");
    const script = path.join(dir, "make_logo.py");
    for (const file of [page, notes, report, script])
      fs.writeFileSync(file, "x");
    // As 1.1.23 stored them: no handedOver field, and a document presented
    // then edited reads "edit".
    const old = (location: string, toolName: string, kind = "file") => ({
      id: `s1::${location}`,
      workspaceId: "w",
      sessionId: "s1",
      kind,
      title: path.basename(location),
      location,
      toolName,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    stored.set("localCode.sessionArtifacts", [
      old(page, "present_deliverable"),
      old(notes, "edit"),
      old(report, "write"),
      old(script, "write"),
      old("https://www.python.org/", "web_fetch", "link"),
    ]);
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => undefined,
    });
    ledger.initialize(["w"]);
    const by = (where: string) =>
      ledger.list().find((row) => row.location === where)?.handedOver;
    expect([page, notes, report].map(by)).toEqual([true, true, true]);
    expect(by(script)).toBe(false);
    expect(by("https://www.python.org/")).toBe(false);
    ledger.recordFromNdjson("w", "s1", call("edit", { file_path: page }));
    expect(by(page)).toBe(true);
  });
});

describe("a document row from before rows named the file written", () => {
  it("moves to the <name>-N.pdf printed when it was made, only when that twin proves it, and only once", async () => {
    const made = Date.parse("2026-12-16T05:00:00.000Z");
    const at = (file: string, ms: number) => {
      fs.writeFileSync(file, "%PDF-1.4");
      fs.utimesSync(file, ms / 1000, ms / 1000);
    };
    // The older flyer was there; the chat printed flyer-2.pdf beside it.
    const flyer = path.join(dir, "yard-sale-flyer.pdf");
    const printed = path.join(dir, "yard-sale-flyer-2.pdf");
    at(flyer, made - 3_600_000);
    at(printed, made - 4_000);
    // A menu that is only older than its row (restored, synced, a share's
    // clock): kept as it is.
    const menu = path.join(dir, "menu.pdf");
    at(menu, made - 3_600_000);
    // A report the chat did print: as it was.
    const report = path.join(dir, "report.pdf");
    at(report, made - 2_000);
    const row = (location: string, sessionId: string) => ({
      id: `${sessionId}::${location}`,
      workspaceId: "w",
      sessionId,
      kind: "file",
      title: path.basename(location),
      location,
      toolName: "document",
      handedOver: true,
      createdAt: new Date(made).toISOString(),
      updatedAt: new Date(made).toISOString(),
    });
    stored.set("localCode.sessionArtifacts", [
      row(flyer, "a5"),
      row(menu, "a5"),
      row(report, "a6"),
    ]);
    const open = async () => {
      const ledger = new SessionArtifactsService({
        resolveWorkspacePath: () => dir,
        isWorkspaceRemote: () => false,
        onChanged: () => undefined,
      });
      ledger.initialize(["w"]);
      await ledger.repaired;
      return ledger
        .list()
        .map((a) => [a.sessionId, a.title, a.location])
        .toSorted();
    };
    const repaired = [
      ["a5", "menu.pdf", menu],
      ["a5", "yard-sale-flyer-2.pdf", printed],
      ["a6", "report.pdf", report],
    ];
    expect(await open()).toEqual(repaired);
    // Stored repaired and marked done: a later start changes nothing, even
    // with a twin that would have moved a row.
    expect(stored.get("localCode.sessionArtifactsRepaired")).toBe(1);
    at(path.join(dir, "menu-2.pdf"), made - 3_000);
    expect(await open()).toEqual(repaired);
  });
});

describe("a document row whose twin another chat printed", () => {
  it("stays as it is: the twin is that chat's, no proof for this one", async () => {
    const made = Date.parse("2026-12-16T05:00:00.000Z");
    const at = (file: string, ms: number) => {
      fs.writeFileSync(file, "%PDF-1.4");
      fs.utimesSync(file, ms / 1000, ms / 1000);
    };
    const menu = path.join(dir, "menu.pdf");
    const twin = path.join(dir, "menu-2.pdf");
    at(menu, made - 3_600_000);
    at(twin, made - 3_000);
    const row = (location: string, sessionId: string) => ({
      id: `${sessionId}::${location}`,
      workspaceId: "w",
      sessionId,
      kind: "file",
      title: path.basename(location),
      location,
      toolName: "document",
      handedOver: true,
      createdAt: new Date(made).toISOString(),
      updatedAt: new Date(made).toISOString(),
    });
    stored.set("localCode.sessionArtifacts", [row(menu, "a"), row(twin, "b")]);
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => undefined,
    });
    ledger.initialize(["w"]);
    await ledger.repaired;
    expect(
      ledger
        .list()
        .map((a) => [a.sessionId, a.location])
        .toSorted()
    ).toEqual([
      ["a", menu],
      ["b", twin],
    ]);
  });
});
