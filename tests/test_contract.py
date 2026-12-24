"""Drive every plugin the way an agent would, and check the promises they share."""
import ast
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import jsonschema

ROOT = Path(__file__).resolve().parents[1]
PLUGINS = json.loads((ROOT / "catalog.json").read_text())["plugins"]
CODES = {"ok": 0, "needs_attention": 3}
# These need the network or an encoder. scripts/record_demos.py runs them for real and
# score_checkers.mjs --check reads every one of those recordings again.
ELSEWHERE = {"shipproof", "fit-to-upload"}
PLANTED = {"frame-lab": "measure", "tablebeam": "query", "safe-tidy": "inventory", "cad-rescue": "recover", "ci-spend-check": "analyze", "asset-check": "inspect"}


def folder(plugin: dict) -> Path:
    return ROOT / "plugins" / plugin["id"] / "skills" / plugin["id"]


def tool(plugin: dict) -> Path:
    return folder(plugin) / "scripts" / plugin["entrypoint"]


def run(plugin: dict, *args: str, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(tool(plugin)), *args], capture_output=True, text=True, cwd=cwd, timeout=120, check=False)


def check(plugin: dict, answer: Path, *args: str) -> tuple[int, dict]:
    done = subprocess.run(["node", str(folder(plugin) / "scripts" / "check.mjs"), str(answer), "--in", str(answer.parent), "--json", *args], capture_output=True, text=True, timeout=120, check=False)
    return done.returncode, json.loads(done.stdout)


def numbers(value, path=()):
    if isinstance(value, dict):
        for key, item in value.items():
            yield from numbers(item, (*path, key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from numbers(item, (*path, index))
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        yield path


class ContractTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="fieldwork-contract-")
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name).resolve()

    def test_the_schema_is_valid_and_the_same_for_all(self):
        schemas = []
        for plugin in PLUGINS:
            done = run(plugin, "--schema")
            self.assertEqual(done.returncode, 0, plugin["id"])
            schemas.append(json.loads(done.stdout))
            jsonschema.Draft202012Validator.check_schema(schemas[-1])
        self.assertEqual({json.dumps(schema["required"], sort_keys=True) for schema in schemas}, {json.dumps(schemas[0]["required"], sort_keys=True)})

    def test_wrong_arguments_answer_in_json_and_exit_two(self):
        for plugin in PLUGINS:
            with self.subTest(plugin["id"]):
                done = run(plugin, "no-such-command", "--json")
                self.assertEqual(done.returncode, 2)
                answer = json.loads(done.stdout)
                self.assertEqual((answer["status"], answer["exit_code"]), ("error", 2))
                self.assertNotIn("Traceback", done.stderr)

    def test_without_json_a_person_gets_prose(self):
        for plugin in PLUGINS:
            with self.subTest(plugin["id"]):
                done = run(plugin, "no-such-command")
                self.assertEqual(done.returncode, 2)
                self.assertFalse(done.stdout.lstrip().startswith("{"))

    def test_every_skill_names_the_checker_and_the_exit_codes(self):
        for plugin in PLUGINS:
            text = (folder(plugin) / "SKILL.md").read_text()
            self.assertIn("scripts/check.mjs", text, plugin["id"])
            self.assertIn("| 3 | `needs_attention` |", text, plugin["id"])

    def test_every_answer_keeps_the_contract_and_survives_its_checker(self):
        for plugin in PLUGINS:
            if plugin["id"] in ELSEWHERE or (plugin["id"] == "cad-rescue" and not self.has_ezdxf()):
                continue
            work = self.work / plugin["id"]
            for item in plugin["demo"]["inputs"]:
                (work / item["path"]).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / item["source"], work / item["path"])
            for step in plugin["demo"]["steps"]:
                with self.subTest(f"{plugin['id']} {step['name']}"):
                    done = run(plugin, *step["argv"], "--json", "--explain", cwd=work)
                    answer = json.loads(done.stdout)
                    jsonschema.validate(answer, json.loads(run(plugin, "--schema").stdout))
                    self.assertEqual(done.returncode, step["exit"], done.stderr)
                    self.assertEqual(done.returncode, CODES[answer["status"]])
                    self.assertEqual(answer["exit_code"], done.returncode)
                    if step is plugin["demo"]["steps"][0]:
                        self.assertTrue(answer["explain"], "the main answer has to explain itself")
                    saved = work / "answer.json"
                    saved.write_text(done.stdout)
                    code, report = check(plugin, saved, "--says", answer["summary"])
                    self.assertEqual((code, report["verdict"]), (0, "holds"), json.dumps([claim for claim in report["claims"] if claim["verdict"] == "broken"])[:800])
                    self.assertTrue(all(number["at"] for number in report["said"]), report["said"])
                    if step["argv"][0] == PLANTED[plugin["id"]]:
                        self.plant(plugin, answer, saved, set(report["not_checked"]))
                    saved.unlink()

    def plant(self, plugin, answer, saved, unchecked):
        """Change one number the checker says it covers. It has to object."""
        for path in numbers(answer["data"]):
            field = "".join("[]" if isinstance(part, int) else f".{part}" for part in path).lstrip(".")
            if field in unchecked:
                continue
            wrong = json.loads(json.dumps(answer))
            place = wrong["data"]
            for part in path[:-1]:
                place = place[part]
            place[path[-1]] = place[path[-1]] * 2 + 1
            saved.write_text(json.dumps(wrong))
            code, report = check(plugin, saved)
            self.assertEqual((code, report["verdict"]), (3, "broken"), f"{plugin['id']} {field}")
            return
        self.fail("there was no number to change")

    def test_only_cad_rescue_needs_a_package(self):
        for plugin in PLUGINS:
            allowed, scripts = {"ezdxf"} if plugin["id"] == "cad-rescue" else set(), folder(plugin) / "scripts"
            self.assertEqual((folder(plugin) / "requirements.txt").exists(), bool(allowed), plugin["id"])
            for file in scripts.rglob("*.py"):
                for node in ast.walk(ast.parse(file.read_text())):
                    names = [name.name for name in node.names] if isinstance(node, ast.Import) else [node.module] if isinstance(node, ast.ImportFrom) else []
                    for name in names:
                        self.assertIn(name.split(".")[0], sys.stdlib_module_names | allowed, f"{file.name} imports {name}")
            for name in re.findall(r"""^import\s(?:[^"';]*\sfrom\s*)?["']([^"']+)|\bimport\(\s*["']([^"']+)""", (scripts / "check.mjs").read_text(), re.M):
                self.assertRegex("".join(name), r"^(node:|\./)", f"{plugin['id']} check.mjs")

    @staticmethod
    def has_ezdxf() -> bool:
        return subprocess.run([sys.executable, "-c", "import ezdxf"], capture_output=True, check=False).returncode == 0


if __name__ == "__main__":
    unittest.main()
