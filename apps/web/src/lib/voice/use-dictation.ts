import { useLayoutEffect, useEffect, useRef, useState } from "react";

import { getTransport, type Transport } from "#renderer/data/transport";

import { captureHidden, stopWhenHidden } from "./capture-lifetime";
import { VoiceOperation, type VoiceError, type VoiceState } from "./operation";
import { startRecording, decodeForWhisper } from "./recorder";
import { configureVoice, prepareDictation, transcribe } from "./whisper";
export const useDictation = (
  transport: Transport | null,
  sessionId: string,
  onTranscript: (text: string) => void
) => {
  const [state, setState] = useState<VoiceState>("idle");
  const [error, setError] = useState<VoiceError | null>(null);
  const [level, setLevel] = useState(0);
  const callback = useRef(onTranscript);
  useEffect(() => {
    callback.current = onTranscript;
  }, [onTranscript]);
  const operation = useRef<VoiceOperation | null>(null);
  useLayoutEffect(() => {
    if (!transport) return;
    configureVoice(transport);
    const value = new VoiceOperation({
      permission: () => transport.client.voice.requestMicrophone({}),
      record: (signal) => {
        void prepareDictation();
        return startRecording(setLevel, signal, () => {
          value.cancel();
          setError("no-microphone");
          setState("error");
        });
      },
      transcribe: async (clip) =>
        transcribe(await decodeForWhisper(clip.audio)),
      transcript: (text) => {
        callback.current(text);
        void transport.client.voice.dictated({}).catch(() => undefined);
      },
      state: (value) => {
        if (value === "starting" || value === "idle") setError(null);
        setState(value);
      },
      error: setError,
    });
    operation.current = value;
    const detach = stopWhenHidden(() => value.cancel());
    return () => {
      detach();
      operation.current = null;
      void value.dispose();
    };
  }, [transport, sessionId]);
  return {
    state,
    level,
    error,
    start: () =>
      captureHidden()
        ? Promise.resolve()
        : (operation.current?.start() ?? Promise.resolve()),
    end: () => operation.current?.end() ?? Promise.resolve(),
    cancel: () => operation.current?.cancel(),
  };
};

export const useConnectedDictation = (
  sessionId: string,
  onTranscript: (text: string) => void
) => {
  const [transport, setTransport] = useState<Transport | null>(null);
  useEffect(() => {
    let live = true;
    void getTransport()
      .then((value) => {
        if (live) setTransport(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return useDictation(transport, sessionId, onTranscript);
};
