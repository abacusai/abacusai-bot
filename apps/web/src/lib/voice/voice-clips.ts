/**
 * Voice mode's lines kept made in the cloud voice the user picked: the
 * actions' own ("On it.", "Let me check."), said the moment an action
 * arrives; and the settings' sample of each voice.
 */
import type { VoiceName } from "@abacus-ai/contract/voice";

import type { Transport } from "#renderer/data/transport";

import { ACTION_LINES } from "./voice-layer";

/** Lines said often enough to keep made: the actions' own. */
export const ACK_LINES: ReadonlySet<string> = new Set(
  Object.values(ACTION_LINES)
);
export type Clip = { audio: Float32Array; rate: number }[];
/** Their sound in each cloud voice, made once for this window. */
export const CLIPS = new Map<string, Clip>();
export const clipKey = (voice: VoiceName, text: string): string =>
  `${voice}:${text}`;

/** A sentence's whole sound in a cloud voice, or null when none came. */
const cloudClip = async (
  transport: Transport,
  voice: VoiceName,
  text: string
): Promise<Clip | null> => {
  const made: Clip = [];
  for await (const event of await transport.client.voice.speak({
    text,
    voice,
  })) {
    if (event.type === "audio") {
      const pcm = new Int16Array(event.data.slice().buffer);
      made.push({
        audio: Float32Array.from(pcm, (sample) => sample / 32768),
        rate: event.rate,
      });
    } else if (event.type === "failed") return null;
  }
  return made.length > 0 ? made : null;
};

/**
 * The actions' own lines ("On it.", "Let me check.") made in `voice`, once
 * for this window: one is said the moment the talker hands work off without
 * a word. Called when voice mode is ready and when the voice is switched.
 */
export const warmVoiceLines = (
  transport: Transport,
  voice: VoiceName
): void => {
  if (transport.client?.voice?.speak == null) return;
  for (const line of ACK_LINES) {
    const key = clipKey(voice, line);
    if (CLIPS.has(key)) continue;
    void cloudClip(transport, voice, line)
      .then((clip) => {
        if (clip != null) CLIPS.set(key, clip);
      })
      .catch(() => undefined);
  }
};

/** What the settings' sample says. */
export const VOICE_SAMPLE = "Hi, this is how I sound when we talk.";

/** A line said in `voice`, for the settings' sample. */
export const sayVoiceSample = async (
  transport: Transport,
  voice: VoiceName,
  text: string
): Promise<void> => {
  const clip = await cloudClip(transport, voice, text);
  if (clip == null) throw new Error("no sound");
  const output = new AudioContext();
  let at = output.currentTime + 0.05;
  for (const chunk of clip) {
    const buffer = output.createBuffer(1, chunk.audio.length, chunk.rate);
    buffer.copyToChannel(chunk.audio as Float32Array<ArrayBuffer>, 0);
    const source = output.createBufferSource();
    source.buffer = buffer;
    source.connect(output.destination);
    source.start(at);
    at += buffer.duration;
  }
  setTimeout(() => void output.close(), (at - output.currentTime + 0.5) * 1000);
};
