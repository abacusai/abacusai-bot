import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import uiClaimGuard, {
  changedFiles,
  presentNote,
  presentsPage,
  WROTE_PAGE_NOTE,
} from "./ui-claim-guard.js";

type Handler = (event: unknown, ctx?: unknown) => unknown;
type Content = Array<{ type: string; text?: string }>;

/** The guard on a fake pi; `call` runs one tool and returns its result's text. */
function rig() {
  const handlers = new Map<string, Handler>();
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
  } as unknown as ExtensionAPI;
  uiClaimGuard(pi);
  const start = () => handlers.get("agent_start")?.({});
  const call = (
    toolName: string,
    input: Record<string, unknown>,
    extra: { isError?: boolean; details?: unknown } = {}
  ): string => {
    const content: Content = [{ type: "text", text: "ok" }];
    const out = handlers.get("tool_result")?.(
      {
        toolName,
        input,
        content,
        isError: extra.isError ?? false,
        details: extra.details,
      },
      { cwd: "/" }
    ) as { content: Content } | undefined;
    return (out?.content ?? content).map((part) => part.text).join("\n");
  };
  start();
  return { start, call };
}

const site = {
  items: [{ path: "http://127.0.0.1:5173", kind: "site" }],
};

describe("ui claim guard", () => {
  it("notes the first page edit once, until something looks", () => {
    const { call } = rig();
    expect(call("edit", { path: "app/index.html" })).toContain(WROTE_PAGE_NOTE);
    expect(call("edit", { path: "app/style.css" })).not.toContain(
      WROTE_PAGE_NOTE
    );
    call("browser_task", { task: "look" });
    expect(call("write", { path: "app/Menu.tsx" })).toContain(WROTE_PAGE_NOTE);
  });

  it("leaves non-page edits and failed edits alone", () => {
    const { call } = rig();
    expect(call("edit", { path: "server.js" })).toBe("ok");
    expect(call("write", { path: "notes.md" })).toBe("ok");
    expect(call("edit", { path: "a.html" }, { isError: true })).toBe("ok");
  });

  it("tells present_deliverable what its load check did not cover", () => {
    const { call } = rig();
    call("edit", { path: "web/index.html" });
    call("edit", { path: "web/game.js" });
    const text = call("present_deliverable", site);
    expect(text).toContain(presentNote(["index.html", "game.js"]));
    expect(text.startsWith("ok")).toBe(true);
  });

  it("matches the MCP-prefixed present tool", () => {
    const { call } = rig();
    call("edit", { path: "index.html" });
    expect(call("abacusai_present_deliverable", site)).toContain(
      "Not looked at"
    );
  });

  it("says nothing on handover after a look at the page", () => {
    const { call } = rig();
    call("edit", { path: "index.html" });
    call("browser_task", { task: "check the button" });
    expect(call("present_deliverable", site)).toBe("ok");
  });

  it("does not count a refused or failed browser run as a look", () => {
    const { call } = rig();
    call("edit", { path: "index.html" });
    call("browser_task", {}, { details: { outcome: "budget" } });
    call("browser_task", {}, { details: { outcome: "busy" } });
    call("browser_task", {}, { isError: true });
    expect(call("present_deliverable", site)).toContain("Not looked at");
  });

  it("counts a screenshot or vision check as a look", () => {
    for (const tool of ["mcp_screenshot", "vision_analyze"]) {
      const { call } = rig();
      call("edit", { path: "index.html" });
      call(tool, {});
      expect(call("present_deliverable", site)).toBe("ok");
    }
  });

  it("stays quiet on handover when no page file changed", () => {
    const { call } = rig();
    call("edit", { path: "README.md" });
    expect(call("present_deliverable", site)).toBe("ok");
  });

  it("stays quiet when the handover is not a page", () => {
    const { call } = rig();
    call("edit", { path: "report.html" });
    expect(
      call("present_deliverable", { items: [{ path: "out/report.pdf" }] })
    ).toBe("ok");
  });

  it("starts each run clean", () => {
    const { call, start } = rig();
    call("edit", { path: "index.html" });
    start();
    expect(call("present_deliverable", site)).toBe("ok");
  });

  it("sees page files a shell command writes", () => {
    const { call } = rig();
    expect(
      call("bash", { command: "sed -i 's/old/new/' public/index.html" })
    ).toContain(WROTE_PAGE_NOTE);
    expect(call("present_deliverable", site)).toContain("index.html");
  });
});

describe("changedFiles", () => {
  it("reads write tools by path", () => {
    expect(changedFiles("edit", { path: "src/App.vue" })).toEqual({
      page: ["App.vue"],
      script: [],
    });
    expect(changedFiles("batch_edit", { path: "C:\\x\\main.js" })).toEqual({
      page: [],
      script: ["main.js"],
    });
  });

  it("reads only shell commands that write", () => {
    expect(changedFiles("bash", { command: "cat index.html" }).page).toEqual(
      []
    );
    expect(
      changedFiles("bash", {
        command: "curl -s http://127.0.0.1:8000/index.html",
      }).page
    ).toEqual([]);
    expect(
      changedFiles("bash", { command: "cat > site/index.html <<'EOF'\nx\nEOF" })
        .page
    ).toEqual(["index.html"]);
    expect(
      changedFiles("powershell", {
        command: "Set-Content -Path .\\web\\style.css -Value $css",
      }).page
    ).toEqual(["style.css"]);
    expect(
      changedFiles("bash", {
        command: "node -e \"fs.writeFileSync('data.json', x)\"",
      })
    ).toEqual({ page: [], script: [] });
  });
});

describe("presentsPage", () => {
  it("knows a page from its kind, URL or .html path", () => {
    expect(presentsPage({ items: [{ path: "g/index.html" }] })).toBe(true);
    expect(presentsPage({ items: [{ path: "https://x.test" }] })).toBe(true);
    expect(presentsPage({ items: [{ path: "dist", kind: "game" }] })).toBe(
      true
    );
    expect(presentsPage({ items: [{ path: "a.pdf" }], kind: "tool" })).toBe(
      true
    );
    expect(presentsPage({ items: [{ path: "a.docx" }] })).toBe(false);
    expect(presentsPage({})).toBe(false);
  });
});
