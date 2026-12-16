import { renderHook } from "@testing-library/react";
import { it, expect, vi } from "vitest";

import type { Transport } from "#renderer/data/transport";
import { voiceOnOpen } from "#renderer/lib/voice/voice-on-open";

import type { ThreadSession } from "../runtime/session";
import { useVoiceMode } from "./voice-mode";

vi.mock("#renderer/data/db/prefs", () => ({ usePrefs: () => ({}) }));

it.each([true, false])(
  "browser cannot start voice or create a chat (existing %s)",
  (existing) => {
    const begin = vi.fn();
    voiceOnOpen.add("web");
    const { result, unmount } = renderHook(() =>
      useVoiceMode({
        session: {} as ThreadSession,
        threadId: "web",
        transport: existing ? ({} as Transport) : null,
        begin,
        send: vi.fn(),
        steer: vi.fn(),
        decide: vi.fn(),
      })
    );
    expect(result.current.available).toBe(false);
    result.current.start();
    expect(begin).not.toHaveBeenCalled();
    expect(result.current.state).toBe("off");
    unmount();
    voiceOnOpen.clear();
  }
);
