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

  it("passes on the page count the model read, in any language", async () => {
    await tool().execute("call-p", {
      brief: "Informe de ventas de noviembre.",
      output_path: "noviembre.pdf",
      how_to: false,
      sample_figures: false,
      pages: 1,
    });
    expect(run.mock.calls[0]![1]).toMatchObject({ pages: 1 });
  });

  it("asks once to confirm after reading an earlier sample document's note", async () => {
    const reader = buildDocumentTool(
      {
        cwd: os.tmpdir(),
        requestSources: () => ({
          user: ["Make a sales report for my shop."],
          read: [
            "This document's figures are invented samples, not anyone's data.",
          ],
        }),
      } as never,
      () => {}
    );
    const args = {
      brief: "A sales report for a small shop, November.",
      output_path: "sales.pdf",
      how_to: false,
      sample_figures: true,
    };
    const first = await reader.execute("call-2", args);
    expect(first.isError).toBe(true);
    expect(first.content[0]!.text).toContain("no ask from this user");
    expect(run).not.toHaveBeenCalled();
    await reader.execute("call-3", args);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
