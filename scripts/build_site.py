#!/usr/bin/env python3
"""Assemble the site, with the tools and checkers it runs in the browser."""
import argparse
import html
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIRST = ["frame-lab", "cad-rescue", "ci-spend-check", "tablebeam", "asset-check", "safe-tidy", "shipproof", "fit-to-upload"]


def copy(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)


def embed(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def opening(catalog: dict) -> list[dict]:
    """The sentences in the lid, taken from the recorded answers."""
    demos, found = {plugin["id"]: plugin["demo"] for plugin in catalog["plugins"]}, []
    for plugin_id in FIRST:
        hero = demos[plugin_id]["hero"]
        runs = json.loads((ROOT / "site" / "recorded" / f"{plugin_id}.json").read_text())["runs"]
        result = next(run["result"] for run in runs if run["name"] == hero["run"])
        sentence = [result["summary"], *(reason["claim"] for reason in result["explain"])][hero["sentence"]]
        if hero["number"] not in sentence:
            raise SystemExit(f"{plugin_id}: {hero['number']} is not in {sentence!r}")
        found.append({"id": plugin_id, "run": hero["run"], "sentence": sentence, "number": hero["number"], "steps": hero["steps"]})
    return found


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / ".artifacts" / "site")
    args = parser.parse_args()
    output = args.output.resolve()
    if output == ROOT or output in ROOT.parents:
        parser.error("output must not be the repository or one of its parents")
    shutil.rmtree(output / "app", ignore_errors=True)
    output.mkdir(parents=True, exist_ok=True)
    catalog = json.loads((ROOT / "catalog.json").read_text())
    for source in (ROOT / "site").rglob("*"):
        if source.is_symlink():
            parser.error("site source contains a symlink")
        if source.is_file() and source.name != ".DS_Store":
            copy(source, output / source.relative_to(ROOT / "site"))
    copy(ROOT / "catalog.json", output / "catalog.json")

    hero, scores = opening(catalog), json.loads((ROOT / "site" / "recorded" / "scores.json").read_text())
    page = output / "index.html"
    text = page.read_text()
    for marker, value in {
        '<script type="application/json" id="catalog">{"plugins":[]}</script>': f'<script type="application/json" id="catalog">{embed(catalog)}</script>',
        '<script type="application/json" id="hero">[]</script>': f'<script type="application/json" id="hero">{embed(hero)}</script>',
        "<!--hero-->": html.escape(hero[0]["sentence"], quote=False),
        "<!--ruling-->": "The checker worked this out again from the file.",
        "<!--planted-->": f"{scores['total']['planted']:,}",
    }.items():
        if text.count(marker) != 1:
            parser.error(f"index.html should hold {marker[:40]} once")
        text = text.replace(marker, value)
    page.write_text(text)

    for plugin in catalog["plugins"]:
        folder = ROOT / "plugins" / plugin["id"]
        scripts = folder / "skills" / plugin["id"] / "scripts"
        copy(folder / "assets" / "icon.svg", output / "icons" / f"{plugin['id']}.svg")
        copy(scripts / plugin["entrypoint"], output / "cli" / f"{plugin['id']}.py")
        copy(scripts / "check.mjs", output / "check" / f"{plugin['id']}.mjs")
        for item in plugin["demo"]["inputs"]:
            copy(ROOT / item["source"], output / item["source"])
    (output / ".nojekyll").write_text("")
    print(json.dumps({"output": str(output), "plugins": len(catalog["plugins"]), "bytes": sum(path.stat().st_size for path in output.rglob("*") if path.is_file())}))


if __name__ == "__main__":
    main()
