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
