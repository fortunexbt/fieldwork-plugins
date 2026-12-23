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
    print(json.dumps({"stale" if args.check else "updated": stale}))
    return int(args.check and bool(stale))


if __name__ == "__main__":
    sys.exit(main())
