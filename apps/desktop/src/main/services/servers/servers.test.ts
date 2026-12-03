import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ConversationKey } from "@abacus-ai/contract/conversation-scope";
import { describe, expect, it, vi } from "vitest";

import { RemoteServers } from "./servers";

describe("a no on a server's card", () => {
  it("holds until the user writes again: a retry through another tool is refused without a card", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "servers-")), "servers.json");
    writeFileSync(
      file,
      JSON.stringify([
        {
          name: "shop",
          host: "127.0.0.1",
          port: 22,
          user: "shop",
          auth: "password",
          sealed: "",
        },
      ])
    );
    const ask = vi.fn().mockResolvedValue("deny");
    const funnel = vi.fn();
    const servers = new RemoteServers({
      file: () => file,
      canSeal: () => true,
      seal: (text) => text,
      unseal: (text) => text,
      emitEvent: () => undefined,
      conversationKeyForSession: () => "chat-1" as ConversationKey,
      chatTitle: () => "Chat",
      isUnattended: () => false,
      ask,
      funnel,
    });

    await expect(
      servers.call("server_write_file", { server: "shop" }, "s1")
    ).rejects.toThrow(/did not allow/);
    await expect(
      servers.call("server_run", { server: "shop", command: "id" }, "s1")
    ).rejects.toThrow(/declined/);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(funnel).toHaveBeenCalledWith("server_allow", "deny");

    servers.userSpoke("s1");
    await expect(
      servers.call("server_run", { server: "shop", command: "id" }, "s1")
    ).rejects.toThrow(/did not allow/);
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
