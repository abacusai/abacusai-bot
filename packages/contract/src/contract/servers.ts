import { type } from "@orpc/contract";
import * as v from "valibot";

import { mutation, query } from "./base";
import { ConversationKeySchema, NoInput } from "./ids";

/** A server the agent may work on over SSH (desktop only); never its secret. */
export interface ServerSummary {
  name: string;
  host: string;
  port: number;
  user: string;
  auth: "password" | "key";
  /** SHA256 host key trusted on first use. */
  hostKey: string | null;
}

/** ssh options that take a value: `-i key.pem` is skipped whole. */
const SSH_VALUE_FLAGS = new Set("BbcDEeFIiJLlmOoPpQRSWw");

/**
 * The address as people paste it: `ssh root@host -p 2222`, `root@host`,
 * `host:2222`, `ssh://…` or `https://host/path`, `[::1]:22`. Returns only the
 * host, plus the user and port when the text named them. A bare IPv6 stays whole.
 */
export const splitServerAddress = (
  text: string
): { host: string; user?: string; port?: number } => {
  let user: string | undefined;
  let port: number | undefined;
  let host = "";
  const words = text.trim().split(/\s+/);
  if (words[0] === "ssh") words.shift();
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const flag = /^-([A-Za-z])(.*)$/.exec(word);
    if (!flag) {
      host ||= word;
      continue;
    }
    if (!SSH_VALUE_FLAGS.has(flag[1]!)) continue;
    const value = flag[2] || words[++i] || "";
    if (flag[1] === "p" && /^\d+$/.test(value)) port = Number(value);
    if (flag[1] === "l" && value) user = value;
  }
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[/?#].*$/, "");
  const at = host.lastIndexOf("@");
  if (at >= 0) {
    user = host.slice(0, at) || user;
    host = host.slice(at + 1);
  }
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(host);
  const hostPort = /^([^:]+):(\d+)$/.exec(host);
  if (bracketed) {
    host = bracketed[1]!;
    if (bracketed[2]) port = Number(bracketed[2]);
  } else if (hostPort) {
    host = hostPort[1]!;
    port = Number(hostPort[2]);
  }
  if (port != null && !(port >= 1 && port <= 65535)) port = undefined;
  return {
    host: host || text.trim(),
    ...(user ? { user } : {}),
    ...(port != null ? { port } : {}),
  };
};

export const ServerFormSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(60)),
  host: v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(255)),
  port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535)),
  user: v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(64)),
  /** Named so RPC logs redact them (rpc/errors.ts SECRET_FIELDS). */
  password: v.optional(v.string()),
  key: v.optional(v.string()),
  /** The key's passphrase. */
  secret: v.optional(v.string()),
});
export type ServerForm = v.InferOutput<typeof ServerFormSchema>;

export const servers = {
  list: query.input(NoInput).output(type<ServerSummary[]>()),
  remove: mutation
    .input(v.object({ name: v.string() }))
    .output(type<ServerSummary[]>()),
  /** The add form in a chat: the server, or null when closed. Answers a problem to show, or null once saved. */
  answerForm: mutation
    .input(
      v.object({
        requestId: v.string(),
        conversationKey: ConversationKeySchema,
        server: v.nullable(ServerFormSchema),
        /** The host key the user confirmed on the form; absent on the first step. */
        trust: v.optional(v.string()),
      })
    )
    .output(
      type<{
        /** `kind` picks servers.errors.<kind>; `message` is the English fallback. */
        problem: {
          kind: string;
          message: string;
          /** `confirm`: the server's host key, for the user to check. */
          fingerprint?: string;
          /** `confirm` when the name is taken: the saved server's user@host:port. */
          replaces?: string;
          /** `confirm` when a saved server at this address had another host key: that key. */
          changedFrom?: string;
        } | null;
      }>()
    ),
};
