#!/usr/bin/env python3
"""Draw the case and its eight instruments, and write what the page loads.

    python art/draw_case.py          needs rsvg-convert and ImageMagick

Each instrument is described the way a machinist would: plates with a thickness and turned
parts with a profile, in millimetres. This draws them from above as SVG, lit from the top
left, and saves site/art/*.webp and site/app/layout.js. The outlines the foam is cut to are
in art/pockets.json.
"""
import csv
import html
import json
import math
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SHAPES = json.loads((HERE / "pockets.json").read_text())
PIXELS, LIP = 3.2, 10
LABELS = {
    "wide": {"frame-lab": (-322, -42), "fit-to-upload": (-128, 43), "tablebeam": (-272, -146), "safe-tidy": (92, 22), "cad-rescue": (50, -137), "ci-spend-check": (276, -1), "shipproof": (262, -147), "asset-check": (366, 114)},
    "tall": {"frame-lab": (-113, 119), "ci-spend-check": (58, 150), "asset-check": (156, 60), "tablebeam": (-124, -111), "safe-tidy": (24, -1), "shipproof": (128, -139), "cad-rescue": (-60, -199), "fit-to-upload": (-20, -307)},
}
# Colour and finish: how strongly the light and dark sides show.
M = {
    "bakelite": ("#2a323b", "gloss"), "black": ("#1d2024", "matte"), "black_gloss": ("#1b1d21", "gloss"), "dial": ("#f3f0e4", "flat"), "paper": ("#f8f7f1", "flat"),
    "yellow_paper": ("#f6df6c", "flat"), "ink": ("#14263a", "flat"), "steel": ("#c3cad1", "metal"), "steel_brushed": ("#b4bcc4", "metal"), "dark_steel": ("#454d56", "flat"),
    "brass": ("#d6a040", "metal"), "red": ("#d4281f", "gloss"), "red_rubber": ("#a3281f", "matte"), "yellow": ("#f7b500", "gloss"), "green": ("#1f7a4d", "gloss"), "beech": ("#d9a263", "wood"),
}


# Outlines, in millimetres.
def arc(cx, cy, r, start, end, steps=24):
    return [(cx + r * math.cos(math.radians(start + (end - start) * i / steps)), cy + r * math.sin(math.radians(start + (end - start) * i / steps))) for i in range(steps + 1)]


def circle(cx, cy, r, steps=96):
    return arc(cx, cy, r, 0, 360, steps)[:-1]


def rounded(cx, cy, w, h, r):
    x, y = w / 2 - r, h / 2 - r
    return arc(cx + x, cy + y, r, 0, 90) + arc(cx - x, cy + y, r, 90, 180) + arc(cx - x, cy - y, r, 180, 270) + arc(cx + x, cy - y, r, 270, 360)


def mix(color, other, share):
    a, b = ([int(value[i:i + 2], 16) for i in (1, 3, 5)] for value in (color, other))
    return "#" + "".join(f"{round(x + (y - x) * share):02x}" for x, y in zip(a, b))


def path(ring):
    return "M" + "L".join(f"{x:.2f} {-y:.2f}" for x, y in ring) + "Z"


