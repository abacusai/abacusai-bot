/**
 * The microphone as 16 kHz mono frames of FRAME_SAMPLES samples, for voice
 * mode's turn-taking and speech to text. Echo cancellation, noise suppression and
 * gain control on: the reply plays from the same page, so the browser can
 * take it out of what the microphone hears.
 */
import { WHISPER_SAMPLE_RATE } from "@abacus-ai/contract/voice";

import { MicrophoneError } from "./recorder";
import { FRAME_SAMPLES } from "./turn-taking";

export interface MicFrames {
  /** The 0..1 loudness of the last frame, for the button's ring. */
  level(): number;
  stop(): void;
}

export const startMicFrames = async (
  onFrame: (frame: Float32Array) => void
): Promise<MicFrames> => {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    throw new MicrophoneError(
      name === "NotAllowedError"
        ? "permission-denied"
        : name === "NotFoundError"
          ? "no-microphone"
          : name === "NotReadableError"
            ? "microphone-in-use"
            : "unsupported"
    );
  }
  // The context resamples the microphone to the speech models' 16 kHz.
  const context = new AudioContext({ sampleRate: WHISPER_SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  // A script processor: deprecated, but needs no worklet module, which the
  // renderer's content policy would have to allow.
  const processor = context.createScriptProcessor(FRAME_SAMPLES, 1, 1);
  let level = 0;
  processor.onaudioprocess = (event) => {
    const frame = new Float32Array(event.inputBuffer.getChannelData(0));
    let sum = 0;
    for (const sample of frame) sum += sample * sample;
    level = Math.min(1, Math.sqrt(sum / frame.length) * 8);
    onFrame(frame);
  };
  source.connect(processor);
  // Connected to the output (silently) or the processor never runs.
  const mute = context.createGain();
  mute.gain.value = 0;
  processor.connect(mute).connect(context.destination);
  return {
    level: () => level,
    stop() {
      processor.onaudioprocess = null;
      source.disconnect();
      processor.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      void context.close();
    },
  };
};
