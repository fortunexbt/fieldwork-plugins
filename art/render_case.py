"""Model the eight instruments and their case, and render the pictures the page uses.

Everything is built from numbers in this file and the outlines in art/pockets.json:
there are no imported models, photographs or textures. Run it with Blender 5:

    blender --background --factory-startup --python art/render_case.py -- OUT [--font mono.ttf] [--draft] [--only NAME]

It writes, for each layout, the full case, the empty case, and one cut-out per tool.
art/pack.py turns those PNGs into the WebP files in site/art.
"""
import csv
import json
import math
import sys
from pathlib import Path

import bpy

HERE = Path(__file__).resolve().parent
ARGS = sys.argv[sys.argv.index("--") + 1:]
OUT = Path(ARGS[0])
DRAFT = "--draft" in ARGS
ONLY = ARGS[ARGS.index("--only") + 1] if "--only" in ARGS else None
FONT = ARGS[ARGS.index("--font") + 1] if "--font" in ARGS else None
SHAPES = json.loads((HERE / "pockets.json").read_text())
MM = 0.1  # One Blender unit is a centimetre.
LIP = 10  # The rim of the case shows this much above and below the foam.
DEPTH = 24
PIXELS = 1.0 if DRAFT else 3.2


def linear(code):
    channels = [int(code[index:index + 2], 16) / 255 for index in (1, 3, 5)]
    return [value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4 for value in channels] + [1.0]


def material(name, color, rough=0.45, metal=0.0, coat=0.0, bump=None, glass=False, spec=0.5):
    made = bpy.data.materials.new(name)
    made.use_nodes = True
    nodes, links = made.node_tree.nodes, made.node_tree.links
    shader = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = linear(color)
    shader.inputs["Roughness"].default_value = rough
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Coat Weight"].default_value = coat
    shader.inputs["Coat Roughness"].default_value = 0.08
    shader.inputs["Specular IOR Level"].default_value = spec
    if glass:
        shader.inputs["Transmission Weight"].default_value = 1.0
        shader.inputs["IOR"].default_value = 1.45
    if bump:
        scale, strength, distance, stretch = bump
        place, mapping, noise, lift = (nodes.new(kind) for kind in ("ShaderNodeTexCoord", "ShaderNodeMapping", "ShaderNodeTexNoise", "ShaderNodeBump"))
        noise.inputs["Scale"].default_value = scale
        noise.inputs["Detail"].default_value = 3
        mapping.inputs["Scale"].default_value = stretch
        lift.inputs["Strength"].default_value = strength
        lift.inputs["Distance"].default_value = distance
        links.new(place.outputs["Object"], mapping.inputs["Vector"])
        links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
        links.new(noise.outputs["Fac"], lift.inputs["Height"])
        links.new(lift.outputs["Normal"], shader.inputs["Normal"])
    return made


def wood(name, light, dark):
    made = material(name, light, 0.42, coat=0.35)
    nodes, links = made.node_tree.nodes, made.node_tree.links
    shader = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
    place, mapping, noise, ramp = (nodes.new(kind) for kind in ("ShaderNodeTexCoord", "ShaderNodeMapping", "ShaderNodeTexNoise", "ShaderNodeValToRGB"))
    mapping.inputs["Scale"].default_value = (5, 0.55, 5)
    noise.inputs["Scale"].default_value = 1.6
    noise.inputs["Detail"].default_value = 5
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[1].position = 0.38, 0.66
    ramp.color_ramp.elements[0].color, ramp.color_ramp.elements[1].color = linear(dark), linear(light)
    links.new(place.outputs["Object"], mapping.inputs["Vector"])
    links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
    links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    links.new(ramp.outputs["Color"], shader.inputs["Base Color"])
    return made


# Outlines, in millimetres.
def arc(cx, cy, r, start, end, steps=24):
    return [(cx + r * math.cos(math.radians(start + (end - start) * i / steps)), cy + r * math.sin(math.radians(start + (end - start) * i / steps))) for i in range(steps + 1)]


def circle(cx, cy, r, steps=96):
    return arc(cx, cy, r, 0, 360, steps)[:-1]


def rounded(cx, cy, w, h, r):
    x, y = w / 2 - r, h / 2 - r
    return arc(cx + x, cy + y, r, 0, 90) + arc(cx - x, cy + y, r, 90, 180) + arc(cx - x, cy - y, r, 180, 270) + arc(cx + x, cy - y, r, 270, 360)