class Kit:
    """Collects the parts of one instrument, lowest first, as SVG."""

    turn = 0.0  # How far the instrument lies turned in the case, so the light stays put.

    def __init__(self, name):
        self.name, self.parts, self.defs = name, [], []

    def gradient(self, start, end, stops):
        key = f"{self.name}-{len(self.defs)}"
        self.defs.append(f'<linearGradient id="{key}" gradientUnits="userSpaceOnUse" x1="{start[0]:.2f}" y1="{-start[1]:.2f}" x2="{end[0]:.2f}" y2="{-end[1]:.2f}">'
                         + "".join(f'<stop offset="{at}" stop-color="{color}"/>' for at, color in stops) + "</linearGradient>")
        return f"url(#{key})"

    def light(self):
        """Towards the lamp, in the instrument's own frame."""
        angle = math.radians(125 - self.turn)
        return math.cos(angle), math.sin(angle)

    def add(self, level, markup):
        self.parts.append((level, len(self.parts), markup))

    def solid(self, shape, level, height, mat, across, edge):
        """A part with a lit rim, a shaded rim and its shadow on whatever is below it."""
        color, finish = mat
        key = f"{self.name}-{len(self.defs)}"
        self.defs.append(f'<clipPath id="{key}"><path d="{shape}" clip-rule="evenodd"/></clipPath>')
        lx, ly = self.light()
        drop = min(7.0, height * 0.22)
        out = f'<path d="{shape}" fill="#081420" opacity="{0.42 if height > 3 else 0.25}" fill-rule="evenodd" transform="translate({-lx * drop:.2f} {ly * drop:.2f})" filter="url(#soft{2 if height > 8 else 1})"/>' if height > 0.6 else ""
        out += f'<path d="{shape}" fill="{across}" fill-rule="evenodd"/>'
        if edge > 0.25:
            shine = {"gloss": 0.55, "metal": 0.8, "wood": 0.4, "matte": 0.22}.get(finish, 0.3)
            edge = min(edge, 3.4)
            out += f'<g clip-path="url(#{key})" fill="none" stroke-width="{min(edge, 3.4) * 1.5:.2f}"><path d="{shape}" stroke="#fff" opacity="{shine}" transform="translate({-lx * edge * 0.45:.2f} {ly * edge * 0.45:.2f})" filter="url(#fine)"/><path d="{shape}" stroke="#04090f" opacity="0.5" transform="translate({lx * edge * 0.45:.2f} {-ly * edge * 0.45:.2f})" filter="url(#fine)"/></g>'
        self.add(level, out)

    def plate(self, rings, low, high, mat, bevel=1.0, location=(0, 0, 0), rotation=(0, 0, 0)):
        rings = rings if isinstance(rings[0][0], (tuple, list)) else [rings]
        c, s = math.cos(math.radians(rotation[2])), math.sin(math.radians(rotation[2]))
        rings = [[(x * c - y * s + location[0], x * s + y * c + location[1]) for x, y in ring] for ring in rings]
        color, finish = mat
        xs, ys = [x for x, _ in rings[0]], [y for _, y in rings[0]]
        middle, reach = ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2), max(max(xs) - min(xs), max(ys) - min(ys)) * 0.6
        lx, ly = self.light()
        start, end = (middle[0] + lx * reach, middle[1] + ly * reach), (middle[0] - lx * reach, middle[1] - ly * reach)
        stops = {"metal": [(0, mix(color, "#ffffff", 0.6)), (0.35, color), (0.55, mix(color, "#ffffff", 0.35)), (1, mix(color, "#1a2632", 0.38))],
                 "gloss": [(0, mix(color, "#ffffff", 0.3)), (0.4, color), (1, mix(color, "#000000", 0.32))],
                 "wood": [(0, mix(color, "#ffffff", 0.22)), (1, mix(color, "#5b2f10", 0.3))]}.get(finish, [(0, mix(color, "#ffffff", 0.08)), (1, mix(color, "#000000", 0.08))])
        self.solid(" ".join(path(ring) for ring in rings), high, high - low, mat, self.gradient(start, end, stops), bevel)

    def turned(self, profile, mat, location=(0, 0, 0), along="z", steps=96, flutes=0, depth=0.0, rotation=(0, 0, 0)):
        """A turned part: (distance along the axis, radius) pairs spun round it."""
        color, finish = mat
        x, y, z = location
        if along == "z" and not any(rotation):
            top, widest = profile[-1], max(radius for _, radius in profile)
            ring = [(x + (widest - (depth * (0.5 + 0.5 * math.cos(flutes * math.radians(a))) if flutes else 0)) * math.cos(math.radians(a)), y + (widest - (depth * (0.5 + 0.5 * math.cos(flutes * math.radians(a))) if flutes else 0)) * math.sin(math.radians(a))) for a in range(0, 360, 1 if flutes else 3)]
            self.plate(ring, z + profile[0][0], z + top[0], mat, max(0.5, (widest - top[1]) * 1.6))
            return
        angle = math.radians(rotation[2] if any(rotation) else {"x": 0, "y": 90}[along])
        dx, dy = math.cos(angle), math.sin(angle)
        place = lambda along_axis, off: (x + dx * along_axis - dy * off, y + dy * along_axis + dx * off)
        ring = [place(p, r) for p, r in profile] + [place(p, -r) for p, r in reversed(profile)]
        reach, lx = max(r for _, r in profile), 0
        side = 1 if (-dy * self.light()[0] + dx * self.light()[1]) >= 0 else -1
        start, end = place(0, reach * side), place(0, -reach * side)
        dark, pale = mix(color, "#0a1118" if finish != "wood" else "#4a240b", 0.62), mix(color, "#ffffff", {"metal": 0.85, "gloss": 0.55, "wood": 0.35}.get(finish, 0.2))
        stops = [(0, mix(color, "#0a1118", 0.35)), (0.16, color), (0.3, pale), (0.44, color), (0.72, mix(color, dark, 0.55)), (0.9, dark), (1, mix(dark, color, 0.35))]
        level = z + reach
        self.solid(path(ring), level, reach * 2, mat, self.gradient(start, end, stops), 0)
        lines = []
        if flutes:
            low, high = profile[0][0], profile[-1][0]
            for index in range(1, flutes // 2):
                off = reach * math.cos(math.pi * index / (flutes // 2))
                a, b = place(low + 0.8, off), place(high - 0.8, off)
                lines.append(f"M{a[0]:.2f} {-a[1]:.2f}L{b[0]:.2f} {-b[1]:.2f}")
        elif len(profile) > 60:
            peaks = [i for i in range(1, len(profile) - 1) if profile[i][1] < profile[i - 1][1] and profile[i][1] <= profile[i + 1][1]]
            for index in peaks:
                a, b = place(profile[index][0], profile[index][1]), place(profile[index][0] + 0.8, -profile[index][1])
                lines.append(f"M{a[0]:.2f} {-a[1]:.2f}L{b[0]:.2f} {-b[1]:.2f}")
        if finish == "wood":
            low, high = profile[0][0], profile[-1][0]
            for index in range(9):
                off = reach * (-0.8 + 0.2 * index)
                inside = [p for p, r in profile if r > abs(off) + 0.4]
                if len(inside) > 1:
                    a, m, b = place(min(inside), off), place((low + high) / 2, off * 1.06), place(max(inside), off)
                    lines.append(f"M{a[0]:.2f} {-a[1]:.2f}Q{m[0]:.2f} {-m[1]:.2f} {b[0]:.2f} {-b[1]:.2f}")
        if lines:
            self.add(level + 0.01, f'<path d="{"".join(lines)}" fill="none" stroke="{dark}" stroke-width="{0.5 if finish == "wood" else 0.55}" opacity="{0.35 if finish == "wood" else 0.7}"/>')

    def wire(self, points, radius, mat, z, closed=False):
        shape = "M" + "L".join(f"{x:.2f} {-y:.2f}" for x, y in points) + ("Z" if closed else "")
        lx, ly = self.light()
        pen = 'fill="none" stroke-linecap="round" stroke-linejoin="round"'
        self.add(z, f'<path d="{shape}" {pen} stroke="#081420" opacity="0.4" stroke-width="{radius * 2}" transform="translate({-lx * 3:.2f} {ly * 3:.2f})" filter="url(#soft1)"/><path d="{shape}" {pen} stroke="{mix(mat[0], "#0a1118", 0.5)}" stroke-width="{radius * 2}"/>'
                 f'<path d="{shape}" {pen} stroke="{mat[0]}" stroke-width="{radius * 1.3:.2f}" transform="translate({lx * radius * 0.25:.2f} {-ly * radius * 0.25:.2f})"/><path d="{shape}" {pen} stroke="#fff" opacity="0.85" stroke-width="{radius * 0.45:.2f}" transform="translate({lx * radius * 0.4:.2f} {-ly * radius * 0.4:.2f})"/>')

    def screw(self, x, y, z, r, mat, turn=30):
        self.turned([(0, r), (1.0, r), (1.6, r * 0.8)], mat, (x, y, z), steps=48)
        self.plate(rounded(0, 0, r * 1.5, r * 0.26, 0.05), z + 1.45, z + 1.72, M["black"], 0.02, location=(x, y, 0), rotation=(0, 0, turn))

    def lens(self, x, y, r, z):
        key = f"{self.name}-lens"
        lx, ly = self.light()
        self.defs.append(f'<radialGradient id="{key}"><stop offset="0" stop-color="#dff0fa" stop-opacity="0.05"/><stop offset="0.72" stop-color="#cfe6f4" stop-opacity="0.12"/><stop offset="0.93" stop-color="#46708f" stop-opacity="0.35"/><stop offset="1" stop-color="#0d2233" stop-opacity="0.6"/></radialGradient>')
        a, b = (math.degrees(math.atan2(ly, lx)) + shift for shift in (-34, 30))
        glint = arc(x, y, r * 0.86, a, b) + arc(x + lx * -3.2, y + ly * -3.2, r * 0.82, b, a)
        self.add(z, f'<circle cx="{x}" cy="{-y}" r="{r}" fill="url(#{key})"/><path d="{path(glint)}" fill="#fff" opacity="0.75" filter="url(#fine)"/>')

    def print(self, rows, at, size, z):
        """A small table: the first column ranged left, the others right."""
        columns = [(-32, "start"), (13, "end"), (33, "end")]
        self.add(z, f'<g transform="translate({at[0]} {-at[1]}) rotate({self.turn})" font-family="Avenir Next, Helvetica" font-weight="600" font-size="{size}" fill="#14263a">'
                 + "".join(f'<text x="{x}" y="{(index - len(rows) / 2 + 0.75) * size * 1.42:.2f}" text-anchor="{anchor}">{html.escape(cell)}</text>' for index, row in enumerate(rows) for cell, (x, anchor) in zip(row, columns)) + "</g>")

    def draw(self):
        return f'<defs>{"".join(self.defs)}</defs>' + "".join(markup for _, _, markup in sorted(self.parts, key=lambda part: part[:2]))


def fillet(low, high, radius, bevel, steps=6):
    """The profile of a turned disc with rounded rims."""
    lower = [(low + bevel - bevel * math.cos(math.radians(90 * i / steps)), radius - bevel + bevel * math.sin(math.radians(90 * i / steps))) for i in range(steps + 1)]
    upper = [(high - bevel + bevel * math.sin(math.radians(90 * i / steps)), radius - bevel + bevel * math.cos(math.radians(90 * i / steps))) for i in range(steps + 1)]
    return lower + upper


def frame_lab():
    kit = Kit("frame-lab")
    kit.plate(rounded(0, 0, 124, 164, 16), 0, 33, M["bakelite"], 6)
    kit.plate([rounded(0, 27, 112, 92, 9), rounded(0, 27, 101, 81, 5)], 31, 37, M["bakelite"], 1.8)
    kit.plate(rounded(0, 27, 103, 83, 5), 32.6, 33.4, M["dial"], 0.2)
    kit.turned(fillet(33, 36, 25, 1), M["steel"], (0, -47, 0))
    kit.turned(fillet(36, 52, 21, 2.2), M["black"], (0, -47, 0), steps=240, flutes=30, depth=1.3)
    kit.turned(fillet(51.5, 53, 14.5, 0.6), M["steel"], (0, -47, 0))
    kit.plate(rounded(0, 0, 2, 11, 0.8), 52.6, 53.6, M["red"], 0.3, location=(-4.6, -40.4, 0), rotation=(0, 0, 35))
    for x in (-47, 47):
        kit.screw(x, -66, 32.4, 4, M["steel"], 20 + x)
    return kit


def fit_to_upload():
    kit = Kit("fit-to-upload")
    kit.plate(rounded(5, 26, 236, 15, 3), 8, 17, M["steel_brushed"], 1)
    for index in range(26):
        kit.plate(rounded(0, 0, 1.1, 6, 0.3), 16.7, 17.25, M["dark_steel"], 0.1, location=(-82 + index * 4.4, 30.4, 0), rotation=(0, 0, 0))
    kit.plate(rounded(-104, -4, 24, 76, 7), 1, 29, M["red"], 4.5)
    kit.plate(rounded(42, -4, 24, 76, 7), 1, 29, M["red"], 4.5)
    for x in (-90.6, 28.6):
        kit.plate(rounded(x, -27, 6, 24, 1.5), 5, 25, M["black"], 1.2)
    thread = [(x * 0.5, 4.6 + 0.8 * math.sin(x * 1.45)) for x in range(0, 72)]
    kit.turned(thread, M["steel"], (46, -24, 15), "x", 48)
    kit.turned([(0, 6), (1.5, 8.2), (5, 8.6), (6, 7.8)], M["steel"], (69, -24, 15), "x", 64)
    grip = [(0, 6.5), (1.5, 9.2), (6, 11.2), (16, 12.4), (30, 12.3), (42, 11), (47, 9.4), (50.5, 6.5), (52, 1.5)]
    kit.turned(grip, M["beech"], (76, -24, 15), "x", 96)
    kit.screw(-104, 26, 28.4, 4.6, M["steel"], 65)
    kit.screw(42, 26, 28.4, 4.6, M["steel"], 12)
    return kit


def tablebeam():
    kit = Kit("tablebeam")
    kit.turned([(0.5, 41.5), (0.8, 41.5)], M["paper"], (0, 42, 0))
    kit.plate([circle(0, 42, 50), circle(0, 42, 42)], 5, 19, M["brass"], 3)
    kit.lens(0, 42, 42.4, 14)
    kit.turned(fillet(0, 15, 8.6, 1.5), M["brass"], (0, -22, 11.5), "y", 72)
    kit.turned([(0, 2), (1.5, 7), (5, 9.8), (22, 11.4), (52, 10.6), (76, 8.7), (86, 8.4), (90, 7.8)], M["black_gloss"], (0, -111, 11.5), "y", 96)
    # Six rows of the sample table, printed on the card under the glass.
    with (HERE.parent / "samples" / "tablebeam" / "penguins.csv").open(newline="") as handle:
        table = [row for row in csv.DictReader(handle) if row["species"] == "Gentoo"][:6]
    rows = [(row["species"], row["bill_length_mm"], row["body_mass_g"]) for row in table]
    kit.print(rows, (0, 42), 6.6, 1.0)
    return kit


def shipproof():
    kit = Kit("shipproof")
    knob = [(23 * -math.cos(math.radians(a)), 23 * math.sin(math.radians(a))) for a in range(0, 181, 6)]
    kit.turned([(p, max(r, 0.01)) for p, r in knob], M["beech"], (0, 44, 17), "y", 96)
    kit.turned([(0, 14), (3, 11), (8, 8.8), (20, 7.8), (32, 8.6), (38, 10.5)], M["beech"], (0, -12, 17), "y", 96)
    kit.turned(fillet(0, 5, 11.5, 1.4), M["brass"], (0, 15, 17), "y", 96)
    kit.plate([(-20, -9), (20, -9), (37, -32), (-37, -32)], 2, 32, M["beech"], 3)
    kit.plate(rounded(0, -41, 82, 20, 4), 0, 34, M["black_gloss"], 2.6)
    kit.plate(rounded(0, -52, 76, 5, 0.8), 3, 31, M["red_rubber"], 0.6)
    return kit


def safe_tidy():
    kit = Kit("safe-tidy")
    kit.plate(rounded(-24, 0, 100, 96, 26), 0, 30, M["black"], 6)
    kit.plate(rounded(-24, 1.5, 91, 86, 22), 26, 37, M["yellow"], 5)
    kit.turned(fillet(36, 38.4, 27, 0.9), M["steel_brushed"], (-24, 1.5, 0))
    kit.turned(fillet(38, 38.8, 22.5, 0.3), M["black"], (-24, 1.5, 0))
    kit.plate(rounded(-24, 43, 28, 8, 3), 30, 40, M["black_gloss"], 2)
    kit.plate(rounded(56, -35, 92, 21, 1), 9, 10.2, M["yellow_paper"], 0.3)
    for mm in range(0, 70):
        long = 11 if mm % 10 == 0 else 7 if mm % 5 == 0 else 4
        kit.plate(rounded(98.5 - mm, -25.4 - long / 2, 0.42, long, 0.1), 10.1, 10.35, M["ink"], 0.05)
    kit.plate(rounded(100.5, -38, 5, 27, 1.4), 7, 14, M["steel"], 1)
    for y in (-31, -38):
        kit.screw(96, y, 10.0, 1.7, M["steel"], 15)
    return kit


def cad_rescue():
    kit = Kit("cad-rescue")
    for side in (1, -1):
        dx, dy = 186, 28 * side
        length = math.hypot(dx, dy)
        nx, ny = -dy / length, dx / length
        start = (-88, 5 * side)
        at = lambda t, w: (start[0] + dx * t + nx * w, start[1] + dy * t + ny * w)
        kit.plate([at(0, 5.5), at(0.62, 4.6), at(0.8, 2.8), at(0.8, -2.8), at(0.62, -4.6), at(0, -5.5)], 7, 15, M["steel"], 1.8)
        kit.plate([at(0.12, 1.6), at(0.55, 1.3), at(0.55, -1.3), at(0.12, -1.6)], 14.6, 15.15, M["dark_steel"], 0.2)
        kit.turned([(0, 2.6), (34, 0.25)], M["steel"], (*at(0.8, 0), 11), rotation=(0, 90, math.degrees(math.atan2(dy, dx))), steps=40)
        kit.turned(fillet(0, 7, 4.4, 1), M["brass"], (*at(0.77, 0), 11), rotation=(0, 90, math.degrees(math.atan2(dy, dx))), steps=48)
    kit.turned(fillet(4, 19, 14.5, 2), M["steel"], (-88, 0, 0), steps=180, flutes=60, depth=0.6)
    kit.turned(fillet(18, 21, 10, 1), M["brass"], (-88, 0, 0))
    kit.screw(-88, 0, 20.4, 4.8, M["steel"], 48)
    kit.turned(fillet(0, 24, 5.4, 1.4), M["steel"], (-117, 0, 11), "x", 120, flutes=24, depth=0.5)
    thread = [(y * 0.5, 2.2 + 0.35 * math.sin(y * 1.8)) for y in range(0, 104)]
    kit.turned(thread, M["brass"], (-8, -26, 11), "y", 40)
    kit.turned(fillet(-3.4, 3.4, 9.2, 1), M["brass"], (-8, 0, 11), "y", 160, flutes=32, depth=0.8)
    for side in (1, -1):
        kit.turned(fillet(12, 17.5, 4, 1), M["brass"], (-8, 17.1 * side, 0), steps=48)
    return kit


def ci_spend_check():
    kit = Kit("ci-spend-check")
    kit.turned(fillet(0, 24, 55, 8), M["steel"], (0, -8, 0), steps=180)
    kit.plate([circle(0, -8, 51), circle(0, -8, 45.5)], 22, 28, M["steel"], 2.4)
    kit.turned(fillet(23, 25, 46, 0.4), M["dial"], (0, -8, 0), steps=128)
    kit.turned(fillet(0, 8, 6, 1), M["steel"], (0, 45, 13), "y", 72)
    kit.turned(fillet(0, 15, 9.6, 2), M["steel"], (0, 53, 13), "y", 160, flutes=32, depth=0.9)
    kit.turned(fillet(0, 8, 3.4, 0.6), M["steel"], (32, 34, 13), rotation=(0, 90, 48), steps=48)
    kit.turned(fillet(0, 7, 6, 1.4), M["black_gloss"], (37, 40, 13), rotation=(0, 90, 48), steps=72)
    return kit


def asset_check():
    kit = Kit("asset-check")
    kit.plate(rounded(0, 0, 146, 36, 9), 0, 31, M["green"], 8)
    kit.plate(rounded(-2, 0, 122, 23, 3), 30.4, 31.8, M["dial"], 0.4)
    for x in (-73, 73):
        kit.turned(fillet(0, 5, 11, 1.4), M["steel"], (x - 2.5, 0, 15), "x", 96)
    kit.wire(circle(-85, 0, 11.5, 64), 2.2, M["steel"], 15, True)
    kit.turned(fillet(0, 20, 2.6, 0.4), M["steel"], (74, 0, 15), "x", 48)
    kit.wire([(94, 0)] + [(105 + 10.5 * math.cos(math.radians(a)), 10.5 * math.sin(math.radians(a))) for a in range(180, 455, 6)], 2.2, M["steel"], 15)
    return kit


BUILDERS = {"frame-lab": frame_lab, "fit-to-upload": fit_to_upload, "tablebeam": tablebeam, "shipproof": shipproof, "safe-tidy": safe_tidy, "cad-rescue": cad_rescue,
            "ci-spend-check": ci_spend_check, "asset-check": asset_check}
FILTERS = """<defs>
<filter id="fine" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="0.35"/></filter>
<filter id="soft1" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="1.1"/></filter>
<filter id="soft2" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="2.6"/></filter>
<filter id="foam" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="1.5" numOctaves="1" seed="4" result="noise"/><feColorMatrix in="noise" type="matrix" values="0 0 0 0 0.04  0 0 0 0 0.1  0 0 0 0 0.18  0.55 0 0 0 -0.2"/><feComposite operator="in" in2="SourceGraphic"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode/></feMerge></filter>
<linearGradient id="room" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.2"/><stop offset="0.5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#0b2236" stop-opacity="0.16"/></linearGradient>
<linearGradient id="lip" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#31506e"/><stop offset="0.3" stop-color="#1f3851"/><stop offset="1" stop-color="#0f1e2e"/></linearGradient>
</defs>"""


def foam(layout):
    """The empty case: blue foam with every pocket cut through to the orange layer."""
    width, height = layout["size"]
    left, top, whole = -width / 2, -height / 2 - LIP, height + 2 * LIP
    pockets = []
    for tool, spot in layout["tools"].items():
        turn, (x, y) = math.radians(spot["turn"]), spot["at"]
        pockets.append(path([(px * math.cos(turn) - py * math.sin(turn) + x, px * math.sin(turn) + py * math.cos(turn) + y) for px, py in SHAPES["tools"][tool]["pocket"]]))
    cut = "".join(pockets)
    return (f'<rect x="{left}" y="{top}" width="{width}" height="{whole}" fill="#86aecb" filter="url(#foam)"/><rect x="{left}" y="{top}" width="{width}" height="{whole}" fill="url(#room)"/>'
            f'<clipPath id="cut"><path d="{cut}"/></clipPath><path d="{cut}" fill="#f2661c" filter="url(#foam)"/>'
            f'<g clip-path="url(#cut)" fill="none"><path d="{cut}" stroke="#4d7f9f" stroke-width="7"/><path d="{cut}" stroke="#5a1c00" stroke-width="15" opacity="0.55" transform="translate(5 7)" filter="url(#soft2)"/></g>'
            f'<path d="{cut}" fill="none" stroke="#2f5c7c" stroke-width="0.9"/><path d="{cut}" fill="none" stroke="#d3e6f2" stroke-width="0.8" opacity="0.8" transform="translate(0.7 0.9)"/>'
            f'<rect x="{left}" y="{top}" width="{width}" height="{LIP - 1}" fill="url(#lip)"/><rect x="{left}" y="{top + LIP - 1}" width="{width}" height="4" fill="#06101a" opacity="0.5" filter="url(#soft1)"/>'
            f'<rect x="{left}" y="{-top - LIP + 1}" width="{width}" height="{LIP - 1}" fill="url(#lip)"/>')


def instrument(name, spot):
    Kit.turn = spot["turn"]
    drawn = BUILDERS[name]()
    return f'<g transform="translate({spot["at"][0]} {-spot["at"][1]}) rotate({-spot["turn"]})">{drawn.draw()}</g>'


def save(target, box, body, work, quality):
    left, top, right, bottom = box
    svg, png = work / "drawing.svg", work / "drawing.png"
    svg.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{left} {top} {right - left} {bottom - top}" width="{(right - left) * PIXELS}" height="{(bottom - top) * PIXELS}">{FILTERS}{body}</svg>')
    subprocess.run(["rsvg-convert", str(svg), "-o", str(png)], check=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["magick", str(png), "-quality", quality, "-define", "webp:method=4", str(target)], check=True)


def main():
    out, layouts = ROOT / "site" / "art", {}
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        for name, layout in SHAPES["layouts"].items():
            width, height = layout["size"]
            whole = (-width / 2, -height / 2 - LIP, width / 2, height / 2 + LIP)
            empty = foam(layout)
            drawn = {tool: instrument(tool, spot) for tool, spot in layout["tools"].items()}
            save(out / f"{name}-empty.webp", whole, empty, work, "82")
            save(out / f"{name}-full.webp", whole, empty + "".join(drawn.values()), work, "84")
            for tool, spot in layout["tools"].items():
                left, low, right, high = spot["bounds"]
                save(out / f"{name}-{tool}.webp", (left, -high, right, -low), drawn[tool], work, "88")
                if name == "wide":
                    subprocess.run(["magick", str(out / f"wide-{tool}.webp"), "-resize", "400x250", "-quality", "86", str(out / f"tray-{tool}.webp")], check=True)
            across, down = (lambda x: round(x + width / 2, 2)), (lambda y: round(height / 2 + LIP - y, 2))
            layouts[name] = {"width": width, "height": height, "lip": LIP, "tools": {
                tool: {"box": [across(spot["bounds"][0]), down(spot["bounds"][3]), across(spot["bounds"][2]), down(spot["bounds"][1])], "at": [across(spot["at"][0]), down(spot["at"][1])],
                       "turn": spot["turn"], "label": [across(LABELS[name][tool][0]), down(LABELS[name][tool][1])]} for tool, spot in layout["tools"].items()}}
    (ROOT / "site" / "app" / "layout.js").write_text("// Written by art/draw_case.py. Millimetres from the top left.\nexport const LAYOUTS = " + json.dumps(layouts, separators=(",", ":")) + ";\n")
    print(sum(item.stat().st_size for item in out.glob("*.webp")), "bytes")


if __name__ == "__main__":
    main()
