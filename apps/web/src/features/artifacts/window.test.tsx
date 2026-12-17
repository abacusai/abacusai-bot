import { contract } from "@abacus-ai/contract/contract";
import { sessionConversationKey } from "@abacus-ai/contract/conversation-scope";
import { implement } from "@orpc/server";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { defaultSeed, renderApp } from "#renderer/test-support/app-harness";

import { artifactStressRows } from "./gallery";
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  );
});
let app: Awaited<ReturnType<typeof renderApp>> | undefined;
afterEach(async () => {
  app?.view.unmount();
  await app?.cleanup();
  app = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const gridRow = (list: HTMLElement) =>
  list.querySelector<HTMLElement>(
    ":scope > div[style*='grid-template-columns']"
  )!;
it("rendered grid eviction keeps whole rows of cards under their date heading", async () => {
  const seed = defaultSeed();
  seed.artifacts = artifactStressRows;
  app = await renderApp("/artifacts", { seed });
  const list = await screen.findByRole("list");
  // The grid sits in the wide content column; the viewport scrolls above it.
  const viewport = list.parentElement!.parentElement!;
  const row = gridRow(list);
  const columns = Number(
    row.style.gridTemplateColumns.match(/repeat\((\d+)/)![1]
  );
  const rowHeight = Number.parseFloat(row.style.height);
  // One date heading (44 px), then rows of cards.
  fireEvent.scroll(viewport, { target: { scrollTop: 44 + rowHeight * 11 } });
  await waitFor(() => {
    const first = list.querySelector<HTMLElement>("[data-artifact-card]")!;
    expect(first.textContent).toContain(
      `Artifact ${String(7 * columns).padStart(4, "0")}`
    );
  });
  expect((list.previousElementSibling as HTMLElement).style.height).toBe(
    `${44 + rowHeight * 7}px`
  );
});
it("a grid appearing after an empty snapshot observes later viewport resizes", async () => {
  const observations: Array<{ element: Element; resize(width: number): void }> =
    [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        observations.push({
          element,
          resize: (width) =>
            this.callback(
              [
                {
                  target: element,
                  contentRect: { width, height: 600 },
                } as ResizeObserverEntry,
              ],
              this as unknown as ResizeObserver
            ),
        });
      }
      disconnect() {}
      unobserve() {}
    }
  );
  const seed = defaultSeed();
  seed.artifacts = [];
  app = await renderApp("/artifacts", { seed });
  await screen.findByText("Nothing made yet");
  await act(async () => app!.db.artifacts.upsert(artifactStressRows[400]!));
  const list = await screen.findByRole("list");
  const observers = observations.filter(
    (entry) => entry.element === list.parentElement!.parentElement
  );
  expect(observers.length).toBeGreaterThan(0);
  await act(async () => {
    for (const observer of observers) observer.resize(450);
  });
  await waitFor(() =>
    expect(gridRow(list).style.gridTemplateColumns).toBe(
      "repeat(2,minmax(0,1fr))"
    )
  );
  await act(async () => {
    for (const observer of observers) observer.resize(1100);
  });
  await waitFor(() =>
    expect(gridRow(list).style.gridTemplateColumns).toBe(
      "repeat(5,minmax(0,1fr))"
    )
  );
});

it.each(["pdf", "html"])(
  "Artifacts %s uses the real host reader and releases its lease",
  async (extension) => {
    const seed = defaultSeed();
    const artifact = {
      ...artifactStressRows[400]!,
      id: "host-preview",
      workspaceId: "artifact-workspace",
      sessionId: "artifact-session",
      location: `/guest/report.${extension}`,
    };
    seed.artifacts = [artifact];
    const lease = {
      conversationKey: sessionConversationKey(
        artifact.workspaceId,
        artifact.sessionId
      ),
      resourceId: `artifact-preview:${artifact.id}`,
      generation: 1,
    };
    const close = vi.fn();
    const materializeFile = vi.fn(async () => ({
      lease,
      url: `file:///host/report.${extension}`,
      title: "report",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      focused: false,
      crashed: false,
      devToolsOpen: false,
      zoomFactor: 1,
    }));
    app = await renderApp("/artifacts?item=host-preview", {
      seed,
      materializeFile,
      procedures: {
        browser: {
          runtime: {
            close: implement(contract).browser.runtime.close.handler(
              ({ input }) => close(input)
            ),
          },
        },
      },
    });
    await waitFor(() =>
      expect(document.querySelector("webview")?.getAttribute("src")).toBe(
        `file:///host/report.${extension}${extension === "pdf" ? "#view=FitH" : ""}`
      )
    );
    expect(materializeFile).toHaveBeenCalledWith({
      filePath: artifact.location,
      conversationKey: lease.conversationKey,
      resourceId: lease.resourceId,
    });
    expect(close).toHaveBeenCalledWith(lease);
  }
);

it("withholds reused pages through a failed list and refreshes the kept copy while mounted", async () => {
  const seed = defaultSeed();
  const page = "/guest/reused.html";
  seed.artifacts = [
    {
      ...artifactStressRows[400]!,
      kind: "file",
      title: "Old handoff",
      location: page,
    },
  ];
  const os = implement(contract);
  let rejectList!: (reason: Error) => void;
  const pending = new Promise<never>((_, reject) => {
    rejectList = reject;
  });
  let revision = 0;
  const list = vi.fn(async () => {
    if (!revision) return pending;
    return [
      {
        id: "app",
        title: "Kept tool",
        installed: false,
        page,
        realPage: page,
        sessionId: null,
        installedAt: "2026-12-16T05:00:00Z",
        updatedAt: new Date(1000 * revision).toISOString(),
        detached: false,
        kind: "app" as const,
        openedAt: null,
        gone: revision === 4,
        copy: revision === 1 ? "/kept/1/index.html" : "/kept/2/index.html",
      },
    ];
  });
  const read = vi.fn((file: string) => file + " edit " + revision);
  const materializeFile = vi.fn();
  app = await renderApp("/artifacts", {
    seed,
    materializeFile,
    procedures: {
      system: {
        artifactApps: { list: os.system.artifactApps.list.handler(list) },
      },
      files: {
        titles: os.files.titles.handler(({ input }) =>
          input.files.map((file) => read(file.filePath))
        ),
      },
    },
  });
  await waitFor(() => expect(list).toHaveBeenCalled());
  expect(screen.queryByText("Old handoff")).toBeNull();
  expect(read).not.toHaveBeenCalled();
  await act(async () => rejectList(new Error("List unavailable")));
  expect(screen.queryByText("Old handoff")).toBeNull();
  expect(read).not.toHaveBeenCalled();
  const changed = async () => {
    revision++;
    await act(async () => {
      window.dispatchEvent(new Event("abacus-installed-apps-changed"));
    });
  };
  await changed();
  await screen.findByText("/kept/1/index.html edit 1");
  await changed();
  await screen.findByText("/kept/2/index.html edit 2");
  await changed();
  await act(async () => {
    await app!.router.navigate({ to: "/artifacts", search: { type: "apps" } });
  });
  fireEvent.click(await screen.findByText("/kept/2/index.html edit 3"));
  await waitFor(() =>
    expect(
      document.querySelector("section [data-artifact-thumbnail]")
    ).not.toBeNull()
  );
  expect(
    await screen.findByRole("heading", { name: "/kept/2/index.html edit 3" })
  ).toBeTruthy();
  await changed();
  await waitFor(() =>
    expect(screen.queryAllByText("/kept/2/index.html edit 3")).toHaveLength(0)
  );
  expect(read).not.toHaveBeenCalledWith(page);
  expect(materializeFile).not.toHaveBeenCalled();
});

it("folds legacy local addresses into page and app cards as the host checks them", async () => {
  const seed = defaultSeed();
  const page = "/gallery/Fern Corner.html";
  const tool = "/gallery/tool/index.html";
  const row = (title: string, location: string) => ({
    ...artifactStressRows[0]!,
    id: title,
    title,
    location,
    kind: location.startsWith("http") ? ("link" as const) : ("file" as const),
  });
  const fern = row("Fern preview", "http://localhost:49123/");
  const tip = row("Tool preview", "http://127.0.0.1:49124/index.html");
  const dead = row("Deleted preview", "http://127.0.0.1:49528/");
  seed.artifacts = [
    row("Fern Corner", page),
    row("Tool source", tool),
    fern,
    tip,
    dead,
  ];
  const os = implement(contract);
  app = await renderApp("/artifacts", {
    seed,
    procedures: {
      system: {
        artifactApps: {
          list: os.system.artifactApps.list.handler(() => [
            {
              id: "tip",
              title: "Tip Test",
              installed: true,
              page: tool,
              realPage: tool,
              sessionId: null,
              installedAt: "2026-12-16T05:00:00Z",
              updatedAt: "2026-12-16T05:00:00Z",
              detached: false,
              kind: "app" as const,
              openedAt: null,
              gone: false,
              copy: "/kept/1/index.html",
            },
          ]),
        },
      },
      files: {
        titles: os.files.titles.handler(({ input }) =>
          input.files.map(() => null)
        ),
      },
    },
  });
  const cards = () =>
    document.querySelectorAll("[data-artifact-card], [data-artifact-app]");
  await screen.findByText("Tip Test");
  await waitFor(() => expect(cards()).toHaveLength(5));
  await act(async () => {
    app!.db.artifacts.upsert({ ...fern, previewPage: page });
    app!.db.artifacts.upsert({ ...tip, previewPage: tool });
    app!.db.artifacts.upsert({ ...dead, previewPage: null });
  });
  await waitFor(() => expect(cards()).toHaveLength(2));
  expect(screen.getByText("Fern Corner")).toBeTruthy();
  expect(screen.getByText("Tip Test")).toBeTruthy();
  await act(async () =>
    app!.db.artifacts.upsert(row("External site", "https://example.org/"))
  );
  await waitFor(() => expect(cards()).toHaveLength(3));
  expect(screen.getByText("External site")).toBeTruthy();
});
