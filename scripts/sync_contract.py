#!/usr/bin/env python3
"""Write the shared parts into each plugin, or check that the copies match.

Tools and checkers stay single files with no imports from each other. The contract is
written once in contract_block.py and pasted between two markers in each tool. Each
plugin's check.mjs is checks/<plugin>.mjs followed by checks/core.mjs. Never edit the
copies: CI runs this with --check.
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BEGIN = "# --- contract: written by scripts/sync_contract.py, edit scripts/contract_block.py ---\n"
END = "# --- end contract ---\n"
SKILL_START, SKILL_END = "<!-- answers: written by scripts/sync_contract.py -->", "<!-- end answers -->"
SKILL = """## Read the answer, then check it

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
python3 scripts/{entry} {example} --json --explain > answer.json
node scripts/check.mjs answer.json --says "{says}"
```

Exit 0 means every checked value holds, 3 means something is wrong, and 1 means it
could not check. After a 3, report what it found instead of the number. It also lists
the fields it cannot check; do not call those verified. It needs Node 20 or later. If
Node is missing, say the answer was not checked. It covers {covered}.
"""
EXAMPLES = {
    "frame-lab": ("measure --frames run.csv", "The slowest 1% averages 53.5 FPS.", "`measure`"),
    "fit-to-upload": ("plan --input clip.mov --output upload.mp4 --max-mb 25", "Video gets 440,624 bits a second.", "`plan`, `encode` and `ladder` for MP4 and MOV files, except the SSIM scores"),
    "tablebeam": ("query table.csv --spec query.json", "342 of 344 rows matched.", "`profile` and `query`"),
    "shipproof": ("verify --url https://example.com/app.js --asset dist/app.js", "All 17,931 bytes are live.", "`verify`"),
    "safe-tidy": ("inventory --root inbox", "Two groups of copies take 57,246 bytes.", "all four commands, as long as the files are still where the answer says"),
    "cad-rescue": ("recover --input damaged.dxf --output repaired.dxf", "8 repairs, 24 entities kept.", "`inspect` and `recover` for DXF files"),
    "ci-spend-check": ("analyze runs.json", "19 of 51 runs failed.", "`analyze`"),
    "asset-check": ("inspect --input scene.glb", "The scene draws 576 triangles.", "`inspect`, except files with compressed geometry"),
}
CHECKER_NOTE = "// Written by scripts/sync_contract.py from checks/{}.mjs and checks/core.mjs. Edit those.\n"
VERSION = re.compile(r'^TOOL_VERSION = "[^"]*"$', re.MULTILINE)


def script_for(plugin_id):
    return ROOT / "plugins" / plugin_id / "skills" / plugin_id / "scripts" / (plugin_id.replace("-", "_") + ".py")


def synced(source, block, version):
    head, _, rest = source.partition(BEGIN)
    _, end, tail = rest.partition(END)
    if not end:
        raise ValueError("contract markers are missing")
    return VERSION.sub(f'TOOL_VERSION = "{version}"', head + BEGIN + block + END + tail)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail when a copy differs instead of writing it.")
    args = parser.parse_args()
    catalog = json.loads((ROOT / "catalog.json").read_text())
    block = (ROOT / "scripts" / "contract_block.py").read_text()
    core = (ROOT / "checks" / "core.mjs").read_text()
    stale = []
    for plugin in catalog["plugins"]:
        path = script_for(plugin["id"])
        source = path.read_text()
        wanted = synced(source, block, catalog["version"])
        if source != wanted:
            stale.append(plugin["id"])
            if not args.check:
                path.write_text(wanted)
        checker = path.with_name("check.mjs")
        wanted = CHECKER_NOTE.format(plugin["id"]) + (ROOT / "checks" / f"{plugin['id']}.mjs").read_text() + "\n" + core
        if not checker.exists() or checker.read_text() != wanted:
            stale.append(f"{plugin['id']} checker")
            if not args.check:
                checker.write_text(wanted)
        example, says, covered = EXAMPLES[plugin["id"]]
        section = f"{SKILL_START}\n" + SKILL.format(entry=plugin["entrypoint"], example=example, says=says, covered=covered) + SKILL_END
        skill = path.parents[1] / "SKILL.md"
        text = skill.read_text()
        start, end = text.find(SKILL_START), text.find(SKILL_END)
        wanted = text[:start] + section + text[end + len(SKILL_END):] if start >= 0 else text.rstrip() + f"\n\n{section}\n"
        if wanted != text:
            stale.append(f"{plugin['id']} skill")
            if not args.check:
                skill.write_text(wanted)
    print(json.dumps({"stale" if args.check else "updated": stale}))
    return int(args.check and bool(stale))


if __name__ == "__main__":
    sys.exit(main())
