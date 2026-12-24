#!/usr/bin/env python3
"""Lay out the case: silhouettes of the eight instruments and where each one sits.

Units are millimetres, y up, origin at the centre of the foam. The Blender scene
cuts its pockets from art/pockets.json, and scripts/make_samples.py turns the same
outlines into the DXF that CAD Rescue opens, so the drawing and the picture agree.
Needs shapely, which nothing at runtime depends on.
"""
import json
from pathlib import Path

from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

HERE = Path(__file__).resolve().parent


def rounded(cx, cy, w, h, r):
    return box(cx - w / 2 + r, cy - h / 2 + r, cx + w / 2 - r, cy + h / 2 - r).buffer(r)


def bar(x1, y1, x2, y2, w):
    return LineString([(x1, y1), (x2, y2)]).buffer(w / 2)


TOOLS = {
    # A panel meter: chunky body, one knob.
    "frame-lab": [rounded(0, 0, 124, 164, 16)],
    # A bar clamp: rail, fixed jaw at the left, sliding jaw, turned handle.
    "fit-to-upload": [rounded(5, 26, 236, 15, 3), rounded(-104, -4, 24, 76, 7), rounded(42, -4, 24, 76, 7),
                      bar(42, -24, 118, -24, 11), rounded(100, -24, 58, 25, 11)],
    # A reading glass.
    "tablebeam": [Point(0, 42).buffer(50), rounded(0, -58, 23, 106, 10)],
    # A hand stamp seen from the side.
    "shipproof": [Point(0, 44).buffer(23), rounded(0, 8, 17, 60, 5), Polygon([(-20, -10), (20, -10), (37, -34), (-37, -34)]),
                  rounded(0, -42, 82, 24, 4)],
    # A tape measure with some blade out.
    "safe-tidy": [rounded(-24, 0, 100, 96, 26), rounded(56, -35, 92, 21, 2), rounded(100, -38, 8, 27, 2)],
    # Dividers, lying on their side.
    "cad-rescue": [Point(-88, 0).buffer(15), bar(-112, 0, -92, 0, 11), bar(-88, 5, 98, 33, 11), bar(-88, -5, 98, -33, 11), bar(-8, -26, -8, 26, 7)],
    # A stopwatch.
    "ci-spend-check": [Point(0, -8).buffer(55), rounded(0, 56, 20, 26, 5), bar(34, 38, 44, 49, 13)],
    # A spring balance, lying on its side.
    "asset-check": [rounded(0, 0, 146, 36, 9), Point(-84, 0).buffer(15), bar(72, 0, 92, 0, 8), Point(104, 0).buffer(14)],
}
LAYOUTS = {
    "wide": {"size": [800, 330], "at": {
        "frame-lab": (-322, 54, 0), "fit-to-upload": (-122, 100, 0), "tablebeam": (-226, -76, -62),
        "safe-tidy": (98, 88, 0), "cad-rescue": (68, -84, 0), "ci-spend-check": (276, 76, 0),
        "shipproof": (262, -78, 0), "asset-check": (368, 10, -90)}},
    "tall": {"size": [390, 640], "at": {
        "frame-lab": (-113, 214, 0), "ci-spend-check": (58, 226, 0), "asset-check": (158, 190, -90),
        "tablebeam": (-122, 10, 14), "safe-tidy": (28, 64, 0), "shipproof": (128, -72, 0),
        "cad-rescue": (-36, -148, 0), "fit-to-upload": (-28, -252, 0)}},
}


def ring(geometry):
    return [[round(x, 3), round(y, 3)] for x, y in geometry.exterior.simplify(0.05).coords[:-1]]


def main():
    result = {"tools": {}, "layouts": {}}
    pockets = {}
    for name, shapes in TOOLS.items():
        silhouette = unary_union(shapes)
        # Foam is cut a little wide, with inside corners the router can reach.
        pockets[name] = silhouette.buffer(9).buffer(-6)
        result["tools"][name] = {"silhouette": ring(silhouette), "pocket": ring(pockets[name])}
    for name, layout in LAYOUTS.items():
        placed = {tool: affinity.translate(affinity.rotate(pockets[tool], turn, origin=(0, 0)), x, y) for tool, (x, y, turn) in layout["at"].items()}
        width, height = layout["size"]
        frame = box(-width / 2, -height / 2, width / 2, height / 2)
        tools, problems = list(placed), []
        for index, tool in enumerate(tools):
            if not frame.buffer(-8).contains(placed[tool]):
                problems.append(f"{name}: {tool} leaves the foam {placed[tool].bounds}")
            for other in tools[index + 1:]:
                gap = placed[tool].distance(placed[other])
                if gap < 6:
                    problems.append(f"{name}: {tool} and {other} are {gap:.1f} mm apart")
        if problems:
            raise SystemExit("\n".join(problems))
        result["layouts"][name] = {"size": layout["size"], "tools": {
            tool: {"at": [x, y], "turn": turn, "bounds": [round(value, 2) for value in placed[tool].bounds]} for tool, (x, y, turn) in layout["at"].items()}}
    (HERE / "pockets.json").write_text(json.dumps(result, separators=(",", ":")) + "\n")
    print({name: {tool: item["bounds"] for tool, item in layout["tools"].items()} for name, layout in result["layouts"].items()})


if __name__ == "__main__":
    main()
