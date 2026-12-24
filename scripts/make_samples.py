#!/usr/bin/env python3
"""Cut the Fit to Upload sample from the official film.

The clip is five seconds of Big Buck Bunny (c) Blender Foundation, CC BY 3.0, cut on
a keyframe with stream copy, so every frame is the original encode. Pass the unzipped
640x360 release from
https://download.blender.org/peach/bigbuckbunny_movies/BigBuckBunny_640x360.m4v.zip
"""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

CLIP = Path(__file__).resolve().parents[1] / "samples" / "fit-to-upload" / "clip.mp4"
SOURCE_SHA256 = "738e2f999860553d056dd79c952f58f63cbb73892a57c72342ce9e5330d9d2d7"
START_SECONDS = "75.541667"
DURATION_SECONDS = "5"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="BigBuckBunny_640x360.m4v")
    args = parser.parse_args()
    if hashlib.sha256(args.source.read_bytes()).hexdigest() != SOURCE_SHA256:
        parser.error("source is not the published BigBuckBunny_640x360.m4v")
    CLIP.parent.mkdir(parents=True, exist_ok=True)
    CLIP.unlink(missing_ok=True)
    subprocess.run([
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", START_SECONDS, "-i", str(args.source), "-t", DURATION_SECONDS,
        "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1", "-c", "copy", "-f", "mp4", "-movflags", "+faststart", "-fflags", "+bitexact", str(CLIP),
    ], capture_output=True, check=True, timeout=180)
    print(json.dumps({"bytes": CLIP.stat().st_size, "sha256": hashlib.sha256(CLIP.read_bytes()).hexdigest()}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
