#!/usr/bin/env python3
"""Turn the Blender renders into what the page loads.

    python art/pack.py RENDERS

Writes site/art/*.webp with ImageMagick, and site/app/layout.js, which holds where each
instrument lies in the two layouts, in millimetres from the top left corner.
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIP = 10
# Where the name of each tool is printed on the foam, from the centre, y up.
LABELS = {
    "wide": {"frame-lab": (-322, -42), "fit-to-upload": (-128, 43), "tablebeam": (-272, -146), "safe-tidy": (92, 22), "cad-rescue": (50, -137), "ci-spend-check": (276, -1), "shipproof": (262, -147), "asset-check": (366, 114)},
    "tall": {"frame-lab": (-113, 119), "ci-spend-check": (58, 150), "asset-check": (156, 60), "tablebeam": (-124, -111), "safe-tidy": (24, -1), "shipproof": (128, -139), "cad-rescue": (-60, -199), "fit-to-upload": (-20, -307)},
}


def main() -> None:
    renders, out = Path(sys.argv[1]), ROOT / "site" / "art"
    out.mkdir(parents=True, exist_ok=True)
    layouts = {}
    for name, layout in json.loads((ROOT / "art" / "pockets.json").read_text())["layouts"].items():
        width, height = layout["size"]
        across, down = (lambda x: round(x + width / 2, 2)), (lambda y: round(height / 2 + LIP - y, 2))
        layouts[name] = {"width": width, "height": height, "lip": LIP, "tools": {
            tool: {"box": [across(spot["bounds"][0]), down(spot["bounds"][3]), across(spot["bounds"][2]), down(spot["bounds"][1])], "at": [across(spot["at"][0]), down(spot["at"][1])],
                   "turn": spot["turn"], "label": [across(LABELS[name][tool][0]), down(LABELS[name][tool][1])]} for tool, spot in layout["tools"].items()}}
    (ROOT / "site" / "app" / "layout.js").write_text("// Written by art/pack.py from art/pockets.json. Millimetres from the top left.\nexport const LAYOUTS = " + json.dumps(layouts, separators=(",", ":")) + ";\n")
    for picture in sorted(renders.glob("*.png")):
        quality = "82" if picture.stem.endswith(("-full", "-empty")) else "88"
        subprocess.run(["magick", str(picture), "-quality", quality, "-define", "webp:method=6", str(out / f"{picture.stem}.webp")], check=True)
    for picture in sorted(renders.glob("wide-*.png")):
        if not picture.stem.endswith(("-full", "-empty")):
            subprocess.run(["magick", str(picture), "-resize", "240x150", "-quality", "86", str(out / f"tray-{picture.stem[5:]}.webp")], check=True)
    print({path.name: path.stat().st_size for path in sorted(out.glob("*.webp"))})


if __name__ == "__main__":
    main()
