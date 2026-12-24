#!/usr/bin/env python3
"""Run every catalog demo with the real tools and save what they answered.

The page shows these answers at once and replaces them when its own run finishes.
Each run is saved with the folder as the tool left it, so the checker can be pointed
at the same files later. Files are stored once, under the first characters of their
SHA-256.

    python scripts/record_demos.py                 record everything
    python scripts/record_demos.py --plugin ID     record one plugin
    python scripts/record_demos.py --check         fail if a recording is out of date
"""
import argparse
import hashlib
import json
import platform
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "site" / "recorded"


def script_for(plugin_id: str) -> Path:
    return ROOT / "plugins" / plugin_id / "skills" / plugin_id / "scripts" / (plugin_id.replace("-", "_") + ".py")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def keep(path: Path, known: dict[str, str]) -> str:
    data = path.read_bytes()
    found = digest(data)
    if found not in known:
        target = OUT / "files" / f"{found[:16]}{path.suffix}"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        known[found] = f"recorded/files/{target.name}"
    return known[found]


def webp(path: Path, known: dict[str, str]) -> str:
    """Frames are shown in the page, so they are saved as high-quality WebP."""
    target = path.with_suffix(".webp")
    subprocess.run(["magick", str(path), "-quality", "90", str(target)], check=True, timeout=120)
    return keep(target, known)


def fetch(url: str) -> tuple[int, bytes]:
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def record(plugin: dict, work: Path) -> dict:
    demo = plugin["demo"]
    known = {}
    for item in demo["inputs"]:
        target = work / item["path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / item["source"], target)
        known.setdefault(digest(target.read_bytes()), item["source"])
    runs = []
    for step in demo["steps"]:
        frames = work / "frames"
        shutil.rmtree(frames, ignore_errors=True)
        if "--frames-dir" in step["argv"]:
            frames.mkdir()
        started = time.perf_counter()
        done = subprocess.run([sys.executable, str(script_for(plugin["id"])), *step["argv"], "--json", "--explain"],
                              capture_output=True, text=True, timeout=1200, cwd=work, check=False)
        elapsed = time.perf_counter() - started
        wanted = step["exit"] if isinstance(step["exit"], list) else [step["exit"]]
        if done.returncode not in wanted:
            sys.exit(f"{plugin['id']} {step['name']}: exit {done.returncode}, expected {wanted}\n{done.stderr[-600:]}\n{done.stdout[-600:]}")
        pictures = {path.stem: webp(path, known) for path in sorted(frames.glob("*.png"))} if frames.is_dir() else {}
        run = {"name": step["name"], "argv": step["argv"], "seconds": round(elapsed, 2), "result": json.loads(done.stdout),
               "files": {str(path.relative_to(work)): keep(path, known) for path in sorted(work.rglob("*")) if path.is_file() and frames not in path.parents}}
        if pictures:
            run["pictures"] = pictures
        urls = [step["argv"][index + 1] for index, value in enumerate(step["argv"]) if value == "--url"]
        if urls:
            run["urls"] = {}
            for url in urls:
                status, body = fetch(url)
                copy = work.parent / f"{work.name}-body{Path(url).suffix}"
                copy.write_bytes(body)
                run["urls"][url] = {"status": status, "file": keep(copy, known)}
                copy.unlink()
        runs.append(run)
        print(f"{plugin['id']} {step['name']}: exit {done.returncode}, {elapsed:.1f} s, {run['result']['summary']}")
    return {"id": plugin["id"], "recorded": date.today().isoformat(), "with": f"Python {platform.python_version()} on {platform.system()}", "runs": runs}


def stale(plugin: dict) -> list[str]:
    path = OUT / f"{plugin['id']}.json"
    if not path.is_file():
        return [f"{plugin['id']}: nothing is recorded"]
    saved, problems = json.loads(path.read_text()), []
    tool = digest(script_for(plugin["id"]).read_bytes())
    if [(run["name"], run["argv"]) for run in saved["runs"]] != [(step["name"], step["argv"]) for step in plugin["demo"]["steps"]]:
        problems.append(f"{plugin['id']}: the catalog runs different commands")
    for run in saved["runs"]:
        if run["result"]["provenance"]["tool_sha256"] != tool:
            problems.append(f"{plugin['id']} {run['name']}: recorded with another version of the tool")
        for name, source in run["files"].items():
            stored = ROOT / source if source.startswith("samples/") else ROOT / "site" / source
            if not stored.is_file():
                problems.append(f"{plugin['id']} {run['name']}: {name} is missing")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--plugin", action="append")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    plugins = [item for item in json.loads((ROOT / "catalog.json").read_text())["plugins"] if not args.plugin or item["id"] in args.plugin]
    if args.check:
        problems = [problem for plugin in plugins for problem in stale(plugin)]
        print("\n".join(problems) or "Every recording matches its tool.")
        return 1 if problems else 0
    OUT.mkdir(parents=True, exist_ok=True)
    for plugin in plugins:
        with tempfile.TemporaryDirectory(prefix="fieldwork-", dir="/tmp") as temporary:
            saved = record(plugin, Path(temporary).resolve())
        (OUT / f"{plugin['id']}.json").write_text(json.dumps(saved, ensure_ascii=False, separators=(",", ":")) + "\n")
    used = {value for path in OUT.glob("*.json") for run in json.loads(path.read_text()).get("runs", []) for value in
            [*run["files"].values(), *run.get("pictures", {}).values(), *(item["file"] for item in run.get("urls", {}).values())]}
    for path in (OUT / "files").glob("*"):
        if f"recorded/files/{path.name}" not in used:
            path.unlink()
    return 0


if __name__ == "__main__":
    sys.exit(main())
