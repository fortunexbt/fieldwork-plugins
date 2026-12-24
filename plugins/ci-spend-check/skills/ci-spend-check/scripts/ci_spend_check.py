#!/usr/bin/env python3
"""Read GitHub Actions evidence and find the failures that kept repeating. Never modifies GitHub."""
import argparse
import hashlib
import json
import math
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

TOOL = "ci-spend-check"
TOOL_VERSION = "0.2.0"
FAILED = {"failure", "timed_out", "startup_failure", "action_required"}

# --- contract: written by scripts/sync_contract.py, edit scripts/contract_block.py ---
class Contract:
    """One run of one Fieldwork tool: the same flags in, the same envelope out.

    Every tool accepts --json, --explain, --schema and --version in any position,
    returns one of the exit codes below, and records which bytes it read.
    """

    VERSION = 2
    EXIT_CODES = {"ok": 0, "error": 1, "usage": 2, "needs_attention": 3, "cancelled": 130}
    FLAGS = {"--json", "--explain"}

    def __init__(self, tool, version, commands):
        self.tool = tool
        self.version = version
        self.commands = commands
        self.as_json = False
        self.explaining = False
        self.command = None
        self.argv = []
        self.inputs = []
        self.reasons = []

    def begin(self, argv=None):
        """Take the contract's own flags out of argv and return the rest."""
        self.argv = list(sys.argv[1:] if argv is None else argv)
        self.as_json = self.explaining = False
        self.inputs, self.reasons = [], []
        rest = [value for value in self.argv if value not in self.FLAGS]
        self.as_json = "--json" in self.argv
        self.explaining = "--explain" in self.argv
        self.command = next((value for value in rest if value in self.commands), None)
        if "--schema" in rest:
            print(json.dumps(self.schema(), indent=2))
            raise SystemExit(0)
        if "--version" in rest:
            print(f"{self.tool} {self.version}")
            raise SystemExit(0)
        return rest

    def parser(self, **options):
        contract = self

        class Parser(argparse.ArgumentParser):
            def error(self, message):
                self.print_usage(sys.stderr)
                raise SystemExit(contract.finish(
                    "error", "The command arguments are incomplete or invalid.",
                    {"error_code": "invalid_arguments", "reason": message}))

        options.setdefault("prog", self.tool)
        options.setdefault("epilog", (
            "Every command also takes --json (one machine-readable envelope), --explain (why each "
            "number is what it is), --schema and --version. Exit codes: 0 ok, 1 the operation failed, "
            "2 bad arguments, 3 finished and something needs a decision."))
        return Parser(**options)

    def read(self, path, content=None):
        """Record the exact bytes behind an answer."""
        path = Path(path)
        digest = hashlib.sha256()
        if content is None:
            size = 0
            with path.open("rb") as stream:
                while chunk := stream.read(1 << 20):
                    digest.update(chunk)
                    size += len(chunk)
        else:
            digest.update(content)
            size = len(content)
        record = {"name": path.name, "bytes": size, "sha256": digest.hexdigest()}
        if record not in self.inputs:
            self.inputs.append(record)
        return record

    def because(self, claim, at, why):
        """Tie one plain sentence to the field that backs it (a dotted path into data)."""
        self.reasons.append({"claim": claim, "at": at, "why": why})

    def envelope(self, status, summary, data=None, artifacts=None, warnings=None):
        data = data or {}
        code = self.EXIT_CODES[status]
        if status == "error":
            data.setdefault("error_code", "operation_failed")
            code = {"invalid_arguments": 2, "invalid_input": 2, "cancelled": 130}.get(data["error_code"], 1)
        try:
            tool_hash = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
        except OSError:
            tool_hash = None
        return {
            "schema_version": self.VERSION,
            "tool": self.tool,
            "command": self.command,
            "status": status,
            "exit_code": code,
            "summary": summary,
            "data": data,
            "explain": list(self.reasons) if self.explaining else None,
            "artifacts": artifacts or [],
            "warnings": [item if isinstance(item, dict) else {"code": "notice", "message": item} for item in warnings or []],
            "provenance": {
                "tool_version": self.version,
                "tool_sha256": tool_hash,
                "python": sys.version.split()[0],
                "arguments": list(self.argv),
                "inputs": list(self.inputs),
            },
        }

    def emit(self, envelope):
        """Print an envelope and return its exit code."""
        for artifact in envelope["artifacts"]:
            path = Path(artifact["path"])
            if "sha256" not in artifact and path.is_file():
                content = path.read_bytes()
                artifact.update(bytes=len(content), sha256=hashlib.sha256(content).hexdigest())
        print(json.dumps(envelope, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
              if self.as_json else self.text(envelope))
        return envelope["exit_code"]

    def finish(self, status, summary, data=None, artifacts=None, warnings=None):
        return self.emit(self.envelope(status, summary, data, artifacts, warnings))

    @staticmethod
    def text(envelope):
        lines = [f"{envelope['status'].replace('_', ' ')}: {envelope['summary']}"]
        if envelope["status"] == "error":
            lines.append(f"  code: {envelope['data'].get('error_code')}")
            lines.extend(f"  {key}: {envelope['data'][key]}" for key in ("reason", "recommendation") if envelope["data"].get(key))
        for reason in envelope["explain"] or []:
            lines.append(f"  {reason['claim']}")
            lines.append(f"      {reason['why']} [data.{reason['at']}]")
        lines.extend(f"  warning, {item.get('code')}: {item.get('message')}" for item in envelope["warnings"])
        lines.extend(f"  wrote {item['path']}" for item in envelope["artifacts"])
        source = envelope["provenance"]
        lines.extend(f"  read {item['name']}, {item['bytes']:,} bytes, sha256 {item['sha256'][:12]}" for item in source["inputs"])
        lines.append(f"  {envelope['tool']} {source['tool_version']}, exit {envelope['exit_code']}; add --json for every field")
        return "\n".join(lines)

    def schema(self):
        text, integer = {"type": "string"}, {"type": "integer", "minimum": 0}
        sha = {"type": "string", "pattern": "^[0-9a-f]{64}$"}
        done = {"properties": {"status": {"enum": ["ok", "needs_attention"]}}}

        def record(required, **properties):
            return {"type": "object", "required": required, "properties": properties, "additionalProperties": False}

        return {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "title": f"{self.tool} result envelope",
            **record(
                ["schema_version", "tool", "command", "status", "exit_code", "summary", "data",
                 "explain", "artifacts", "warnings", "provenance"],
                schema_version={"const": self.VERSION},
                tool={"const": self.tool},
                command={"enum": [*self.commands, None]},
                status={"enum": ["ok", "needs_attention", "error"]},
                exit_code={"enum": sorted(self.EXIT_CODES.values())},
                summary={"type": "string", "minLength": 1},
                data={"type": "object"},
                explain={"oneOf": [{"type": "null"}, {"type": "array", "items": record(
                    ["claim", "at", "why"], claim=text, at=text, why=text)}]},
                artifacts={"type": "array", "items": record(
                    ["path", "label", "media_type"], path=text, label=text, media_type=text, bytes=integer, sha256=sha)},
                warnings={"type": "array", "items": {
                    "type": "object", "required": ["code", "message"], "properties": {"code": text, "message": text}}},
                provenance=record(
                    ["tool_version", "tool_sha256", "python", "arguments", "inputs"],
                    tool_version=text, tool_sha256={"oneOf": [sha, {"type": "null"}]}, python=text,
                    arguments={"type": "array", "items": text},
                    inputs={"type": "array", "items": record(["name", "bytes", "sha256"], name=text, bytes=integer, sha256=sha)}),
            ),
            "allOf": [
                {"if": {"properties": {"status": {"const": "ok"}}}, "then": {"properties": {"exit_code": {"const": 0}}}},
                {"if": {"properties": {"status": {"const": "needs_attention"}}}, "then": {"properties": {"exit_code": {"const": 3}}}},
                {"if": {"properties": {"status": {"const": "error"}}}, "then": {"properties": {
                    "exit_code": {"enum": [1, 2, 130]}, "data": {"required": ["error_code"]}}}},
                *({"if": {"allOf": [{"properties": {"command": {"const": name}}}, done]},
                   "then": {"properties": {"data": {"required": list(fields)}}}}
                  for name, fields in self.commands.items()),
            ],
        }
# --- end contract ---

RESULT = ("runs_analyzed", "workflows", "failure_signatures", "repeat_minutes", "timeline")
contract = Contract(TOOL, TOOL_VERSION, {"analyze": RESULT, "fetch": RESULT})


def instant(value):
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else None


def elapsed_seconds(start, end):
    a, b = instant(start), instant(end)
    return (b - a).total_seconds() if a and b and b >= a else None


def minutes(seconds):
    return round(seconds / 60, 3)


def read_run(row, notes):
    """Reduce one API record to the facts the analysis uses, or None without a run ID."""
    run_id = row.get("id")
    if not isinstance(run_id, (int, str)) or isinstance(run_id, bool) or not str(run_id).strip():
        notes["missing_ids"] += 1
        return None
    conclusion = row.get("conclusion")
    if conclusion is not None and not isinstance(conclusion, str):
        raise ValueError(f"Run {run_id}: conclusion must be a string or null.")
    jobs = row.get("jobs", [])
    if isinstance(jobs, dict):
        jobs = jobs.get("jobs", [])
    if not isinstance(jobs, list) or any(not isinstance(job, dict) for job in jobs):
        raise ValueError(f"Run {run_id}: jobs must be an array of objects.")
    if row.get("jobs_truncated"):
        notes["truncated"].append(run_id)
    completed = row.get("status") == "completed"
    failed = completed and conclusion in FAILED
    elapsed = elapsed_seconds(row.get("run_started_at"), row.get("updated_at")) if completed else None
    notes["unknown_runs"] += elapsed is None

    job_seconds, job_ids, failing = [], set(), None
    for job in jobs:
        job_id = job.get("id")
        if job_id is not None and str(job_id) in job_ids:
            continue
        job_ids.add(str(job_id))
        seconds = None
        if job.get("status") == "completed" and job.get("conclusion") != "skipped":
            seconds = elapsed_seconds(job.get("started_at"), job.get("completed_at"))
        if seconds is None:
            notes["unknown_jobs"] += 1
        else:
            job_seconds.append(seconds)
        if failed and failing is None and job.get("conclusion") in FAILED:
            steps = job.get("steps") if isinstance(job.get("steps"), list) else []
            step = next((item.get("name") for item in steps if isinstance(item, dict) and item.get("conclusion") in FAILED), None)
            failing = {"job": str(job.get("name") or "unnamed job"), "step": step}
    return {
        "run_id": run_id, "attempt": row.get("run_attempt", 1),
        "workflow_id": str(row.get("workflow_id", row.get("path", row.get("name", "unknown")))),
        # Dependabot appends an update number to every run name, which would split one workflow into dozens.
        "workflow": re.sub(r" - Update #\d+$", "", str(row.get("name") or "Unnamed workflow")),
        "path": row.get("path"),
        "event": row.get("event"), "branch": row.get("head_branch"), "commit": row.get("head_sha"),
        "started": row.get("run_started_at"), "status": row.get("status"), "conclusion": conclusion,
        "url": row.get("html_url"), "completed": completed, "failed": failed, "elapsed": elapsed,
        "job_seconds": job_seconds, "failing": failing,
        # Job time is the closer measure of work; run elapsed also counts queueing.
        "spent": sum(job_seconds) if job_seconds else elapsed,
    }


def workflow_name(members):
    names = {run["workflow"] for run in members}
    path = members[0]["path"]
    return names.pop() if len(names) == 1 or not path else Path(path).stem


def summarize_workflows(runs):
    groups = {}
    for run in runs:
        groups.setdefault(run["workflow_id"], []).append(run)
    results = []
    for workflow_id, members in groups.items():
        completed = [run for run in members if run["completed"]]
        failed = [run for run in members if run["failed"]]

        def total(rows, key="elapsed"):
            known = [run[key] for run in rows if run[key] is not None]
            return minutes(sum(known)) if known else None

        jobs = [seconds for run in members for seconds in run["job_seconds"]]
        cancelled = sum(run["completed"] and run["conclusion"] == "cancelled" for run in members)
        advice = []
        if len(failed) >= 2:
            advice.append("Compare the linked failure logs for a repeated cause before changing triggers or disabling the workflow.")
        if cancelled:
            advice.append("Check whether cancellations are intentional concurrency replacement; cancellation alone does not prove waste.")
        if total(members) and not jobs:
            advice.append("Collect completed job timestamps to separate job runtime from overall run elapsed time.")
        results.append({
            "workflow_id": workflow_id, "name": workflow_name(members), "runs": len(members),
            "completed_runs": len(completed), "failed_runs": len(failed), "cancelled_runs": cancelled,
            "successful_runs": sum(run["completed"] and run["conclusion"] == "success" for run in members),
            "failure_rate": round(len(failed) / len(completed), 4) if completed else None,
            "run_elapsed_minutes": total(members), "failed_elapsed_minutes": total(failed),
            "measured_job_minutes": minutes(sum(jobs)) if jobs else None,
            "rounded_job_minutes": sum(max(1, math.ceil(seconds / 60)) for seconds in jobs) if jobs else None,
            "recommendations": advice,
            "evidence": [{"run_id": run["run_id"], "attempt": run["attempt"], "status": run["status"],
                          "conclusion": run["conclusion"], "url": run["url"],
                          "elapsed_minutes": minutes(run["elapsed"]) if run["elapsed"] is not None else None} for run in members],
        })
    results.sort(key=lambda item: (-item["failed_runs"], -(item["failed_elapsed_minutes"] or 0), item["workflow_id"]))
    return results


def failure_signatures(runs):
    """Group failures by where they broke, and date the run that ended each streak.

    A signature is workflow, job and first failing step. Everything after the first
    failure of a signature is a repeat: the same place had already reported it.
    """
    groups = {}
    for run in runs:
        if run["failed"]:
            failing = run["failing"] or {"job": None, "step": None}
            groups.setdefault((run["workflow_id"], failing["job"], failing["step"]), []).append(run)
    results = []
    for (workflow_id, job, step), members in groups.items():
        last = members[-1]
        fix = next((run for run in runs if run["workflow_id"] == workflow_id and run["conclusion"] == "success"
                    and run["started"] and last["started"] and run["started"] > last["started"]), None)
        spent = [run["spent"] for run in members]
        known = [value for value in spent if value is not None]
        repeats = [value for value in spent[1:] if value is not None]
        results.append({
            "workflow": workflow_name(members), "workflow_id": workflow_id, "job": job, "step": step,
            "failures": len(members), "repeats": len(members) - 1,
            "minutes": minutes(sum(known)) if known else None,
            "repeat_minutes": minutes(sum(repeats)) if repeats or len(members) == 1 else None,
            "commits": len({run["commit"] for run in members if run["commit"]}),
            "branches": sorted({run["branch"] for run in members if run["branch"]}),
            "first_failure": {"run_id": members[0]["run_id"], "started": members[0]["started"], "url": members[0]["url"]},
            "last_failure": {"run_id": last["run_id"], "started": last["started"], "url": last["url"]},
            "next_success": {"run_id": fix["run_id"], "started": fix["started"], "url": fix["url"]} if fix else None,
            "run_ids": [run["run_id"] for run in members],
        })
    results.sort(key=lambda item: (-item["failures"], -(item["repeat_minutes"] or 0), item["workflow_id"], str(item["step"])))
    return results


def shared_commits(runs):
    """Find commits that both passed and failed, and commits checked twice by push and pull request."""
    groups = {}
    for run in runs:
        if run["commit"] and run["completed"]:
            groups.setdefault((run["workflow_id"], run["workflow"], run["commit"]), []).append(run)
    flaky, doubled = [], []
    for (_, _, commit), members in groups.items():
        entry = {"workflow": members[0]["workflow"], "commit": commit, "run_ids": [run["run_id"] for run in members]}
        if any(run["failed"] for run in members) and any(run["conclusion"] == "success" for run in members):
            flaky.append(entry)
        if {"push", "pull_request"} <= {run["event"] for run in members}:
            doubled.append(entry)
    return flaky, doubled


def analyze(payload):
    rows = payload.get("workflow_runs", []) if isinstance(payload, dict) else payload
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise ValueError("Expected a workflow_runs array or a JSON array of run objects.")
    available = payload.get("total_count") if isinstance(payload, dict) else None
    if available is not None and (isinstance(available, bool) or not isinstance(available, int) or available < 0):
        raise ValueError("total_count must be a nonnegative integer when provided.")

    notes = {"missing_ids": 0, "unknown_runs": 0, "unknown_jobs": 0, "truncated": []}
    runs, seen, duplicates = [], set(), 0
    for row in rows:
        key = (str(row.get("id")), str(row.get("run_attempt", 1)))
        if row.get("id") is not None and key in seen:
            duplicates += 1
            continue
        run = read_run(row, notes)
        if run:
            seen.add(key)
            runs.append(run)
    runs.sort(key=lambda run: (run["started"] or "", str(run["run_id"]), str(run["attempt"])))

    workflows = summarize_workflows(runs)
    signatures = failure_signatures(runs)
    flaky, doubled = shared_commits(runs)
    repeat = round(sum(item["repeat_minutes"] or 0 for item in signatures), 3)
    where = {run_id: index for index, item in enumerate(signatures) for run_id in item["run_ids"]}
    repeated = {run_id for item in signatures for run_id in item["run_ids"][1:]}
    failed = sum(run["failed"] for run in runs)
    known_spend = [run["spent"] for run in runs if run["spent"] is not None]

    warnings = [{"code": "jobs_truncated", "message": f"Run {run_id}: job totals cover a truncated sample, not every job."} for run_id in notes["truncated"]]
    if notes["missing_ids"]:
        warnings.append({"code": "records_skipped", "message": f"Skipped {notes['missing_ids']} records without a usable run ID."})
    if notes["unknown_runs"]:
        warnings.append({"code": "run_duration_unknown", "message": f"{notes['unknown_runs']} run durations are unknown or not completed; they were not recorded as zero."})
    if notes["unknown_jobs"]:
        warnings.append({"code": "job_duration_unknown", "message": f"{notes['unknown_jobs']} job durations were not measurable (including skipped or pending jobs)."})
    unnamed = sum(item["failures"] for item in signatures if item["job"] is None)
    if unnamed:
        warnings.append({"code": "failure_unlocated", "message": f"{unnamed} failures have no job records, so they are grouped by workflow only. Fetch with --jobs to name the failing step."})
    sampled = available is not None and available > len({item[0] for item in seen})
    if sampled:
        warnings.append({"code": "sampled_history", "message": "This is a sample of repository history, not a complete lifetime audit."})

    data = {
        "runs_analyzed": len(runs), "available_run_count": available, "sampled": sampled,
        "duplicate_records_ignored": duplicates, "unknown_run_durations": notes["unknown_runs"],
        "unknown_job_durations": notes["unknown_jobs"], "failed_runs": failed,
        "measured_minutes": minutes(sum(known_spend)), "repeat_minutes": repeat,
        "failure_signatures": signatures, "mixed_result_commits": flaky, "double_triggered_commits": doubled,
        "duration_basis": "Measured minutes use completed job timestamps, or run_started_at to updated_at when a run has no jobs. Rounded job minutes round each job up to a whole minute, the way GitHub meters private repositories. Neither is a bill.",
        "billed_cost": None, "workflows": workflows,
        "timeline": [{"run_id": run["run_id"], "attempt": run["attempt"], "workflow": run["workflow"], "event": run["event"],
                      "branch": run["branch"], "commit": (run["commit"] or "")[:7] or None, "started": run["started"],
                      "minutes": minutes(run["spent"]) if run["spent"] is not None else None, "conclusion": run["conclusion"],
                      "signature": where.get(run["run_id"]) if run["failed"] else None, "repeat": run["run_id"] in repeated,
                      "url": run["url"]} for run in runs],
    }
    if signatures:
        top = signatures[0]
        place = " / ".join(part for part in (top["workflow"], top["job"], top["step"]) if part)
        contract.because(f"{top['failures']} of {failed} failures broke in the same place: {place}.", "failure_signatures[0].failures",
                         "Failures are grouped by workflow, job and the first step whose conclusion was a failure.")
        contract.because(f"{repeat} minutes went to failures already reported once.", "repeat_minutes",
                         "For each place, the first failure is news and every later one is a repeat. This sums only the repeats.")
        if top["next_success"]:
            contract.because(f"That workflow next passed in run {top['next_success']['run_id']}.", "failure_signatures[0].next_success.run_id",
                             "The first successful run of the same workflow that started after the last failure.")
    contract.because("No billed cost is reported.", "duration_basis", "The API records carry timestamps, not invoices. Public repositories are not metered.")

    if not runs:
        return "needs_attention", "No usable workflow runs were supplied.", data, warnings
    summary = f"Read {len(runs)} run attempts across {len(workflows)} workflows; {failed} failed in {len(signatures)} distinct places."
    return "needs_attention" if failed or notes["missing_ids"] else "ok", summary, data, warnings


def gh_get(endpoint):
    if not shutil.which("gh"):
        raise ValueError("GitHub CLI is missing. Supply exported run JSON or install and authenticate gh separately.")
    result = subprocess.run(["gh", "api", "--method", "GET", endpoint], capture_output=True, text=True, timeout=60)
    if result.returncode:
        # Do not echo arbitrary CLI diagnostics that could contain private headers.
        raise ValueError("GitHub read failed. Check gh auth status and repository access; no settings were changed.")
    return json.loads(result.stdout)


def collect(repo, limit, include_jobs):
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo) or any(part in {".", ".."} for part in repo.split("/")):
        raise ValueError("Repository must be owner/name, without a URL or extra path.")
    payload = gh_get(f"repos/{repo}/actions/runs?per_page={limit}")
    for row in payload.get("workflow_runs", []) if include_jobs else []:
        run_id, attempt = row.get("id"), row.get("run_attempt", 1)
        if not isinstance(run_id, int) or not isinstance(attempt, int):
            raise ValueError("GitHub returned an invalid run identifier.")
        jobs = gh_get(f"repos/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100")
        row["jobs"] = jobs.get("jobs", [])
        if jobs.get("total_count", 0) > len(row["jobs"]):
            row["jobs_truncated"] = True
    return payload


