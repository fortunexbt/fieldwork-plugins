#!/usr/bin/env python3
"""Plant bugs in the tools and see whether the checkers notice.

One small change is made to a copy of a tool: a comparison flipped, a plus turned into
a minus, a constant off by one. Only lines the demo command really runs are changed.
The broken tool then answers, and its checker reads that answer. A bug can end three
ways: the tool fails or gives the same answer (nothing to catch), or it gives a
different answer, which the checker should call broken.

    python scripts/plant_bugs.py                               every tool
    python scripts/plant_bugs.py --plugin ID [--part 1/3]      one tool, or a third of its bugs
    node scripts/score_checkers.mjs --publish                  put the counts in site/recorded/scores.json
"""
import argparse
import ast
import copy
import functools
import http.server
import json
import random
import shutil
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PARTS = ROOT / ".artifacts" / "bugs"
BUGS = 120
SEED = "round 1"
COMMANDS = {
    "frame-lab": ["measure", "--frames", "run-a.csv", "--trace", "60"],
    "fit-to-upload": ["plan", "--input", "clip.mp4", "--output", "upload.mp4", "--max-bytes", "400000", "--height", "268"],
    "tablebeam": ["query", "penguins.csv", "--spec", "penguins-query.json"],
    "shipproof": ["verify", "--url", "http://127.0.0.1:{port}/pyodide-314.0.6.mjs", "--asset", "pyodide.mjs", "--previous", "pyodide-314.0.6.mjs", "--marker", "314.0.7"],
    "safe-tidy": ["inventory", "--root", "inbox"],
    "cad-rescue": ["recover", "--input", "case-foam-damaged.dxf", "--output", "repaired.dxf"],
    "ci-spend-check": ["analyze", "barter-runs.json"],
    "asset-check": ["inspect", "--input", "Fox.gltf", "--max-triangles", "1000", "--max-bytes", "150000"],
}
FLIP = {ast.Lt: ast.LtE, ast.LtE: ast.Lt, ast.Gt: ast.GtE, ast.GtE: ast.Gt, ast.Eq: ast.NotEq, ast.NotEq: ast.Eq, ast.In: ast.NotIn, ast.NotIn: ast.In,
        ast.Add: ast.Sub, ast.Sub: ast.Add, ast.Mult: ast.Div, ast.Div: ast.Mult, ast.FloorDiv: ast.Mult, ast.And: ast.Or, ast.Or: ast.And}
SWAP = {"min": "max", "max": "min", "floor": "ceil", "ceil": "floor", "any": "all", "all": "any"}
TRACE = """
import atexit, json, runpy, sys
target, out = sys.argv[1], sys.argv[2]
sys.argv = [target, *sys.argv[3:]]
seen = set()
def local(frame, event, arg):
    if event == "line": seen.add(frame.f_lineno)
    return local
def tracer(frame, event, arg):
    return local if frame.f_code.co_filename == target else None
sys.settrace(tracer)
try: runpy.run_path(target, run_name="__main__")
except SystemExit: pass
finally:
    sys.settrace(None)
    json.dump(sorted(seen), open(out, "w"))
"""


def script_for(plugin_id: str) -> Path:
    return ROOT / "plugins" / plugin_id / "skills" / plugin_id / "scripts" / (plugin_id.replace("-", "_") + ".py")


def sites(tree: ast.Module, lines: set[int], skip: range) -> list[tuple[int, str]]:
    """Every place a bug can go, by its position in a walk of the tree."""
    found = []
    for index, node in enumerate(ast.walk(tree)):
        line = getattr(node, "lineno", None)
        if line is None or line not in lines or line in skip:
            continue
        if isinstance(node, ast.Compare) and type(node.ops[0]) in FLIP:
            found.append((index, "comparison"))
        elif isinstance(node, ast.BinOp) and type(node.op) in FLIP and not any(isinstance(side, (ast.JoinedStr, ast.List)) or isinstance(getattr(side, "value", None), str) for side in (node.left, node.right)):
            found.append((index, "arithmetic"))
        elif isinstance(node, ast.BoolOp):
            found.append((index, "logic"))
        elif isinstance(node, ast.Constant) and type(node.value) in (int, float):
            found.append((index, "constant"))
        elif isinstance(node, ast.Call) and getattr(node.func, "id", getattr(node.func, "attr", None)) in SWAP:
            found.append((index, "function"))
    return found


def plant(tree: ast.Module, index: int, kind: str) -> tuple[str, str]:
    broken = copy.deepcopy(tree)
    node = next(item for position, item in enumerate(ast.walk(broken)) if position == index)
    before = ast.unparse(node)
    if kind == "comparison":
        node.ops[0] = FLIP[type(node.ops[0])]()
    elif kind in {"arithmetic", "logic"}:
        node.op = FLIP[type(node.op)]()
    elif kind == "constant":
        node.value += 1
    elif isinstance(node.func, ast.Name):
        node.func.id = SWAP[node.func.id]
    else:
        node.func.attr = SWAP[node.func.attr]
    return ast.unparse(broken), f"line {node.lineno}: {before[:70]} became {ast.unparse(node)[:70]}"


