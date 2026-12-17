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
  dir = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"))
  );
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

describe("a ledger on a later start", () => {
  it("keeps every stored row as it was, and drops a deleted file only once a check says so", async () => {
    const row = (location: string, sessionId: string) => ({
      id: `${sessionId}::${location}`,
      workspaceId: "w",
      sessionId,
      kind: "file",
      title: path.basename(location),
      location,
      toolName: "document",
      handedOver: true,
      createdAt: "2026-12-16T05:00:00.000Z",
      updatedAt: "2026-12-16T05:00:00.000Z",
    });
    // Two chats naming the same PDF, a numbered one beside it, and a file
    // deleted since: no row moves, merges or goes.
    const flyer = path.join(dir, "flyer.pdf");
    const twin = path.join(dir, "flyer-2.pdf");
    const gone = path.join(dir, "gone.pdf");
    fs.writeFileSync(flyer, "%PDF-1.4");
    fs.writeFileSync(twin, "%PDF-1.4");
    const rows = [row(flyer, "a"), row(flyer, "b"), row(gone, "c")];
    stored.set("localCode.sessionArtifacts", rows);
    let changed = 0;
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => changed++,
    });
    ledger.initialize(["w"]);
    const shown = () =>
      ledger
        .list()
        .map((a) => [a.sessionId, a.location])
        .toSorted();
    // Nothing is asked of the disk to answer: the deleted file is listed
    // until the check comes back.
    expect(shown()).toEqual([
      ["a", flyer],
      ["b", flyer],
      ["c", gone],
    ]);
    await ledger.presenceChecked;
    await vi.waitFor(() => expect(changed).toBeGreaterThan(0));
    expect(shown()).toEqual([
      ["a", flyer],
      ["b", flyer],
    ]);
    // Back again: listed again.
    fs.writeFileSync(gone, "%PDF-1.4");
    ledger.list();
    await ledger.presenceChecked;
    expect(shown()).toContainEqual(["c", gone]);
  });
});

describe("a file that does not answer", () => {
  it("holds back only itself: another file's deletion is listed meanwhile", async () => {
    const row = (location: string, sessionId: string) => ({
      id: `${sessionId}::${location}`,
      workspaceId: "w",
      sessionId,
      kind: "file",
      title: path.basename(location),
      location,
      toolName: "document",
      handedOver: true,
      createdAt: "2026-12-16T05:00:00.000Z",
      updatedAt: "2026-12-16T05:00:00.000Z",
    });
    const slow = path.join(dir, "on-a-share.pdf");
    const gone = path.join(dir, "gone.pdf");
    stored.set("localCode.sessionArtifacts", [row(slow, "a"), row(gone, "b")]);
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    const realStat = fs.promises.stat;
    const stat = vi
      .spyOn(fs.promises, "stat")
      .mockImplementation(((file: string) =>
        file === slow
          ? held.then(() => realStat(file))
          : realStat(file)) as typeof fs.promises.stat);
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => undefined,
    });
    ledger.initialize(["w"]);
    ledger.list();
    await vi.waitFor(() =>
      expect(ledger.list().map((a) => a.location)).toEqual([slow])
    );
    // Back again while the slow one still has not answered: a later check
    // does not wait on it.
    await ledger.presenceChecked;
    fs.writeFileSync(gone, "%PDF-1.4");
    ledger.list();
    await ledger.presenceChecked;
    await vi.waitFor(() =>
      expect(
        ledger
          .list()
          .map((a) => a.location)
          .toSorted()
      ).toEqual([gone, slow].toSorted())
    );
    release();
    await ledger.presenceChecked;
    stat.mockRestore();
  });
});

