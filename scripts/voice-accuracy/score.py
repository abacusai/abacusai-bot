"""Corpus WER counts misses and rejected words as deletions. No fuzzy credit."""

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np


def tokens(s):
    # Score numerals and their spoken forms alike, without correcting homophones.
    small = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ]
    tens = [
        "_",
        "_",
        "twenty",
        "thirty",
        "forty",
        "fifty",
        "sixty",
        "seventy",
        "eighty",
        "ninety",
    ]

    def spell(match):
        n = int(match[0])
        if n < 20:
            return small[n]
        return tens[n // 10] + (" " + small[n % 10] if n % 10 else "")

    s = re.sub(r"\$(\d+)", r"\1 dollars", s.lower())
    s = re.sub(r"\b\d{1,2}\b", spell, s)
    s = re.sub(r"\b([ap])\.?\s?m\b", r"\1 m", s)
    return re.findall(r"[a-z0-9]+", s.replace("'", "").replace("’", ""))


def distance(a, b):
    d = list(range(len(b) + 1))
    for i, x in enumerate(a):
        row = [i + 1]
        for j, y in enumerate(b):
            row.append(min(row[j] + 1, d[j + 1] + 1, d[j] + (x != y)))
        d = row
    return d[-1]


def summary(rows):
    errors = words = repeat = misses = false_accept = splits = merges = cut = 0
    delay, wall = [], []
    for r in rows:
        ts = r["turns"]
        accepted = [t["heard"] for t in ts if not t["repeat"] and t["heard"]]
        a, b = tokens(r["ref"]), tokens(" ".join(accepted))
        words += len(a)
        errors += distance(a, b)
        repeat += any(t["repeat"] for t in ts)
        misses += not accepted
        false_accept += bool(accepted) and not a
        cut += r.get("cut") is not None
        wall.append(r["wall"])
        if a:
            splits += len(ts) > len(r["ends"])
            if len(r["ends"]) == 2 and len(ts) == 1:
                merges += ts[0]["at"] > r["ends"][0] / 16 + 1300
            if ts:
                delay.append(ts[-1]["at"] - r["ends"][-1] / 16)
    n = len(rows)

    def pct(v):
        return round(100 * v / n, 1)

    return {
        "n": n,
        "wer": round(100 * errors / words, 1) if words else None,
        "repeat": pct(repeat),
        "miss": pct(misses),
        "garbage": pct(false_accept),
        "splits": splits,
        "merges": merges,
        "cut": cut,
        "end50": round(np.median(delay)) if delay else None,
        "end95": round(np.percentile(delay, 95)) if delay else None,
        "wall50": round(np.median(wall)),
    }


def load(paths):
    groups = defaultdict(list)
    seen = set()
    for path in paths:
        for line in Path(path).read_text().splitlines():
            r = json.loads(line)
            if r["name"] in seen:
                raise ValueError(r["name"])
            seen.add(r["name"])
            groups[r["kind"]].append(r)
    return {k: summary(v) for k, v in sorted(groups.items())}


if __name__ == "__main__":
    print(json.dumps(load(sys.argv[1:]), indent=2))
