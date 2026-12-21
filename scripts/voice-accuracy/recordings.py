"""Import the single-speaker English controls from an existing local STT comparison."""

import json
import sys
import wave
from pathlib import Path

import numpy as np

source, target = map(Path, sys.argv[1:])
target.mkdir(parents=True)
rows = []
for clip in json.loads((source / "manifest.json").read_text())["clips"]:
    if clip["category"] not in {"a_short_question", "b_one_word", "e_accented"}:
        continue
    name = clip["id"]
    if Path(name).name != name:
        raise ValueError(name)
    with wave.open(str(source / "clips" / (name + ".wav"))) as audio:
        if (audio.getnchannels(), audio.getframerate(), audio.getsampwidth()) != (
            1,
            16000,
            2,
        ):
            raise ValueError(name)
        x = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2")
        (x.astype("<f4") / 32768).tofile(target / name)
    rows.append(
        {
            "name": name,
            "kind": clip["category"],
            "ref": clip["text"],
            "ends": [round(clip["speech"][-1][1] * 16000)],
            "sources": clip["sources"],
        }
    )
(target / "manifest.json").write_text(json.dumps(rows, indent=2))
