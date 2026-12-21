"""Generate 16 kHz float PCM locally. Each reference gets the same speaker across variants."""

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy import signal

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
refs = Path(__file__).with_name("english.txt").read_text().splitlines()
rng = np.random.default_rng(22012)
rate = 16000
clips = []


def level(x, rms):
    return x * (rms / np.sqrt(np.mean(x * x)))


def speech(text, voice, speed=1):
    # Use a text file so punctuation cannot become a filter expression.
    (out / "line.txt").write_text(text)
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"flite=textfile=line.txt:voice={voice}",
            "-af",
            f"atempo={speed}",
            "-ar",
            str(rate),
            "-f",
            "f32le",
            "-",
        ],
        cwd=out,
    )
    x = np.frombuffer(raw, dtype="<f4")
    active = np.flatnonzero(abs(x) > 0.002)
    return level(x[active[0] : active[-1] + 1], 0.045)


def save(i, kind, x, text, ends=None):
    name = f"{kind}-{i:02d}"
    np.clip(x, -1, 1).astype("<f4").tofile(out / name)
    clips.append(
        {
            "name": name,
            "kind": kind,
            "ref": text,
            "voice": voices[i % 2],
            "ends": ends if ends is not None else [len(x)],
        }
    )


voices = ["slt", "rms"]
clean = [speech(t, voices[i % 2]) for i, t in enumerate(refs)]


def silence(seconds):
    return np.zeros(round(rate * seconds))


band = signal.butter(3, [250, 3800], fs=rate, btype="bandpass", output="sos")
for i, (text, x) in enumerate(zip(refs, clean)):
    voice = voices[i % 2]
    save(i, "clean", x, text)
    save(i, "quiet", level(x, 0.005), text)
    save(i, "fast", speech(text, voice, 1.4), text)
    save(i, "laptop", signal.sosfilt(band, x), text)
    room = rng.normal(size=4000) * np.exp(-np.arange(4000) / 600) * 0.025
    room[0] = 1
    save(i, "reverb", signal.fftconvolve(x, room), text, [len(x)])
    words = text.split()
    mid = len(words) // 2
    a, b = [speech(" ".join(piece), voice) for piece in (words[:mid], words[mid:])]
    save(i, "pause", np.r_[a, silence(0.55), b], text)
    for kind in ["room", "babble"]:
        if kind == "room":
            noise = signal.lfilter([1], [1, -0.94], rng.normal(size=len(x)))
        else:
            noise = sum(
                np.resize(np.roll(clean[j], rng.integers(len(clean[j]))), len(x))
                for j in rng.choice(
                    np.delete(np.arange(len(clean)), i), 6, replace=False
                )
            )
        for db in [20, 10, 0]:
            mask = level(noise, 0.045 * 10 ** (-db / 20))
            save(i, kind + str(db), x + mask, text)
            if i < 16:
                save(i, kind + str(db) + "-only", mask, "", [])
    if i < 16:
        pair = np.r_[x, silence(1.3), clean[i + 16]]
        save(i, "pair", pair, text + " " + refs[i + 16], [len(x), len(pair)])
for i, text in enumerate(
    ["Yes", "No", "Stop", "Wait", "Cancel", "Continue", "Okay", "Thanks"]
):
    for j, voice in enumerate(voices):
        save(2 * i + j, "single", speech(text, voice), text)
(out / "manifest.json").write_text(json.dumps(clips, indent=2))
