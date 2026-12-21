import type { VoiceDownloadProgress } from "@abacus-ai/contract/voice";

import { impl, isType, onIpcEvents, stream } from "./impl";

export const voiceRouter = impl.voice.router({
  whisper: {
    fetch: impl.voice.whisper.fetch.handler(async ({ input, context }) => {
      const { data, ...result } =
        await context.deps.serviceHost.voiceModelService.fetchFile(input.url);
      // An ArrayBuffer has no wire form; its bytes as a Uint8Array do.
      return data == null ? result : { ...result, data: new Uint8Array(data) };
    }),
    prepare: impl.voice.whisper.prepare.handler(({ input, context }) =>
      context.deps.serviceHost.voiceModelService.prepare(input.model)
    ),
    progress: impl.voice.whisper.progress.handler(({ context, signal }) =>
      stream<VoiceDownloadProgress>({
        path: "voice.whisper.progress",
        context,
        signal,
        attach: onIpcEvents(
          context,
          isType("voice-download-progress"),
          (event) =>
            event.type === "voice-download-progress" ? event.progress : null
        ),
        coalesceKey: (progress) => `${progress.model}/${progress.file}`,
      })
    ),
  },
  speak: impl.voice.speak.handler(({ input, context, signal }) =>
    context.deps.serviceHost.cloudSpeech(input.text, signal, input.voice)
  ),
  // Audio leaves the device only with the setting on, checked here too.
  hear: impl.voice.hear.handler(({ input, context, signal }) =>
    context.deps.tables.prefsStore.get().voiceCloudHearing === true
      ? context.deps.serviceHost.cloudHearing(input.audio, signal)
      : { text: null, credits: null, error: "cloud hearing is off" }
  ),
  converse: impl.voice.converse.handler(({ input, context, signal }) =>
    context.deps.serviceHost.voiceTalk(input, signal)
  ),
  language: impl.voice.language.handler(({ context }) =>
    context.deps.serviceHost.dictationLanguage()
  ),
  dictated: impl.voice.dictated.handler(({ context }) =>
    context.deps.serviceHost.dictated()
  ),
  requestMicrophone: impl.voice.requestMicrophone.handler(({ context }) =>
    context.deps.host.requestMicrophoneAccess()
  ),
});
