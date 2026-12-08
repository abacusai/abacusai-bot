import { describe, expect, it } from "vitest";

import { whisperDevices } from "./whisper";

describe("whisperDevices", () => {
  it("tries WebGPU first only when the browser hands out an adapter", async () => {
    expect(
      await whisperDevices({ requestAdapter: async () => ({ adapter: true }) })
    ).toEqual(["webgpu", "wasm"]);
  });

  it("goes straight to WebAssembly without an adapter, so a failed GPU start cannot block it", async () => {
    // navigator.gpu present, no usable GPU: requestAdapter() answers null.
    expect(await whisperDevices({ requestAdapter: async () => null })).toEqual([
      "wasm",
    ]);
    expect(
      await whisperDevices({
        requestAdapter: async () => {
          throw new Error("GPU process unavailable");
        },
      })
    ).toEqual(["wasm"]);
    expect(await whisperDevices(undefined)).toEqual(["wasm"]);
  });
});
