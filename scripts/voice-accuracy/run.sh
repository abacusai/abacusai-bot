#!/usr/bin/env bash
# From the repository root, with dependencies already installed.
set -eu
corpus=${1:?supply the generated corpus directory}
models=${2:?supply the local model cache directory}
out=${3:?supply a new output directory}
workers=${WORKERS:-4}
[[ $workers =~ ^[1-9][0-9]*$ ]]
mkdir "$out"
pids=()
for ((part=0;part<workers;part++)); do
  node scripts/voice-accuracy/run.mjs "$corpus" "$models" "$out/$part.jsonl" "$part" "$workers" >"$out/$part.log" &
  pids+=("$!")
done
status=0
for pid in "${pids[@]}"; do
  wait "$pid" || status=1
done
if ((status)); then exit 1; fi
python3 scripts/voice-accuracy/score.py "$out"/*.jsonl >"$out/summary.json"
cat "$out/summary.json"
