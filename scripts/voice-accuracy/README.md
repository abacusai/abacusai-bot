# Offline English hearing benchmark

From the repository root, use the locked workspace dependencies, Node 22 or newer, FFmpeg built with Flite (slt and rms), Python 3, NumPy and SciPy. The measured environment used FFmpeg 6.1.1, Flite 2.2, NumPy 1.26.4, SciPy 1.14.1 and Node 24.23.0. No cloud service, API key or hardware microphone is involved. Generated PCM, transcripts and model files stay local. Use fresh directories under ignored `.tmp`.

Supply a local model cache with these files. The hashes are SHA-256 prefixes of the ONNX files used for the measurements.

- `onnx/silero-vad.onnx` (`a4a068cd6cf1ea83`)
- `onnx/smart-turn-v3.2-cpu.onnx` (`2bb026316b14a660`)
- `huggingface.co/onnx-community/moonshine-base-ONNX/resolve/main/` containing config.json, generation_config.json, preprocessor_config.json, tokenizer.json, tokenizer_config.json, onnx/encoder_model_quantized.onnx (`1dd9ab0a7f987113`) and onnx/decoder_model_merged_quantized.onnx (`cc9f3cd6698a369c`).

```bash
mkdir -p .tmp
models=.tmp/hearing-models
python3 scripts/voice-accuracy/corpus.py .tmp/corpus
BASELINE=1 bash scripts/voice-accuracy/run.sh .tmp/corpus "$models" .tmp/before
bash scripts/voice-accuracy/run.sh .tmp/corpus "$models" .tmp/after
```

`BASELINE=1` loads the pre-tuning voice-mode.ts from local merge 75b4eae88 without switching branches. The other hearing dependencies are identical at that merge and the tuning commit. Each output directory has per-clip JSONL and a summary. To rescore, run `python3 scripts/voice-accuracy/score.py .tmp/after/*.jsonl`. An optional import of the earlier local speech comparison uses `python3 scripts/voice-accuracy/recordings.py /path/to/stt-compare .tmp/natural`. Run the same two commands on that corpus with new output directories. Retain the source and license metadata and keep recordings out of Git.

Four independent Node processes each run single-threaded WASM. Set `WORKERS=1` to run serially. Set `ONLY='^(clean|barge)$'` for a subset. Set `MEMO=1` on both runs to reuse exact ASR and Smart Turn inputs by hash for experiments that leave models, preprocessing and runtime unchanged. Recreate the corpus in a new directory when any of these change. Memoized wall times cannot be compared to fresh inference.

## Measurement boundary

The harness bundles the app in memory. It feeds the real VoiceLoop after microphone setup, replaces file transport with disk reads, and records the result at the entrance to dispatch. It runs the app’s Silero, frame logic, Smart Turn, Moonshine q8 model worker, live transcript, weak-speech and disagreement checks. No generated answer, permission or task runs. The barge cases simulate a playing speaker with echo cancellation and count actual speaker stops. Frame processing waits for inference before advancing. This measures endpoint decisions on the audio timeline. Wall time includes all the repeated live decodes under CPU contention and excludes model loading. Neither measures time to audible reply.

The 80 utterances alternate speakers. Variants use the same voice per prompt. Pauses join independently rendered halves. Each masker is scaled to 20, 10 or 0 dB relative to whole-utterance RMS. Babble sums six other utterances. Mask-only controls use the same levels. The 16 paired cases have a 1.3 s gap. The 16 one-word controls and 16 barge cases are scored separately.

WER is total word edits divided by reference words after case, punctuation, small integer, dollar and a.m./p.m. normalization. Rejected or missing words count as deletions. A repeat means at least one nonempty result failed the gate. A miss means there was no accepted text. Garbage counts mask-only clips with accepted text. Splits count clips with more endpoints than intended. Merges count pairs with only one endpoint after the second request begins. Endpoint delay runs from the final reference boundary to the last decision, conditional on a decision. Some clips can end early. Inspect the JSONL for recognized words and individual decisions.
