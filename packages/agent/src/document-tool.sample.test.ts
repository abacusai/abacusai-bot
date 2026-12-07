/**
 * sample_figures: the model says the user asked for invented figures, and the
 * document run gets it (the app then keeps them and marks the page). Required,
 * so a model cannot leave it out.
 */
import os from "node:os";

import { beforeEach, describe, expect, it, vi } from "vitest";

const run = vi.fn(async (..._args: unknown[]) => ({
  content: [],
  details: {},
}));
vi.mock("./docs-system-task.js", () => ({
  runDocsSystemTool: run,
  turnOf: () => "turn",
}));

const { buildDocumentTool } = await import("./document-tool.js");

const tool = () =>
  buildDocumentTool(
    {
      cwd: os.tmpdir(),
      requestSources: () => ({
        user: ["Make me a sales report. Make up realistic numbers."],
        read: [],
      }),
    } as never,
    () => {}
  );

const call = (sample: boolean) =>
  tool().execute("call-1", {
    brief:
      "A one-page November sales report for a small shop, with weekly sales and the top five products.",
    output_path: "november.pdf",
    how_to: false,
    sample_figures: sample,
  });

describe("document's sample_figures", () => {
  beforeEach(() => run.mockClear());

  it("is required in the schema", () => {
    const schema = tool().parameters as { required?: string[] };
    expect(schema.required).toContain("sample_figures");
  });

  it("reaches the document run when the user asked for invented figures", async () => {
    await call(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![1]).toMatchObject({ sampleFigures: true });
  });

  it("is off otherwise", async () => {
    await call(false);
    expect(run.mock.calls[0]![1]).toMatchObject({ sampleFigures: false });
  });
});
