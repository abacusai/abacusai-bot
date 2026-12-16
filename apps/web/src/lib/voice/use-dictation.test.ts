import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { Transport } from "#renderer/data/transport";

import { setWindowHidden } from "./capture-lifetime";
import { useDictation } from "./use-dictation";

vi.mock("./whisper", () => ({
  configureVoice: vi.fn(),
  prepareDictation: vi.fn(),
}));
afterEach(() => {
  setWindowHidden(false);
  vi.unstubAllGlobals();
});

it.each(["tray", "hidden", "pagehide", "chat", "unplug"])(
  "releases live and late dictation tracks on %s",
  async (reason) => {
    for (const pending of [true, false]) {
      if (pending && reason === "unplug") continue;
      const stop = vi.fn();
      const track = Object.assign(new EventTarget(), { stop });
      let grant!: () => void;
      const media = new Promise((resolve) => {
        grant = () => resolve({ getTracks: () => [track] });
      });
      vi.stubGlobal("navigator", {
        mediaDevices: { getUserMedia: () => media },
      });
      vi.stubGlobal(
        "MediaRecorder",
        class {
          static isTypeSupported() {
            return true;
          }
          start() {}
          stop() {}
        }
      );
      const transport = {
        client: { voice: { requestMicrophone: async () => true } },
      } as unknown as Transport;
      const insert = vi.fn();
      const hook = renderHook(({ id }) => useDictation(transport, id, insert), {
        initialProps: { id: "a" },
      });

      if (!pending) grant();
      await act(async () => {
        void hook.result.current.start();
      });
      expect(hook.result.current.state).toBe(
        pending ? "starting" : "recording"
      );
      act(() => {
        if (reason === "unplug") track.dispatchEvent(new Event("ended"));
        else if (reason === "tray") hook.unmount();
        else if (reason === "hidden") setWindowHidden(true);
        else if (reason === "pagehide")
          window.dispatchEvent(new Event("pagehide"));
        else hook.rerender({ id: "b" });
      });
      await act(async () => grant());
      expect(stop).toHaveBeenCalledOnce();
      expect(insert).not.toHaveBeenCalled();
      hook.unmount();
      setWindowHidden(false);
    }
  }
);
