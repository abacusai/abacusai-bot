/**
 * The microphone as 16 kHz mono frames of FRAME_SAMPLES samples, for voice
 * mode's turn-taking and speech to text. Echo cancellation on: the reply plays
 * from the same page, so the browser can take it out of what the microphone
 * hears. Noise suppression and gain control off: under the reply they took
 * the user's words out with it (16 Dec rig, cut-ins heard 1 in 4, against 3
 * in 4 without; on a Mac only "The" of a question), and the gain control
 * moves the computer's own microphone level.
 */
import { WHISPER_SAMPLE_RATE } from "@abacus-ai/contract/voice";

import { MicrophoneError } from "./recorder";
import { FRAME_SAMPLES } from "./turn-taking";

export interface MicFrames {
  /** The browser takes the page's own sound out of what the microphone hears. */
  echoCancelled: boolean;
  /** The track and the context, when not plainly running: "muted", "ended", "suspended". */
  state(): string;
  stop(): void;
}

export const startMicFrames = async (
  onFrame: (frame: Float32Array) => void,
  onLost: () => void,
  signal: AbortSignal
): Promise<MicFrames> => {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: false,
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
  let opened: AudioContext | undefined;
  const events = new AbortController();
  const stop = () => {
    if (events.signal.aborted) return;
    events.abort();
    stream.getTracks().forEach((track) => track.stop());
    void opened?.close().catch(() => undefined);
  };
  try {
    signal.throwIfAborted();
    const context = new AudioContext({ sampleRate: WHISPER_SAMPLE_RATE });
    opened = context;
    const options = { signal: events.signal };
    signal.addEventListener("abort", stop, options);
    const lost = () => {
      stop();
      onLost();
    };
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", lost, options);
      track.addEventListener("mute", lost, options);
      if (track.muted || track.readyState === "ended")
        throw new MicrophoneError("no-microphone");
    }
    context.addEventListener(
      "statechange",
      () => {
        if (context.state !== "running") lost();
      },
      options
    );
    if (context.state !== "running") throw new MicrophoneError("unsupported");
    const source = context.createMediaStreamSource(stream);
    // A script processor: deprecated, but needs no worklet module, which the
    // renderer's content policy would have to allow.
    const processor = context.createScriptProcessor(FRAME_SAMPLES, 1, 1);
    processor.onaudioprocess = (event) =>
      onFrame(new Float32Array(event.inputBuffer.getChannelData(0)));
    source.connect(processor);
    // Connected to the output (silently) or the processor never runs.
    const mute = context.createGain();
    mute.gain.value = 0;
    processor.connect(mute).connect(context.destination);
    return {
      echoCancelled: stream
        .getAudioTracks()
        .some((track) => track.getSettings().echoCancellation === true),
      state: () =>
        [
          ...stream
            .getAudioTracks()
            .flatMap((track) => [
              ...(track.readyState === "ended" ? ["ended"] : []),
              ...(track.muted ? ["muted"] : []),
              ...(track.enabled ? [] : ["disabled"]),
            ]),
          ...(context.state === "running" ? [] : [context.state]),
        ].join(" ") || "live",
      stop() {
        processor.onaudioprocess = null;
        stop();
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
};