class Kit:
    """Collects the parts of one instrument under one parent."""

    def __init__(self, name):
        self.root = bpy.data.objects.new(name, None)
        bpy.context.collection.objects.link(self.root)
        self.parts = []

    def add(self, data, mat, location=(0, 0, 0), rotation=(0, 0, 0)):
        part = bpy.data.objects.new(self.root.name, data)
        bpy.context.collection.objects.link(part)
        part.parent = self.root
        part.location = [value * MM for value in location]
        part.rotation_euler = [math.radians(value) for value in rotation]
        if data.materials:
            data.materials[0] = mat
        else:
            data.materials.append(mat)
        self.parts.append(part)
        return part

    def plate(self, rings, low, high, mat, bevel=1.0, **place):
        """A flat part cut from one outline, with holes, and rounded edges."""
        curve = bpy.data.curves.new(self.root.name, "CURVE")
        curve.dimensions, curve.fill_mode = "2D", "BOTH"
        bevel = min(bevel, (high - low) / 2 - 0.01)
        curve.extrude = ((high - low) / 2 - bevel) * MM
        curve.bevel_depth, curve.bevel_resolution, curve.offset = bevel * MM, 5, -bevel * MM
        for ring in rings if isinstance(rings[0][0], (tuple, list)) else [rings]:
            spline = curve.splines.new("POLY")
            spline.points.add(len(ring) - 1)
            for point, (x, y) in zip(spline.points, ring):
                point.co = (x * MM, y * MM, 0, 1)
            spline.use_cyclic_u = True
        x, y, z = place.pop("location", (0, 0, 0))
        return self.add(curve, mat, (x, y, z + (low + high) / 2), **place)

    def turned(self, profile, mat, location=(0, 0, 0), along="z", steps=96, flutes=0, depth=0.0, rotation=(0, 0, 0)):
        """A turned part: (distance along the axis, radius) pairs spun round it."""
        points, faces = [], []
        for position, radius in profile:
            for step in range(steps):
                angle = 2 * math.pi * step / steps
                r = max(0.0, radius - (depth * (0.5 + 0.5 * math.cos(flutes * angle)) if flutes else 0))
                points.append((r * math.cos(angle) * MM, r * math.sin(angle) * MM, position * MM))
        for row in range(len(profile) - 1):
            for step in range(steps):
                a, b = row * steps + step, row * steps + (step + 1) % steps
                faces.append((a, b, b + steps, a + steps))
        faces.append(tuple(reversed(range(steps))))
        faces.append(tuple(range((len(profile) - 1) * steps, len(profile) * steps)))
        mesh = bpy.data.meshes.new(self.root.name)
        mesh.from_pydata(points, [], faces)
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(38))
        turn = {"z": (0, 0, 0), "x": (0, 90, 0), "y": (-90, 0, 0)}[along]
        return self.add(mesh, mat, location, rotation if any(rotation) else turn)

    def wire(self, points, radius, mat, z, closed=False):
        curve = bpy.data.curves.new(self.root.name, "CURVE")
        curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = "3D", radius * MM, 8, True
        spline = curve.splines.new("POLY")
        spline.points.add(len(points) - 1)
        for point, (x, y) in zip(spline.points, points):
            point.co = (x * MM, y * MM, 0, 1)
        spline.use_cyclic_u = closed
        return self.add(curve, mat, (0, 0, z))

    def screw(self, x, y, z, r, mat, turn=30):
        self.turned([(0, r), (1.0, r), (1.6, r * 0.8)], mat, (x, y, z), steps=48)
        self.plate(rounded(0, 0, r * 1.5, r * 0.26, 0.05), z + 1.45, z + 1.72, M["black"], 0.02, location=(x, y, 0), rotation=(0, 0, turn))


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