def folder(plugin: dict, parent: Path) -> Path:
    work = Path(tempfile.mkdtemp(dir=parent))
    for item in plugin["demo"]["inputs"]:
        target = work / item["path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / item["source"], target)
    return work


def answer(tool: Path, command: list[str], work: Path) -> dict | None:
    try:
        done = subprocess.run([sys.executable, str(tool), *command, "--json", "--explain"], capture_output=True, text=True, timeout=240, cwd=work, check=False)
        return json.loads(done.stdout)
    except (subprocess.TimeoutExpired, json.JSONDecodeError):
        return None


def flat(value: object, path: str = "") -> dict[str, object]:
    if isinstance(value, dict):
        return {key: item for name, child in value.items() for key, item in flat(child, f"{path}.{name}").items()}
    if isinstance(value, list):
        return {f"{path}.length": len(value), **{key: item for index, child in enumerate(value) for key, item in flat(child, f"{path}[{index}]").items()}}
    return {path: value}


def judge(plugin: dict, tree: ast.Module, site: tuple[int, str], truth: dict, volatile: set[str], command: list[str], parent: Path) -> tuple[str, str]:
    source, where = plant(tree, *site)
    work = folder(plugin, parent)
    try:
        tool = work.parent / f"{work.name}.py"
        tool.write_text(source)
        result = answer(tool, command, work)
        if result is None or result.get("status") not in {"ok", "needs_attention"}:
            return "stopped", where
        now, then = flat(result["data"]), flat(truth["data"])
        # The folder's own name and the clock are not part of the answer.
        changed = [key for key in now.keys() | then.keys() if key not in volatile and now.get(key) != then.get(key)]
        if not changed:
            return "same", where
        saved = work / "answer.json"
        saved.write_text(json.dumps(result))
        done = subprocess.run(["node", str(script_for(plugin["id"]).with_name("check.mjs")), str(saved), "--json"], capture_output=True, text=True, timeout=600, cwd=work, check=False)
        report = json.loads(done.stdout)
        if report["verdict"] == "broken":
            return "caught", where
        return "missed", f"{where} (changed {', '.join(sorted(changed)[:3])})"
    finally:
        shutil.rmtree(work, ignore_errors=True)


def score(plugin: dict, parent: Path, port: int, workers: int, part: int, parts: int) -> dict:
    tool = script_for(plugin["id"])
    text = tool.read_text()
    command = [part.format(port=port) for part in COMMANDS[plugin["id"]]]
    truths = [answer(tool, command, folder(plugin, parent)) for _ in range(2)]
    first, second = (flat(item["data"]) for item in truths)
    volatile = {key for key in first.keys() | second.keys() if first.get(key) != second.get(key)}
    work = folder(plugin, parent)
    tracer, seen = parent / "trace.py", parent / f"{plugin['id']}.lines"
    tracer.write_text(TRACE)
    subprocess.run([sys.executable, str(tracer), str(tool), str(seen), *command, "--json", "--explain"], capture_output=True, timeout=600, cwd=work, check=False)
    rows = text.split("\n")
    marks = [number for number, row in enumerate(rows, 1) if "contract" in row.lower() and row.startswith("# ") and ("begin" in row.lower() or "end" in row.lower() or "---" in row)]
    skip = range(marks[0], marks[-1] + 1) if len(marks) >= 2 else range(0)
    tree = ast.parse(text)
    places = sites(tree, set(json.loads(seen.read_text())), skip)
    chosen = random.Random(f"{SEED} {plugin['id']}").sample(places, min(BUGS, len(places)))[part - 1::parts]
    with ThreadPoolExecutor(workers) as pool:
        ends = list(pool.map(lambda site: judge(plugin, tree, site, truths[0], volatile, command, parent), chosen))
    count = {name: sum(end == name for end, _ in ends) for name in ("stopped", "same", "caught", "missed")}
    return {"command": COMMANDS[plugin["id"]][0], "planted": len(ends), **count, "misses": sorted(where for end, where in ends if end == "missed")}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--plugin", action="append")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--part", default="1/1", metavar="I/N")
    args = parser.parse_args()
    part, parts = map(int, args.part.split("/"))
    plugins = [item for item in json.loads((ROOT / "catalog.json").read_text())["plugins"] if not args.plugin or item["id"] in args.plugin]

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *_: object) -> None:
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT / "samples" / "shipproof")))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(prefix="fieldwork-bugs-") as temporary:
        for plugin in plugins:
            found = score(plugin, Path(temporary).resolve(), server.server_port, args.workers, part, parts)
            PARTS.mkdir(parents=True, exist_ok=True)
            (PARTS / f"{plugin['id']}-{part}of{parts}.json").write_text(json.dumps({"seed": SEED, **found}))
            print(f"{plugin['id']}: {found['planted']} bugs planted, {found['caught'] + found['missed']} changed the answer, {found['caught']} caught, {found['missed']} missed", flush=True)
            if args.plugin:
                print("\n".join(found["misses"]))
    server.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
