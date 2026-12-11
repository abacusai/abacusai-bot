import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { whisperDevices } from "./whisper";

const device = { destroy: vi.fn() };
const adapter = { requestDevice: vi.fn(async () => device) };

describe("whisperDevices", () => {
  it("tries WebGPU first when an adapter and a device can both be had, and hands the adapter on", async () => {
    const chosen = await whisperDevices({
      requestAdapter: async () => adapter,
    });
    expect(chosen).toEqual({ devices: ["webgpu", "wasm"], adapter });
    // The probe's own device is let go: the runtime makes its own.
    expect(device.destroy).toHaveBeenCalled();
  });

  it("goes straight to WebAssembly with no adapter, no device, or no GPU at all", async () => {
    const cpu = { devices: ["wasm"], adapter: null };
    // navigator.gpu present, no usable GPU: requestAdapter() answers null.
    expect(await whisperDevices({ requestAdapter: async () => null })).toEqual(
      cpu
    );
    // An adapter whose device cannot be made (a blocked driver, a lost device).
    expect(
      await whisperDevices({
        requestAdapter: async () => ({
          requestDevice: async () => {
            throw new Error("device creation failed");
          },
        }),
      })
    ).toEqual(cpu);
    expect(await whisperDevices(undefined)).toEqual(cpu);
  });

  it("does not wait forever on a GPU that never answers", async () => {
    const chosen = await whisperDevices(
      { requestAdapter: () => new Promise(() => undefined) },
      20
    );
    expect(chosen).toEqual({ devices: ["wasm"], adapter: null });
  });
});

describe("the transformers.js patch", () => {
  it("keeps a failed model start from failing every later one (WebGPU then WebAssembly, a retry)", () => {
    const require = createRequire(import.meta.url);
    const entry = require.resolve("@huggingface/transformers");
    const web = path.join(path.dirname(entry), "transformers.web.js");
    expect(readFileSync(web, "utf8")).toContain(
      "webInitChain = webInitChain.catch(() => {}).then(load)"
    );
  });
});