def save(path, value):
    with path.open("x", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2, allow_nan=False)
        handle.write("\n")


def build_parser():
    parser = contract.parser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    read = commands.add_parser("analyze", help="Analyze exported GitHub Actions JSON without network access")
    read.add_argument("input", type=Path)
    read.add_argument("--output", type=Path, help="Write a new result JSON file (never overwrite)")
    fetch = commands.add_parser("fetch", help="Read a bounded sample from GitHub using existing gh authentication")
    fetch.add_argument("repo")
    fetch.add_argument("--limit", type=int, default=30, choices=range(1, 101), metavar="1..100")
    fetch.add_argument("--jobs", action="store_true", help="Also read job and step results; adds one request per run")
    fetch.add_argument("--output", type=Path, help="Save the captured raw run data to a new JSON file")
    return parser


def main(argv=None):
    args = build_parser().parse_args(contract.begin(argv))
    try:
        if args.output and args.output.exists():
            raise FileExistsError
        if args.command == "analyze":
            raw = args.input.read_bytes()
            contract.read(args.input, raw)
            status, summary, data, warnings = analyze(json.loads(raw))
            label = "CI evidence report"
        else:
            payload = collect(args.repo, args.limit, args.jobs)
            status, summary, data, warnings = analyze(payload)
            data["repository"] = args.repo
            label = "Captured runs"
        if args.output:
            save(args.output, payload if args.command == "fetch" else contract.envelope(status, summary, data, warnings=warnings))
        artifacts = [{"path": str(args.output), "label": label, "media_type": "application/json"}] if args.output else []
        return contract.finish(status, summary, data, artifacts, warnings)
    except FileExistsError:
        return contract.finish("error", "Output already exists. Choose a new filename.", {"error_code": "output_exists"})
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        return contract.finish("error", str(exc), {"error_code": "ci_evidence_failed"})


if __name__ == "__main__":
    sys.exit(main())
