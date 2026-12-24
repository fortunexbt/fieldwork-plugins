---
name: fit-to-upload
description: Inspect one local video, preview an exact byte cap, and create a verified MP4 with duration and audio checks.
---

# Fit to Upload

Use this local CLI to inspect one selected video, preview a total byte budget, and create a verified MP4. It needs Python 3.11+, `ffprobe`, and `ffmpeg` with the `libx264` encoder for re-encoding. The input is explicit; the tool never searches folders.

Resolve the installed directory containing this `SKILL.md` and use its `scripts/fit_to_upload.py`; do not resolve the command from the current working directory. Set `CLI` below to that absolute path:

```sh
CLI="<installed-skill-directory>/scripts/fit_to_upload.py"
python3 "$CLI" probe --input clip.mov
python3 "$CLI" plan --input clip.mov --output upload.mp4 --max-mb 25
python3 "$CLI" encode --input clip.mov --output upload.mp4 --max-mb 25
```

Review the plan before encoding. `--max-bytes` is exact bytes; decimal `--max-mb` uses 1 MB = 1,000,000 bytes; binary `--max-mib` uses 1 MiB = 1,048,576 bytes. The cap covers the complete output file, including audio and container overhead. A fitting MP4 with the default `--audio copy` is copied unchanged. Otherwise the first video stream is re-encoded as H.264 at its existing dimensions. Audio tracks are copied by default; use `--audio aac` when MP4 cannot carry the source codec or when copied audio leaves too little size budget, and `--audio drop` only when omitting audio is acceptable. An explicit audio override also re-encodes video, and the plan reports that choice. Video re-encoding can reduce visual quality. Re-encoded output retains all audio tracks but omits subtitle, data, and attachment tracks. Originals stay in place; existing output and receipt paths are refused. A successful encode writes `OUTPUT.receipt.json` with actual size, stream metadata, duration, and fidelity checks.

When the picture looks bad at the original size, `ladder` encodes the same sample at several sizes under the same limit and scores each against the source with SSIM. Pass its `chosen_height` to `encode --height`:

```sh
python3 "$CLI" ladder --input clip.mov --max-mb 25 --sample-seconds 4
python3 "$CLI" encode --input clip.mov --output upload.mp4 --max-mb 25 --height 480
```

For a tiny synthetic local sample, generate test bars and a tone, then use the commands above with `demo.mp4` as input:

```sh
ffmpeg -hide_banner -f lavfi -i testsrc2=size=320x180:rate=15:duration=2 -f lavfi -i sine=frequency=880:sample_rate=44100:duration=2 -shortest -c:v libx264 -preset ultrafast -crf 20 -pix_fmt yuv420p -c:a aac -b:a 96k demo.mp4
```

<!-- answers: written by scripts/sync_contract.py -->
## Read the answer, then check it

Add `--json` to print one JSON envelope on stdout. Without it the command prints a
short report. `--explain` adds the main claims, each with the place in `data` it comes
from and why it holds. `--schema` prints the JSON Schema of the envelope.

| Exit | Status | Meaning |
| --- | --- | --- |
| 0 | `ok` | Finished, nothing to decide. |
| 3 | `needs_attention` | Finished, and something needs a decision. This is not a crash: read `summary` and `warnings`. |
| 1 | `error` | Could not finish. |
| 2 | `error` | The arguments were wrong. |

Before reporting a number, save the answer and let the second program read it. It is
written in another language, shares no code with the tool, and works the values out
again from the same file. Put the sentence you are about to send after `--says`: every
number in it has to be a number in the checked answer.

```sh
python3 scripts/fit_to_upload.py plan --input clip.mov --output upload.mp4 --max-mb 25 --json --explain > answer.json
node scripts/check.mjs answer.json --says "Video gets 440,624 bits a second."
```

Exit 0 means every checked value holds, 3 means something is wrong, and 1 means it
could not check. After a 3, report what it found instead of the number. It also lists
the fields it cannot check; do not call those verified. It needs Node 20 or later. If
Node is missing, say the answer was not checked. It covers `plan`, `encode` and `ladder` for MP4 and MOV files, except the SSIM scores.
<!-- end answers -->
