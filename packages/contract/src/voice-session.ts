/**
 * A voice session as the chat keeps it: a "Started voice chat" marker when
 * it starts, and when it ends a "Stopped voice chat" marker with the
 * session's transcript card (a one-line summary, the whole transcript for
 * the side panel, the user's rating). Main writes it into the thread file,
 * which only the app reads: it never joins the model's history. The page
 * describes the session; main builds the message.
 */
import type { UIMessage } from "@tanstack/ai";
import * as v from "valibot";

export const VOICE_SESSION_KIND = "voice_session";

const text = (max: number) => v.pipe(v.string(), v.maxLength(max));

export const VoiceSessionEntrySchema = v.object({
  role: v.picklist(["user", "assistant", "event"]),
  /** All of it, as written: a reply cut off is still whole here. */
  text: text(8000),
  /** A reply cut off: what the user heard of it. */
  heard: v.optional(text(8000)),
  /** The work it handed to the agent, by action name. */
  actions: v.optional(v.pipe(v.array(text(40)), v.maxLength(8))),
});
export type VoiceSessionEntry = v.InferOutput<typeof VoiceSessionEntrySchema>;

export const VoiceSessionRecordSchema = v.object({
  sessionId: v.pipe(v.string(), v.regex(/^[\w-]{1,64}$/)),
  phase: v.picklist(["started", "ended"]),
  /** When this phase happened (ms since the epoch). */
  at: v.number(),
  startedAt: v.optional(v.number()),
  summary: v.optional(text(300)),
  entries: v.optional(
    v.pipe(v.array(VoiceSessionEntrySchema), v.maxLength(400))
  ),
  rating: v.optional(v.picklist(["up", "down"])),
});
export type VoiceSessionRecord = v.InferOutput<typeof VoiceSessionRecordSchema>;

export const voiceSessionMessageId = (
  record: Pick<VoiceSessionRecord, "sessionId" | "phase">
): string => `voice-${record.sessionId}-${record.phase}`;

/** The record as a chat message: one kinded part, no words of the model's. */
export const voiceSessionMessage = (record: VoiceSessionRecord): UIMessage => {
  const id = voiceSessionMessageId(record);
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "text",
        content: "",
        metadata: {
          abacus: { segmentId: id, kind: VOICE_SESSION_KIND, voice: record },
        },
      },
    ],
    metadata: { abacus: {} },
  } as unknown as UIMessage;
};

/** A message that is only a voice session's marker or card: part of no turn. */
export const isVoiceSessionMessage = (message: UIMessage): boolean =>
  message.parts.length > 0 &&
  message.parts.every((part) => voiceSessionOf(part) != null);

/** The voice session's record read back from a message part, or null. */
export const voiceSessionOf = (part: unknown): VoiceSessionRecord | null => {
  const abacus = (part as { metadata?: { abacus?: Record<string, unknown> } })
    ?.metadata?.abacus;
  if (abacus?.kind !== VOICE_SESSION_KIND) return null;
  const parsed = v.safeParse(VoiceSessionRecordSchema, abacus.voice);
  return parsed.success ? parsed.output : null;
};

/** The messages with this record in: added at the end, or in place (a rating). */
export const applyVoiceSession = (
  messages: readonly UIMessage[],
  record: VoiceSessionRecord
): UIMessage[] => {
  const message = voiceSessionMessage(record);
  const at = messages.findIndex((entry) => entry.id === message.id);
  return at < 0 ? [...messages, message] : messages.with(at, message);
};