def tablebeam(turn):
    kit = Kit("tablebeam")
    kit.turned([(0.5, 41.5), (0.8, 41.5)], M["paper"], (0, 42, 0))
    kit.plate([circle(0, 42, 50), circle(0, 42, 42)], 5, 19, M["brass"], 3)
    curve = 118.0
    cap = [(14 - (curve - math.sqrt(curve ** 2 - r ** 2)), r) for r in [42.4 * i / 24 for i in range(24, -1, -1)]]
    kit.turned([(7, 42.4), *cap], M["glass"], (0, 42, 0), steps=128)
    kit.turned(fillet(0, 15, 8.6, 1.5), M["brass"], (0, -22, 11.5), "y", 72)
    kit.turned([(0, 2), (1.5, 7), (5, 9.8), (22, 11.4), (52, 10.6), (76, 8.7), (86, 8.4), (90, 7.8)], M["black_gloss"], (0, -111, 11.5), "y", 96)
    # Six rows of the sample table, printed on the card under the glass.
    with (HERE.parent / "samples" / "tablebeam" / "penguins.csv").open(newline="") as handle:
        table = [row for row in csv.DictReader(handle) if row["species"] == "Gentoo"][:6]
    rows = "\n".join(f"{row['species']}    {row['bill_length_mm']}  {row['body_mass_g']}" for row in table)
    text = bpy.data.curves.new("rows", "FONT")
    text.body, text.size, text.space_line = rows, 7.4 * MM, 1.12
    text.align_x, text.align_y = "CENTER", "CENTER"
    if FONT:
        text.font = bpy.data.fonts.load(FONT)
    kit.add(text, M["ink"], (0, 42, 1.0), (0, 0, -turn))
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
        start, end = (-88, 5 * side), (98, 33 * side)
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


def scene_setup():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    cycles = scene.cycles
    cycles.samples = 24 if DRAFT else 160
    cycles.use_denoising = True
    cycles.max_bounces, cycles.transmission_bounces = 10, 10
    cycles.caustics_refractive = True
    cycles.seed = 7
    try:
        preferences = bpy.context.preferences.addons["cycles"].preferences
        preferences.compute_device_type = "METAL"
        preferences.get_devices()
        for device in preferences.devices:
            device.use = device.type == "METAL"
        cycles.device = "GPU"
    except (KeyError, TypeError):
        pass
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Punchy"
    scene.view_settings.exposure = 0.25
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    world = bpy.data.worlds.new("room")
    scene.world = world
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    # A room with a bright ceiling panel and darker walls, so metal has something to show.
    place, split, ramp = nodes.new("ShaderNodeTexCoord"), nodes.new("ShaderNodeSeparateXYZ"), nodes.new("ShaderNodeValToRGB")
    background = next(node for node in nodes if node.type == "BACKGROUND")
    stops = ramp.color_ramp.elements
    stops[0].position, stops[0].color = 0.0, (0.02, 0.025, 0.035, 1)
    stops[1].position, stops[1].color = 1.0, (0.62, 0.66, 0.72, 1)
    middle = stops.new(0.55)
    middle.color = (0.16, 0.18, 0.21, 1)
    links.new(place.outputs["Generated"], split.inputs["Vector"])
    links.new(split.outputs["Z"], ramp.inputs["Fac"])
    links.new(ramp.outputs["Color"], background.inputs["Color"])
    background.inputs["Strength"].default_value = 0.75
    return scene


def lamp(name, at, size, power, color, spread=150):
    light = bpy.data.lights.new(name, "AREA")
    light.shape, light.size, light.size_y, light.energy, light.color = "RECTANGLE", size[0], size[1], power, color
    light.spread = math.radians(spread)
    item = bpy.data.objects.new(name, light)
    bpy.context.collection.objects.link(item)
    item.location = at
    from mathutils import Vector
    item.rotation_euler = (-Vector(at)).to_track_quat("-Z", "Y").to_euler()


