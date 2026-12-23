#!/usr/bin/env python3
"""Draw the foam insert of the case on the site, then damage a copy of it on purpose.

The good drawing comes from art/pockets.json, the same outlines the picture is made
from. The damaged copy carries faults real exporters and interrupted uploads leave
behind, each written here by hand, so CAD Rescue has something true to repair and
nobody has to guess which entities were hurt. Needs ezdxf.
"""
import io
import json
import math
from pathlib import Path

import ezdxf

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "samples" / "cad-rescue"


def drawing():
    layout = json.loads((ROOT / "art" / "pockets.json").read_text())
    document = ezdxf.new("R2000", units=ezdxf.units.MM)
    for name, color in (("FOAM_EDGE", 7), ("POCKETS", 5), ("FINGER_HOLES", 3), ("SCREWS", 1)):
        document.layers.add(name, color=color)
    space, named = document.modelspace(), {}
    wide = layout["layouts"]["wide"]
    (width, height), corner = wide["size"], 14
    x, y = width / 2, height / 2
    edge = {"layer": "FOAM_EDGE"}
    named["bottom"] = space.add_line((-x + corner, -y), (x - corner, -y), dxfattribs=edge)
    named["right"] = space.add_line((x, -y + corner), (x, y - corner), dxfattribs=edge)
    named["top"] = space.add_line((x - corner, y), (-x + corner, y), dxfattribs=edge)
    named["left"] = space.add_line((-x, y - corner), (-x, -y + corner), dxfattribs=edge)
    for cx, cy, start in ((x, y, 0), (-x, y, 90), (-x, -y, 180), (x, -y, 270)):
        space.add_arc((cx - math.copysign(corner, cx), cy - math.copysign(corner, cy)), corner, start, start + 90, dxfattribs=edge)
        named[f"screw{start}"] = space.add_circle((cx - math.copysign(11, cx), cy - math.copysign(11, cy)), 2.2, dxfattribs={"layer": "SCREWS"})
    for tool, place in wide["tools"].items():
        turn = math.radians(place["turn"])
        points = [(round(px * math.cos(turn) - py * math.sin(turn) + place["at"][0], 3), round(px * math.sin(turn) + py * math.cos(turn) + place["at"][1], 3))
                  for px, py in layout["tools"][tool]["pocket"]]
        named[tool] = space.add_lwpolyline(points, close=True, dxfattribs={"layer": "POCKETS"})
    for tool, (hx, hy, radius) in {"frame-lab": (-257, 20, 13), "ci-spend-check": (218, 60, 13), "asset-check": (347, -8, 12), "shipproof": (243, -52, 11), "tablebeam": (-137, -58, 13)}.items():
        named[f"finger-{tool}"] = space.add_circle((hx, hy), radius, dxfattribs={"layer": "FINGER_HOLES"})
    stream = io.StringIO()
    document.write(stream)
    lines = stream.getvalue().split("\n")
    # Times and random identifiers would make every run a different file.
    for index, line in enumerate(lines):
        if line in ("$TDCREATE", "$TDUPDATE", "$TDUCREATE", "$TDUUPDATE"):
            lines[index + 2] = "2461368.0"
        elif line in ("$FINGERPRINTGUID", "$VERSIONGUID"):
            lines[index + 2] = "{00000000-0000-0000-0000-000000000000}"
        elif line.startswith(f"{ezdxf.__version__} @ "):
            lines[index] = ezdxf.__version__
    return "\n".join(lines), {name: entity.dxf.handle for name, entity in named.items()}


def damage(text, handles):
    """Break a copy in seven ways, then cut the end off."""
    def edit(name, old, new):
        nonlocal text
        start = text.index(f"\n  5\n{handles[name]}\n", text.index("\nENTITIES\n"))
        end = text.index("\n  0\n", start + 5)
        record = text[start:end]
        if old not in record:
            raise SystemExit(f"{name}: expected {old!r} in the record")
        text = text[:start] + record.replace(old, new, 1) + text[end:]

    # A European export writes decimal commas.
    edit("finger-frame-lab", " 40\n13.0", " 40\n13,0")
    x = text[text.index(f"\n  5\n{handles['tablebeam']}\n"):].split("\n 10\n", 1)[1].split("\n", 1)[0]
    edit("tablebeam", f" 10\n{x}\n", f" 10\n{x.replace('.', ',')}\n")
    edit("screw90", " 40\n2.2", " 40\n2.2mm")
    edit("right", "\n 10\n", "\n 1O\n")                                     # The letter O for a zero.
    edit("screw270", f"\n  5\n{handles['screw270']}", f"\n  5\n{handles['screw180']}")  # Two entities, one handle.
    edit("cad-rescue", "\n  8\nPOCKETS", "\n  8\nPOCKETS\n  6\nCUTLINE2")   # A linetype no table defines.
    edit("safe-tidy", "\n  8\nPOCKETS", "\n  8\nPOCKETS\n 62\n999")         # A colour index that does not exist.
    # The upload stopped inside the last circle.
    last = text.index(f"\n  5\n{handles['finger-tablebeam']}\n", text.index("\nENTITIES\n"))
    return text[:text.index("\n 20\n", last)] + "\n"


def main():
    text, handles = drawing()
    (OUT / "case-foam.dxf").write_text(text)
    (OUT / "case-foam-damaged.dxf").write_text(damage(text, handles))
    print({path.name: path.stat().st_size for path in sorted(OUT.glob("*.dxf"))})


if __name__ == "__main__":
    main()