describe("more files stalled than may be asked at once", () => {
  it("asks the files after them once one answers", async () => {
    const row = (location: string, sessionId: string) => ({
      id: `${sessionId}::${location}`,
      workspaceId: "w",
      sessionId,
      kind: "file",
      title: path.basename(location),
      location,
      toolName: "document",
      handedOver: true,
      createdAt: "2026-12-16T05:00:00.000Z",
      updatedAt: "2026-12-16T05:00:00.000Z",
    });
    const slow = Array.from({ length: 8 }, (_, i) =>
      path.join(dir, `share-${i}.pdf`)
    );
    const gone = path.join(dir, "gone.png");
    const other =
      process.platform === "win32"
        ? String.raw`\\server\share\other.pdf`
        : "/Volumes/other/file.pdf";
    stored.set("localCode.sessionArtifacts", [
      ...slow.map((file) => row(file, "a")),
      row(gone, "b"),
      row(other, "b"),
    ]);
    const releases: Array<() => void> = [];
    const realStat = fs.promises.stat;
    const stat = vi
      .spyOn(fs.promises, "stat")
      .mockImplementation(((file: string) =>
        file === other
          ? Promise.reject({ code: "ENOENT" })
          : slow.includes(file)
            ? new Promise<void>((done) => releases.push(done)).then(() =>
                realStat(file)
              )
            : realStat(file)) as typeof fs.promises.stat);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => undefined,
    });
    ledger.initialize(["w"]);
    ledger.list();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ledger.list().map((a) => a.location)).toContain(gone);
    expect(ledger.list().map((a) => a.location)).not.toContain(other);
    expect(releases).toHaveLength(8);
    vi.useRealTimers();
    releases.shift()!();
    await vi.waitFor(() =>
      expect(ledger.list().map((a) => a.location)).not.toContain(gone)
    );
    slow.length = 0; // A queued rescan can now complete too.
    for (const release of releases) release();
    await ledger.presenceChecked;
    stat.mockRestore();
  });
});

describe("what a chat may preview", () => {
  it("is the files it made that are there now, deleted ones not, from the first ask", async () => {
    const there = path.join(dir, "there.pdf");
    const gone = path.join(dir, "gone.pdf");
    fs.writeFileSync(there, "%PDF-1.4");
    const row = (location: string) => ({
      id: `a::${location}`,
      workspaceId: "w",
      sessionId: "a",
      kind: "file",
      title: path.basename(location),
      location,
      toolName: "document",
      handedOver: true,
      createdAt: "2026-12-16T05:00:00.000Z",
      updatedAt: "2026-12-16T05:00:00.000Z",
    });
    stored.set("localCode.sessionArtifacts", [row(there), row(gone)]);
    const ledger = new SessionArtifactsService({
      resolveWorkspacePath: () => dir,
      isWorkspaceRemote: () => false,
      onChanged: () => undefined,
    });
    ledger.initialize(["w"]);
    expect(await ledger.madeFiles("a")).toEqual([there]);
    expect(await ledger.madeFiles("b")).toEqual([]);
    fs.unlinkSync(there);
    expect(await ledger.madeFiles("a")).toEqual([]);
    vi.useFakeTimers();
    const stat = vi
      .spyOn(fs.promises, "stat")
      .mockImplementation(() => new Promise(() => {}));
    try {
      const unavailable = ledger.madeFiles("a");
      await vi.advanceTimersByTimeAsync(1500);
      expect(await unavailable).toEqual([]);
    } finally {
      stat.mockRestore();
      vi.useRealTimers();
    }
  });
});

it("groups legacy preview URLs without changing chat links or saved rows", async () => {
  vi.stubEnv("ABACUSAI_BOT_HOME", dir);
  const { servePreview } = await import("../agent-tools/served-previews");
  const { stopAllServed } = await import("../agent-tools/static-server");
  const file = path.join(dir, "Fern Corner.html");
  fs.writeFileSync(file, "page");
  const ledger = new SessionArtifactsService({
    resolveWorkspacePath: () => dir,
    isWorkspaceRemote: () => false,
    onChanged: vi.fn(),
  });
  try {
    const { url } = await servePreview(dir);
    stopAllServed();
    const address = url.replace("127.0.0.1", "localhost");
    const direct = url + "/Fern%20Corner.html?x=1#top";
    const links = [address, direct, "https://example.org/"];
    stored.set(
      "localCode.sessionArtifacts",
      [file, ...links].map((location) => ({
        id: "s::" + location,
        workspaceId: "w",
        sessionId: "s",
        location,
        kind: location === file ? "file" : "link",
        toolName: "present_deliverable",
        title: "Fern Corner",
        createdAt: "2026-12-01",
        updatedAt: "2026-12-01",
      }))
    );
    ledger.initialize(["w"]);
    const scan = async () => {
      ledger.list();
      await ledger.presenceChecked;
      const rows = ledger.list();
      await ledger.presenceChecked;
      return rows.filter((r) => r.kind === "link").map((r) => r.previewPage);
    };
    expect(await scan()).toEqual([file, file, undefined]);
    fs.unlinkSync(file);
    expect(await scan()).toEqual([null, null, undefined]);
    fs.writeFileSync(file, "restored");
    expect(await scan()).toEqual([file, file, undefined]);
    ledger.dispose();
    expect(
      JSON.stringify(stored.get("localCode.sessionArtifacts"))
    ).not.toContain("previewPage");
  } finally {
    stopAllServed();
    vi.unstubAllEnvs();
  }
});