def main():
    global M
    scene = scene_setup()
    foam = (9.0, 0.55, 0.05, (1, 1, 1))
    M = {
        "foam": material("foam", "#86aecb", 0.95, bump=foam, spec=0.15), "under": material("under", "#f2661c", 0.95, bump=foam, spec=0.15),
        "shell": material("shell", "#1b2f45", 0.55, bump=(6, 0.25, 0.03, (1, 1, 1))), "gasket": material("gasket", "#0c1218", 0.7),
        "bakelite": material("bakelite", "#20262d", 0.32, coat=0.4), "black": material("black", "#16181b", 0.55), "black_gloss": material("black gloss", "#121315", 0.18, coat=0.7),
        "dial": material("dial", "#f3f1e8", 0.5), "paper": material("paper", "#f7f6f0", 0.8), "yellow_paper": material("blade", "#f6e27a", 0.35, coat=0.3), "ink": material("ink", "#14263a", 0.7),
        "steel": material("steel", "#c9ced3", 0.2, 1.0), "steel_brushed": material("brushed", "#bfc4c9", 0.34, 1.0, bump=(3, 0.12, 0.02, (0.4, 30, 1))), "dark_steel": material("dark steel", "#3b4148", 0.4, 0.8),
        "brass": material("brass", "#d9a441", 0.24, 1.0), "red": material("red", "#d4231f", 0.28, coat=0.6), "red_rubber": material("rubber", "#a62a24", 0.75),
        "yellow": material("yellow", "#f7b500", 0.3, coat=0.5), "green": material("green", "#1f7a4d", 0.3, coat=0.6), "beech": wood("beech", "#dda86a", "#b9793c"),
        "glass": material("glass", "#ffffff", 0.0, glass=True),
    }
    lamp("window", (-34, 30, 62), (46, 30), 21000, (1.0, 0.97, 0.92))
    lamp("fill", (48, -20, 60), (30, 50), 5200, (0.82, 0.9, 1.0))
    lamp("strip", (6, 60, 34), (90, 6), 5200, (1.0, 1.0, 1.0))
    camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    bpy.context.collection.objects.link(camera)
    scene.camera = camera
    camera.data.type = "ORTHO"
    camera.location = (0, 0, 100)
    camera.data.clip_end = 300
    builders = {"frame-lab": frame_lab, "fit-to-upload": fit_to_upload, "shipproof": shipproof, "safe-tidy": safe_tidy, "cad-rescue": cad_rescue,
                "ci-spend-check": ci_spend_check, "asset-check": asset_check}
    for name, layout in SHAPES["layouts"].items():
        if ONLY and name not in ONLY.split(","):
            continue
        width, height = layout["size"]
        foam_kit = Kit("case")
        holes = []
        for tool, spot in layout["tools"].items():
            turn, (x, y) = math.radians(spot["turn"]), spot["at"]
            holes.append([(px * math.cos(turn) - py * math.sin(turn) + x, px * math.sin(turn) + py * math.cos(turn) + y) for px, py in SHAPES["tools"][tool]["pocket"]])
        outer = [(-width, -height / 2), (width, -height / 2), (width, height / 2), (-width, height / 2)]
        foam_kit.plate([outer, *holes], 0, DEPTH, M["foam"], 1.6)
        foam_kit.plate([(-width, -height), (width, -height), (width, height), (-width, height)], -12, 0, M["under"], 0.1)
        for side in (1, -1):
            edge = side * (height / 2 + LIP / 2 + 1)
            foam_kit.plate(rounded(0, side * (height / 2 + 1.4), width * 2, 3.6, 1.6), DEPTH - 6, DEPTH + 1.5, M["gasket"], 1.4)
            foam_kit.plate(rounded(0, edge + side * 11, width * 2, 28, 3), 0, DEPTH + 9, M["shell"], 3)
        kits = {}
        for tool, spot in layout["tools"].items():
            kit = tablebeam(spot["turn"]) if tool == "tablebeam" else builders[tool]()
            kit.root.location = (spot["at"][0] * MM, spot["at"][1] * MM, 0.02)
            kit.root.rotation_euler = (0, 0, math.radians(spot["turn"]))
            kits[tool] = kit
        scene.render.resolution_x, scene.render.resolution_y = round(width * PIXELS), round((height + 2 * LIP) * PIXELS)
        scene.render.resolution_percentage = 100
        camera.data.ortho_scale = max(width, height + 2 * LIP) * MM

        def shoot(file, tools, case=True, box=None):
            for part in foam_kit.parts:
                part.hide_render = not case
            for tool, kit in kits.items():
                for part in kit.parts:
                    part.hide_render = tool not in tools
            scene.render.film_transparent = not case
            scene.render.use_border = scene.render.use_crop_to_border = box is not None
            if box:
                scene.render.border_min_x, scene.render.border_min_y, scene.render.border_max_x, scene.render.border_max_y = box
            scene.render.filepath = str(OUT / file)
            bpy.ops.render.render(write_still=True)

        shoot(f"{name}-full.png", set(kits))
        if DRAFT:
            for kit in [foam_kit, *kits.values()]:
                for part in kit.parts:
                    bpy.data.objects.remove(part)
            continue
        shoot(f"{name}-empty.png", set())
        for tool in kits:
            low_x, low_y, high_x, high_y = layout["tools"][tool]["bounds"]
            tall = height + 2 * LIP
            shoot(f"{name}-{tool}.png", {tool}, False, ((low_x + width / 2) / width, (low_y + tall / 2) / tall, (high_x + width / 2) / width, (high_y + tall / 2) / tall))
        for kit in [foam_kit, *kits.values()]:
            for part in kit.parts:
                bpy.data.objects.remove(part)


main()
