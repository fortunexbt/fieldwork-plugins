#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Inspect, safely preview, convert, or recover explicitly selected CAD files."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from typing import Any, Callable


TOOL = "cad-rescue"
TOOL_VERSION = "0.2.0"
BRIDGE = Path(__file__).with_name("libredwg_bridge.mjs")
MAX_DXF_BYTES = 256 * 1024 * 1024
MAX_SVG_BYTES = 32 * 1024 * 1024
MAX_SVG_ELEMENTS = 150_000
MAX_SVG_DEPTH = 256
MAX_PATH_COMMANDS = 250_000
SVG_NS = "http://www.w3.org/2000/svg"
SVG_PRESENTATION_ATTRS = {
    "fill",
    "fill-rule",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-dasharray",
    "stroke-dashoffset",
    "opacity",
}
SVG_GEOMETRY_ATTRS = {
    "path": {"d"},
    "line": {"x1", "y1", "x2", "y2"},
    "polyline": {"points"},
    "polygon": {"points"},
    "rect": {"x", "y", "width", "height", "rx", "ry"},
    "circle": {"cx", "cy", "r"},
    "ellipse": {"cx", "cy", "rx", "ry"},
}
SVG_GEOMETRY_TAGS = set(SVG_GEOMETRY_ATTRS)
SVG_NUMERIC_LIST_RE = re.compile(r"^[\dEe+.,\-\s]+$")
SVG_PATH_DATA_RE = re.compile(r"^[MmZzLlHhVvCcSsQqTtAaEe0-9+.,\-\s]*$")
SVG_NUMBER_RE = re.compile(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?")
SVG_TRANSFORM_RE = re.compile(
    r"(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)"
)
SVG_TRANSFORM_ARITIES = {
    "matrix": {6},
    "translate": {1, 2},
    "scale": {1, 2},
    "rotate": {1, 3},
    "skewX": {1},
    "skewY": {1},
}
SVG_COLOR_RE = re.compile(r"^(?:#[0-9a-fA-F]{3,8}|[A-Za-z]{1,24})$")
SVG_LENGTH_RE = re.compile(r"^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(?:px)?$")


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

contract = Contract(TOOL, TOOL_VERSION, {
    "inspect": ("format", "entity_count", "entity_types", "units", "extents"),
    "preview": ("format", "preview_kind", "receipt"),
    "recover": ("repairs", "validation", "receipt"),
    "convert": ("converter", "validation", "receipt"),
})


class CadRescueError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: str = "error",
        details: dict[str, Any] | None = None,
        warnings: list[dict[str, str]] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.details = details or {}
        self.warnings = warnings or []


def _envelope(
    status: str,
    summary: str,
    *,
    data: dict[str, Any] | None = None,
    artifacts: list[dict[str, str]] | None = None,
    warnings: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    return {"status": status, "summary": summary, "data": data or {}, "artifacts": artifacts or [], "warnings": warnings or []}


def _attention(code: str, message: str, **details: Any) -> CadRescueError:
    return CadRescueError(
        code,
        message,
        status="needs_attention",
        details=details,
        warnings=[{"code": code, "message": message}],
    )


def _dependency() -> tuple[Any, Any, Any, Any, Any, Any]:
    try:
        import ezdxf
        from ezdxf import bbox, disassemble, recover, units
        from ezdxf.path import Command, make_path
    except ImportError as exc:
        raise CadRescueError(
            "dependency_missing",
            "DXF operations require ezdxf. Install it with `python3 -m pip install 'ezdxf>=1.4.4,<2'`.",
        ) from exc
    return ezdxf, bbox, disassemble, recover, units, (Command, make_path)


def _input_path(raw: str, *, allowed_suffixes: set[str]) -> Path:
    if not raw:
        raise CadRescueError("input_required", "Choose one drawing file explicitly.")
    path = Path(raw).expanduser()
    try:
        info = path.stat()
    except OSError as exc:
        raise _attention("input_unavailable", "The selected drawing cannot be read.", reason=exc.strerror or exc.__class__.__name__) from exc
    if not stat.S_ISREG(info.st_mode):
        raise _attention("input_unavailable", "The selected path is not a regular file.")
    if path.suffix.lower() not in allowed_suffixes:
        suffixes = ", ".join(sorted(allowed_suffixes))
        raise _attention("unsupported_format", f"This command supports {suffixes}.", extension=path.suffix.lower())
    max_bytes = MAX_SVG_BYTES if path.suffix.lower() == ".svg" else MAX_DXF_BYTES
    if info.st_size > max_bytes:
        raise _attention(
            "input_too_large",
            f"The selected file exceeds the {max_bytes // (1024 * 1024)} MiB input limit.",
            size_bytes=int(info.st_size),
            limit_bytes=max_bytes,
        )
    contract.read(path)
    return path


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _atomic_write(output: Path, content: bytes, *, source: Path | None = None) -> dict[str, Any]:
    target = output.expanduser().absolute()
    if source is not None:
        try:
            if target.resolve(strict=False) == source.resolve(strict=True):
                raise CadRescueError("same_input_output", "Choose an output path separate from the source drawing.")
        except OSError:
            pass
    if not target.parent.is_dir():
        raise _attention("output_directory_missing", "The output directory must already exist.")
    if os.path.lexists(target):
        raise CadRescueError("output_exists", "The chosen output already exists; no file was replaced.")
    temporary: Path | None = None
    try:
        fd, raw_temp = tempfile.mkstemp(prefix=f".{target.name}.cad-rescue-", dir=target.parent)
        temporary = Path(raw_temp)
        with os.fdopen(fd, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.link(temporary, target)
    except FileExistsError as exc:
        raise CadRescueError("output_exists", "The chosen output already exists; no file was replaced.") from exc
    except OSError as exc:
        raise CadRescueError(
            "output_write_failed",
            "The preview could not be written safely.",
            details={"reason": exc.strerror or exc.__class__.__name__},
        ) from exc
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
    return {"path": str(target), "sha256": _sha256(target), "size_bytes": target.stat().st_size}


def _preflight_output(output: Path, source: Path) -> Path:
    target = output.expanduser().absolute()
    if target.resolve(strict=False) == source.resolve(strict=True):
        raise CadRescueError("same_input_output", "Choose an output path separate from the source drawing.")
    if os.path.lexists(target):
        raise CadRescueError("output_exists", "The chosen output already exists; no file was replaced.")
    if not target.parent.is_dir():
        raise _attention("output_directory_missing", "The output directory must already exist.")
    return target


def _audit_item(item: Any) -> dict[str, Any]:
    code = getattr(item, "code", None)
    code_name = getattr(code, "name", None) or (str(code) if code is not None else "unknown")
    message = getattr(item, "message", None)
    if not isinstance(message, str) or not message:
        message = code_name.replace("_", " ").lower()
    result = {"code": code_name, "message": message}
    entity = getattr(item, "entity", None)
    if entity is not None and getattr(entity, "is_alive", False) and hasattr(entity, "dxf"):
        result["entity_type"] = entity.dxftype()
        result["handle"] = entity.dxf.get("handle")
        result["layer"] = entity.dxf.get("layer")
    return result


def _dxf_bounds(document: Any, bbox_module: Any) -> dict[str, float] | None:
    try:
        bounds = bbox_module.extents(document.modelspace(), fast=False)
        if not bounds.has_data:
            return None
        minimum, maximum = bounds.extmin, bounds.extmax
        values = {
            "min_x": float(minimum.x),
            "min_y": float(minimum.y),
            "min_z": float(minimum.z),
            "max_x": float(maximum.x),
            "max_y": float(maximum.y),
            "max_z": float(maximum.z),
        }
        if not all(math.isfinite(value) for value in values.values()):
            return None
        return values
    except Exception:
        return None


def _is_float_code(code: int) -> bool:
    return 10 <= code <= 59 or 110 <= code <= 149 or 210 <= code <= 239 or 460 <= code <= 469 or 1010 <= code <= 1059


def _repair_tags(raw: bytes) -> tuple[bytes, list[dict[str, Any]]]:
    """Fix damage in the text of a DXF that a parser would drop or misread.

    A DXF is a list of line pairs: a numeric group code, then its value. ezdxf's own
    recovery reads "50,4" as 50, deletes entities whose handle repeats and gives up on a
    section that never ends. Each of those is repairable from the text, so it happens
    here, one recorded change at a time, before ezdxf sees the file.
    """
    if raw.startswith(b"AutoCAD Binary DXF"):
        return raw, []
    encoding = "utf-8"
    try:
        text = raw.decode(encoding)
    except UnicodeDecodeError:
        encoding = "latin-1"  # Keeps every byte; only numbers and codes are edited.
        text = raw.decode(encoding)
    lines = text.splitlines()
    pairs: list[list[Any]] = []
    repairs: list[dict[str, Any]] = []

    def note(code: str, message: str, at: int, before: str | None = None, after: str | None = None, outcome: str = "repaired") -> None:
        repairs.append({"code": code, "message": message, "line": at + 1, "before": before, "after": after, "outcome": outcome, "pair": len(pairs)})

    for index in range(0, len(lines) - 1, 2):
        code_text, value = lines[index].strip(), lines[index + 1]
        if not code_text.lstrip("-").isdigit():
            guess = code_text.translate(str.maketrans("OoIl", "0011"))
            if guess.isdigit():
                note("GROUP_CODE_TYPO", "A group code held a letter where a digit belongs; a parser would skip the value.", index, code_text, guess)
                code_text = guess
            else:
                return raw, []  # The pairing itself is broken; leave the whole file to ezdxf.
        code = int(code_text)
        if _is_float_code(code):
            number = value.strip()
            try:
                float(number)
            except ValueError:
                fixed = re.match(r"[+-]?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?", number)
                if fixed:
                    after = fixed.group().replace(",", ".")
                    kind = "DECIMAL_COMMA" if "," in fixed.group() else "NUMBER_WITH_SUFFIX"
                    note(kind, "A coordinate used a decimal comma; a parser would cut it at the comma." if kind == "DECIMAL_COMMA" else "A number carried extra characters after its digits.", index + 1, number, after)
                    value = after
        pairs.append([code, value, index])

    # Split into records that start at group code 0, remembering the section of each.
    starts = [position for position, pair in enumerate(pairs) if pair[0] == 0] + [len(pairs)]
    records = [pairs[start:end] for start, end in zip(starts, starts[1:])]
    lead = pairs[:starts[0]]
    section, seen, highest = "", set(), 0
    kept: list[list[list[Any]]] = []
    owners: dict[int, dict[str, Any]] = {}
    position = starts[0]
    for record in records:
        name = record[0][1].strip()
        if name == "SECTION":
            section = next((pair[1].strip() for pair in record if pair[0] == 2), "")
        place = {"entity_type": name, "handle": None, "layer": next((pair[1].strip() for pair in record if pair[0] == 8), None)}
        handle = next((pair for pair in record if pair[0] == (105 if name == "DIMSTYLE" else 5)), None)
        if handle and section not in {"HEADER", "CLASSES"}:
            value = handle[1].strip().upper()
            try:
                highest = max(highest, int(value, 16))
            except ValueError:
                pass
            place["handle"] = value
            if value in seen:
                place["duplicate"] = handle
            seen.add(value)
        place["section"] = section
        for offset in range(len(record)):
            owners[position + offset] = place
        position += len(record)
        kept.append(record)
        if name == "ENDSEC":
            section = ""
    for place in {id(item): item for item in owners.values()}.values():
        tag = place.pop("duplicate", None)
        if tag is None or place["section"] != "ENTITIES":
            continue
        highest += 1
        before, after = place["handle"], f"{highest:X}"
        tag[1] = after
        place["handle"] = after
        repairs.append({"code": "DUPLICATE_HANDLE", "message": "Two entities shared one handle; a parser would delete the second.", "line": tag[2] + 2,
                        "before": before, "after": after, "outcome": "repaired", "place": place})

    if not kept or kept[-1][0][1].strip() != "EOF":
        end_line = len(lines) - 1
        if section and kept:
            last = kept[-1]
            place = owners[position - len(last)]
            if section in {"ENTITIES", "BLOCKS"} and last[0][1].strip() not in {"SECTION", "ENDSEC"}:
                kept.pop()
                repairs.append({"code": "CUT_OFF_ENTITY", "message": f"The file stops inside or right after this {last[0][1].strip()}, so it was left out.", "line": last[0][2] + 1,
                                "before": None, "after": None, "outcome": "dropped", "place": place})
            kept.append([[0, "ENDSEC", end_line]])
            repairs.append({"code": "MISSING_SECTION_END", "message": f"The {section} section never ended; the end was written back so everything before the cut survives.",
                            "line": end_line + 1, "before": None, "after": "ENDSEC", "outcome": "repaired", "place": {}})
        kept.append([[0, "EOF", end_line]])
    for item in repairs:
        place = item.pop("place", None) or owners.get(item.pop("pair", -1), {})
        item.pop("pair", None)
        item.update(entity_type=place.get("entity_type"), handle=place.get("handle"), layer=place.get("layer"))
    if not repairs:
        return raw, []
    body = "".join(f"{pair[0]:>3}\n{pair[1]}\n" for record in [lead, *kept] for pair in record)
    return body.encode(encoding), repairs


def _read_dxf_document(path: Path, ezdxf_module: Any) -> Any:
    try:
        return ezdxf_module.readfile(path)
    except Exception as exc:
        raise _attention(
            "dxf_parse_failed",
            "The DXF parser could not read this drawing. Run the recover command to repair a copy.",
            reason=exc.__class__.__name__,
        ) from exc


def _linework(document: Any) -> Any:
    """Yield every drawable entity, blocks expanded, as (entity, path or None)."""
    _ezdxf, _bbox, disassemble, _recover, _units, (_command, make_path) = _dependency()
    for count, entity in enumerate(disassemble.recursive_decompose(document.modelspace()), start=1):
        if count > 250_000:
            raise _attention("preview_entity_limit", "The expanded drawing contains too many entities to preview safely.", entities=count)
        try:
            geometry = make_path(entity)
            box = geometry.bbox() if len(geometry) else None
            usable = box is not None and box.has_data and all(math.isfinite(value) for value in (*box.extmin, *box.extmax))
        except Exception:
            usable = False
        yield entity, geometry if usable else None


def _check_linework(document: Any, bounds: dict[str, float] | None) -> dict[str, Any] | None:
    """Look for what stops a cutter: outlines that almost close, and lines drawn twice."""
    if bounds is None:
        return None
    diagonal = math.dist((bounds["min_x"], bounds["min_y"]), (bounds["max_x"], bounds["max_y"]))
    touch, near = max(diagonal * 1e-6, 1e-9), diagonal * 0.002
    ends: dict[tuple[int, int], list[tuple[float, float, str]]] = {}
    drawn: dict[tuple[Any, ...], list[str]] = {}
    paths = closed = 0
    for entity, path in _linework(document):
        if path is None:
            continue
        paths += 1
        if paths > 50_000:
            return {"status": "not_checked", "reason": "more than 50,000 paths"}
        handle = str(entity.dxf.get("handle"))
        shape = tuple((round(point.x / touch / 10), round(point.y / touch / 10)) for point in path.control_vertices())
        drawn.setdefault(min(shape, shape[::-1]), []).append(handle)
        if path.is_closed:
            closed += 1
            continue
        for point in (path.start, path.end):
            ends.setdefault((round(point.x / touch), round(point.y / touch)), []).append((point.x, point.y, handle))
    # An end that meets nothing within the touch tolerance is loose. Neighbouring cells catch rounding.
    loose = [items[0] for (x, y), items in ends.items()
             if len(items) == 1 and not any((x + dx, y + dy) in ends for dx in (-1, 0, 1) for dy in (-1, 0, 1) if dx or dy)]
    gaps = []
    taken: set[int] = set()
    if len(loose) <= 4000:
        found = sorted((math.dist(a[:2], b[:2]), i, j) for i, a in enumerate(loose) for j, b in enumerate(loose[:i]) if abs(a[0] - b[0]) <= near and abs(a[1] - b[1]) <= near)
        for distance, i, j in found:
            if distance <= near and i not in taken and j not in taken:
                taken |= {i, j}
                gaps.append({"from": [round(value, 6) for value in loose[i][:2]], "to": [round(value, 6) for value in loose[j][:2]],
                             "distance": round(distance, 6), "handles": sorted({loose[i][2], loose[j][2]})})
    doubles = [handles for handles in drawn.values() if len(handles) > 1]
    return {"status": "checked", "paths": paths, "closed": closed, "loose_ends": len(loose), "gaps": gaps[:200], "drawn_twice": doubles[:200],
            "touch_tolerance": round(touch, 9), "gap_limit": round(near, 6)}


def _inspect_dxf(
    path: Path,
    *,
    source_format: str = "dxf",
    converter: dict[str, str] | None = None,
    parsed_document: Any | None = None,
) -> dict[str, Any]:
    ezdxf, bbox_module, _disassemble, _recover, units, _path_api = _dependency()
    document = parsed_document if parsed_document is not None else _read_dxf_document(path, ezdxf)
    try:
        auditor = document.audit()
    except Exception as exc:
        auditor = None
        audit_error = exc.__class__.__name__
    else:
        audit_error = ""
    entity_count = 0
    by_type: Counter[str] = Counter()
    by_layer: dict[str, Counter[str]] = {}
    for entity in document.modelspace():
        entity_count += 1
        entity_type = entity.dxftype()
        by_type[entity_type] += 1
        layer = str(entity.dxf.get("layer", "0"))
        by_layer.setdefault(layer, Counter())[entity_type] += 1
    unit_code = int(document.units)
    unit_name = str(units.unit_name(unit_code))
    bounds = _dxf_bounds(document, bbox_module)
    fixes = [_audit_item(item) for item in getattr(auditor, "fixes", [])]
    errors = [_audit_item(item) for item in getattr(auditor, "errors", [])]
    warnings: list[dict[str, str]] = []
    if fixes:
        warnings.append({"code": "audit_fixes", "message": f"The in-memory audit reported {len(fixes)} possible repairs; the source file was not changed."})
    if errors:
        warnings.append({"code": "audit_errors", "message": f"The in-memory audit found {len(errors)} unresolved drawing issues."})
    if audit_error:
        warnings.append({"code": "audit_failed", "message": f"The drawing audit stopped with {audit_error}."})
    if source_format == "dwg":
        warnings.append({
            "code": "dwg_converted_for_inspection",
            "message": "Geometry and units are reported from LibreDWG's temporary DXF export; unsupported DWG features may not transfer.",
        })
    data: dict[str, Any] = {
        "source_file": path.name if source_format == "dxf" else None,
        "format": source_format,
        "parser": {"name": "ezdxf", "version": ezdxf.__version__},
        "entity_count": entity_count,
        "entity_types": dict(sorted(by_type.items())),
        "layers": {
            name: {"entities": sum(counts.values()), "entity_types": dict(sorted(counts.items()))}
            for name, counts in sorted(by_layer.items())
        },
        "units": {
            "code": unit_code,
            "name": unit_name,
            "status": "not_declared" if unit_code == 0 else "declared",
        },
        "extents": bounds,
        "extents_basis": "computed_modelspace_entities",
        "audit": {"fixes": fixes, "errors": errors},
        "linework": _check_linework(document, bounds),
    }
    linework = data["linework"] or {}
    if linework.get("gaps"):
        gap = linework["gaps"][0]
        warnings.append({"code": "open_outline", "message": f"{len(linework['gaps'])} outlines almost close; the first gap is {gap['distance']:g} {unit_name.lower() if unit_code else 'units'} wide."})
        contract.because(f"Two line ends sit {gap['distance']:g} apart at {gap['from'][0]:g}, {gap['from'][1]:g} without touching.", "linework.gaps[0]",
                         "A loose end is one that meets no other within a millionth of the drawing's diagonal. Two loose ends within a fifth of a percent of it count as a gap.")
    if linework.get("drawn_twice"):
        warnings.append({"code": "drawn_twice", "message": f"{len(linework['drawn_twice'])} lines are drawn more than once; a cutter would cut them again."})
        contract.because(f"Entities {' and '.join(linework['drawn_twice'][0])} trace the same path.", "linework.drawn_twice[0]", "Their points match in either direction after rounding.")
    if converter:
        data["conversion"] = converter
    if not entity_count:
        warnings.append({"code": "empty_drawing", "message": "The drawing has no model-space entities to inspect."})
        return _envelope("needs_attention", "The drawing has no model-space entities to inspect.", data=data, warnings=warnings)
    if bounds is None:
        warnings.append({"code": "extents_unavailable", "message": "No finite model-space bounds could be computed."})
    status = "needs_attention" if errors or bounds is None or linework.get("gaps") or linework.get("drawn_twice") else "ok"
    summary = (
        f"The drawing holds {entity_count:,} entities on {len(by_layer)} layers."
        if status == "ok"
        else f"The drawing holds {entity_count:,} entities, and something in it needs a look."
    )
    return _envelope(status, summary, data=data, warnings=warnings)


def _number(raw: str | None) -> float | None:
    if raw is None:
        return None
    match = SVG_LENGTH_RE.fullmatch(raw.strip())
    if not match:
        return None
    try:
        value = float(match.group(1))
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _svg_viewbox(root: ET.Element) -> tuple[float, float, float, float]:
    raw = root.attrib.get("viewBox")
    if raw:
        if not SVG_NUMERIC_LIST_RE.fullmatch(raw):
            raise _attention("svg_viewbox_invalid", "The SVG viewBox must contain four finite numbers.")
        try:
            values = [float(part) for part in re.split(r"[\s,]+", raw.strip()) if part]
        except ValueError as exc:
            raise _attention("svg_viewbox_invalid", "The SVG viewBox must contain four finite numbers.") from exc
        if len(values) == 4 and all(math.isfinite(value) for value in values) and values[2] > 0 and values[3] > 0 and math.isfinite(values[0] + values[2]) and math.isfinite(values[1] + values[3]):
            return values[0], values[1], values[2], values[3]
        raise _attention("svg_viewbox_invalid", "The SVG viewBox must have positive width and height.")
    width = _number(root.attrib.get("width"))
    height = _number(root.attrib.get("height"))
    if width is None or height is None or width <= 0 or height <= 0:
        raise _attention("svg_viewbox_missing", "The SVG needs a viewBox or numeric width and height.")
    return 0.0, 0.0, width, height


def _read_svg(path: Path) -> tuple[ET.Element, tuple[float, float, float, float], int]:
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise _attention("input_unavailable", "The selected SVG cannot be read.", reason=exc.strerror or exc.__class__.__name__) from exc
    if len(raw) > MAX_SVG_BYTES:
        raise _attention("input_too_large", "The SVG grew beyond the safe input limit while it was being read.", limit_bytes=MAX_SVG_BYTES)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise _attention("svg_encoding_unsupported", "SVG input must use UTF-8 encoding.") from exc
    if re.search(r"<!\s*(DOCTYPE|ENTITY)\b", text, re.IGNORECASE):
        raise _attention("svg_external_declarations", "SVG document type and entity declarations are not supported.")
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise _attention("svg_parse_failed", "The SVG is malformed and could not be inspected.", reason=str(exc)[:200]) from exc
    if root.tag.split("}")[-1].lower() != "svg":
        raise _attention("svg_root_invalid", "The selected XML file does not have an SVG root element.")
    namespace = root.tag[1:].split("}", 1)[0] if root.tag.startswith("{") else ""
    if namespace not in {"", SVG_NS}:
        raise _attention("svg_namespace_unsupported", "The SVG root uses an unsupported XML namespace.")
    node_count = sum(1 for _ in root.iter())
    if node_count > MAX_SVG_ELEMENTS:
        raise _attention("svg_too_many_elements", "The SVG contains too many elements to preview safely.", elements=node_count)
    stack: list[tuple[ET.Element, int]] = [(root, 1)]
    while stack:
        current, depth = stack.pop()
        if depth > MAX_SVG_DEPTH:
            raise _attention("svg_too_deep", "The SVG element nesting is too deep to preview safely.")
        stack.extend((child, depth + 1) for child in current)
    return root, _svg_viewbox(root), node_count


def _svg_inspection(path: Path) -> dict[str, Any]:
    root, (x, y, width, height), node_count = _read_svg(path)
    counts = Counter(
        element.tag.split("}")[-1].lower()
        for element in root.iter()
        if element is not root and element.tag.split("}")[-1].lower() in SVG_GEOMETRY_TAGS
    )
    geometry_count = sum(counts.values())
    warnings = [{
        "code": "svg_viewbox_extents",
        "message": "SVG bounds use the declared viewBox; path geometry, clipping, masks and group transforms are not measured.",
    }]
    if geometry_count == 0:
        warnings.append({"code": "svg_no_supported_geometry", "message": "No supported static vector geometry was found."})
    data = {
        "source_file": path.name,
        "format": "svg",
        "parser": {"name": "Python XML parser", "version": sys.version.split()[0]},
        "entity_count": geometry_count,
        "entity_types": dict(sorted(counts.items())),
        "layers": {},
        "layer_status": "not_defined_by_svg",
        "units": {"status": "not_declared", "name": None},
        "extents": {"min_x": x, "min_y": y, "max_x": x + width, "max_y": y + height},
        "extents_basis": "source_viewbox",
        "xml_element_count": node_count,
    }
    status = "ok" if geometry_count else "needs_attention"
    summary = f"Inspected {geometry_count} static SVG geometry elements." if geometry_count else "The SVG contains no supported static vector geometry."
    return _envelope(status, summary, data=data, warnings=warnings)


def _safe_transform(raw: str) -> str | None:
    cursor = 0
    found = False
    for match in SVG_TRANSFORM_RE.finditer(raw):
        if raw[cursor:match.start()].strip(" ,\t\r\n"):
            return None
        args = match.group(2)
        value_count = 0
        arg_cursor = 0
        for number in SVG_NUMBER_RE.finditer(args):
            separator = args[arg_cursor:number.start()]
            if separator.strip(" ,\t\r\n") or (value_count and not separator):
                return None
            if not math.isfinite(float(number.group())):
                return None
            value_count += 1
            if value_count > 6:
                return None
            arg_cursor = number.end()
        if args[arg_cursor:].strip(" ,\t\r\n") or value_count not in SVG_TRANSFORM_ARITIES[match.group(1)]:
            return None
        cursor = match.end()
        found = True
    if not found or raw[cursor:].strip(" ,\t\r\n"):
        return None
    return raw


def _safe_svg_attr(name: str, value: str) -> str | None:
    if name in {"x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "stroke-width", "stroke-dashoffset"}:
        return value if _number(value) is not None else None
    if name in {"d"}:
        return value if len(value) <= 2_000_000 and SVG_PATH_DATA_RE.fullmatch(value) else None
    if name == "points":
        return value if len(value) <= 2_000_000 and SVG_NUMERIC_LIST_RE.fullmatch(value) else None
    if name == "transform":
        return _safe_transform(value)
    if name in {"fill", "stroke"}:
        value = value.strip()
        return value if value in {"none", "currentColor", "transparent"} or SVG_COLOR_RE.fullmatch(value) else None
    if name == "opacity":
        number = _number(value)
        return value if number is not None and 0 <= number <= 1 else None
    if name in {"fill-rule"}:
        return value if value in {"nonzero", "evenodd"} else None
    if name in {"stroke-linecap"}:
        return value if value in {"butt", "round", "square"} else None
    if name in {"stroke-linejoin"}:
        return value if value in {"miter", "round", "bevel"} else None
    if name == "stroke-dasharray":
        return value if value == "none" or SVG_NUMERIC_LIST_RE.fullmatch(value) else None
    return None


def _safe_svg_style(raw_style: str) -> tuple[dict[str, str], list[str], bool]:
    attributes: dict[str, str] = {}
    invalid: list[str] = []
    invalid_transform = False
    if len(raw_style) > 20_000:
        return attributes, ["style"], invalid_transform
    for declaration in raw_style.split(";"):
        if ":" not in declaration:
            continue
        name, value = declaration.split(":", 1)
        name = name.strip().lower()
        if name == "transform":
            invalid_transform = True
            continue
        if name not in SVG_PRESENTATION_ATTRS:
            continue
        safe_value = _safe_svg_attr(name, value.strip())
        if safe_value is None:
            invalid.append(name)
        else:
            attributes[name] = safe_value
    return attributes, invalid, invalid_transform


def _safe_svg(source: Path) -> tuple[bytes, dict[str, Any], list[dict[str, str]]]:
    root, viewbox, node_count = _read_svg(source)
    x, y, width, height = viewbox
    output_viewbox = _fit_viewbox(x, y, width, height)
    svg_root = ET.Element(
        f"{{{SVG_NS}}}svg",
        {
            "width": "1600",
            "height": "1200",
            "viewBox": " ".join(_fmt(value) for value in output_viewbox),
            "preserveAspectRatio": "xMidYMid meet",
        },
    )
    ET.SubElement(
        svg_root,
        f"{{{SVG_NS}}}rect",
        {"x": _fmt(output_viewbox[0]), "y": _fmt(output_viewbox[1]), "width": _fmt(output_viewbox[2]), "height": _fmt(output_viewbox[3]), "fill": "#ffffff", "stroke": "none"},
    )
    geometry_count = 0
    skipped: Counter[str] = Counter()
    invalid: Counter[str] = Counter()

    def copy_element(original: ET.Element, parent: ET.Element, depth: int) -> None:
        nonlocal geometry_count
        local = original.tag.split("}")[-1].lower()
        namespace = original.tag[1:].split("}", 1)[0] if original.tag.startswith("{") else ""
        if namespace not in {"", SVG_NS}:
            skipped["foreign_namespace"] += 1
            return
        if depth > MAX_SVG_DEPTH:
            skipped["over_depth"] += 1
            return
        if local not in SVG_GEOMETRY_TAGS | {"g"}:
            if local in {"svg", "title", "desc"}:
                for child in original:
                    copy_element(child, parent, depth + 1)
                return
            skipped[local] += 1
            return
        attrs: dict[str, str] = {}
        allowed = SVG_PRESENTATION_ATTRS | (SVG_GEOMETRY_ATTRS.get(local, set()))
        allowed |= {"transform"}
        inline_style: dict[str, str] = {}
        invalid_transform = False
        for key, raw_value in original.attrib.items():
            attr = key.split("}")[-1].lower()
            if attr == "style":
                style_attrs, invalid_attrs, bad_transform = _safe_svg_style(raw_value)
                inline_style.update(style_attrs)
                for invalid_attr in invalid_attrs:
                    invalid[invalid_attr] += 1
                invalid_transform |= bad_transform
                continue
            if attr not in allowed:
                continue
            value = _safe_svg_attr(attr, raw_value)
            if value is None:
                invalid[attr] += 1
                if attr == "transform":
                    invalid_transform = True
            else:
                attrs[attr] = value
        attrs.update(inline_style)
        if invalid_transform:
            skipped["invalid_transform"] += 1
            return
        required = SVG_GEOMETRY_ATTRS.get(local, set())
        if any(name not in attrs for name in required):
            if local != "g":
                skipped[f"invalid_{local}"] += 1
                return
        clone = ET.SubElement(parent, f"{{{SVG_NS}}}{local}", attrs)
        if local in SVG_GEOMETRY_TAGS:
            geometry_count += 1
        for child in original:
            copy_element(child, clone, depth + 1)

    ET.register_namespace("", SVG_NS)
    for child in root:
        copy_element(child, svg_root, 1)
    if geometry_count == 0:
        raise _attention("svg_no_supported_geometry", "The SVG contains no safe, supported vector geometry to preview.")
    warnings: list[dict[str, str]] = [{
        "code": "active_svg_content_removed",
        "message": "The preview was regenerated from static vector elements; scripts, links, images and foreign objects were removed. Only approved paint attributes are retained.",
    }]
    if skipped:
        warnings.append({
            "code": "svg_elements_omitted",
            "message": "Unsupported SVG elements were omitted: " + ", ".join(f"{name} ({count})" for name, count in sorted(skipped.items())) + ".",
        })
    if invalid:
        warnings.append({
            "code": "svg_attributes_omitted",
            "message": "Malformed or unsupported SVG attributes were omitted from the safe preview.",
        })
    report = {
        "format": "svg",
        "preview_kind": "sanitized_static_vector",
        "geometry_elements": geometry_count,
        "entity_count": geometry_count,
        "source_viewbox": {"min_x": x, "min_y": y, "width": width, "height": height},
        "extents_basis": "source_viewbox",
        "output_viewbox": {"min_x": output_viewbox[0], "min_y": output_viewbox[1], "width": output_viewbox[2], "height": output_viewbox[3]},
        "source_xml_element_count": node_count,
        "units": {"status": "not_declared", "name": None},
    }
    return ET.tostring(svg_root, encoding="utf-8", xml_declaration=True), report, warnings


def _quote(value: str) -> str:
    """Quote an XML attribute, dropping control characters XML cannot hold."""
    clean = "".join(char for char in value if char >= " " and not 0xD800 <= ord(char) <= 0xDFFF and char not in "\ufffe\uffff")
    return '"' + clean.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;") + '"'


def _fmt(value: float) -> str:
    value = float(value)
    if not math.isfinite(value):
        raise ValueError("non-finite CAD coordinate")
    return format(value, ".12g")


def _fit_viewbox(x: float, y: float, width: float, height: float, aspect: float = 4 / 3) -> tuple[float, float, float, float]:
    if width / height < aspect:
        fitted_width = height * aspect
        x -= (fitted_width - width) / 2
        width = fitted_width
    else:
        fitted_height = width / aspect
        y -= (fitted_height - height) / 2
        height = fitted_height
    return x, y, width, height


def _path_svg_data(path: Any, Command: Any) -> str:
    parts = [f"M {_fmt(path.start.x)} {_fmt(path.start.y)}"]
    commands = path.commands()
    if len(commands) > MAX_PATH_COMMANDS:
        raise ValueError("path command limit exceeded")
    for command in commands:
        if command.type == Command.LINE_TO:
            parts.append(f"L {_fmt(command.end.x)} {_fmt(command.end.y)}")
        elif command.type == Command.CURVE3_TO:
            parts.append(
                f"Q {_fmt(command.ctrl.x)} {_fmt(command.ctrl.y)} {_fmt(command.end.x)} {_fmt(command.end.y)}"
            )
        elif command.type == Command.CURVE4_TO:
            parts.append(
                "C "
                f"{_fmt(command.ctrl1.x)} {_fmt(command.ctrl1.y)} "
                f"{_fmt(command.ctrl2.x)} {_fmt(command.ctrl2.y)} "
                f"{_fmt(command.end.x)} {_fmt(command.end.y)}"
            )
        elif command.type == Command.MOVE_TO:
            parts.append(f"M {_fmt(command.end.x)} {_fmt(command.end.y)}")
    if path.is_closed:
        parts.append("Z")
    return " ".join(parts)


def _dxf_preview(path: Path, *, source_format: str = "dxf", converter: dict[str, str] | None = None) -> tuple[bytes, dict[str, Any], list[dict[str, str]]]:
    ezdxf, _bbox_module, _disassemble, _recover, _units, _path_api = _dependency()
    document = _read_dxf_document(path, ezdxf)
    return _draw_document(document, path, source_format, converter, {})


def _draw_document(document: Any, path: Path, source_format: str, converter: dict[str, str] | None, marked: dict[str, str]) -> tuple[bytes, dict[str, Any], list[dict[str, str]]]:
    """Draw a document as SVG linework. Entities whose handle is in `marked` are drawn in red and labelled with the repair."""
    _ezdxf, _bbox, _disassemble, _recover, _units, (Command, _make_path) = _dependency()
    result = _inspect_dxf(path, source_format=source_format, converter=converter, parsed_document=document)
    if result["status"] == "needs_attention" and result["data"].get("entity_count", 0) == 0:
        raise _attention("empty_drawing", "The drawing has no model-space geometry to preview.", report=result["data"], warnings=result["warnings"])
    bounds = result["data"]["extents"]
    path_data: list[str] = []
    unsupported: Counter[str] = Counter()
    drawable_bounds: list[float] | None = None
    expanded_entity_count = 0
    for entity, geometry in _linework(document):
        expanded_entity_count += 1
        if geometry is None:
            unsupported[entity.dxftype()] += 1
            continue
        box = geometry.bbox()
        current = [float(box.extmin.x), float(box.extmin.y), float(box.extmax.x), float(box.extmax.y)]
        try:
            data = _path_svg_data(geometry, Command)
        except ValueError:
            unsupported[entity.dxftype()] += 1
            continue
        if drawable_bounds is None:
            drawable_bounds = current
        else:
            drawable_bounds = [min(drawable_bounds[0], current[0]), min(drawable_bounds[1], current[1]),
                               max(drawable_bounds[2], current[2]), max(drawable_bounds[3], current[3])]
        handle = str(entity.dxf.get("handle"))
        labels = {"data-type": entity.dxftype(), "data-handle": handle, "data-layer": str(entity.dxf.get("layer", "0")), "data-repair": marked.get(handle)}
        # Path data comes last so a label can never be mistaken for geometry.
        path_data.append(" ".join(f"{name}={_quote(value)}" for name, value in labels.items() if value) + (' stroke="#d9381e" stroke-width="3"' if handle in marked else ' stroke="#17212b" stroke-width="1.25"') + f' d="{data}"')
    if not path_data:
        raise _attention(
            "no_preview_geometry",
            "The drawing contains entities this preview renderer cannot represent.",
            entity_types=dict(sorted(unsupported.items())),
        )
    if drawable_bounds is None:
        raise _attention("extents_unavailable", "No finite preview geometry bounds could be computed.")
    minimum_x, minimum_y, maximum_x, maximum_y = drawable_bounds
    width = maximum_x - minimum_x
    height = maximum_y - minimum_y
    if width < 1e-9:
        width = max(1.0, abs(minimum_x) * 1e-9)
        minimum_x -= width / 2
    if height < 1e-9:
        height = max(1.0, abs(minimum_y) * 1e-9)
        minimum_y -= height / 2
    margin = max(width, height) * 0.02
    view_x, view_y = minimum_x - margin, minimum_y - margin
    view_width, view_height = width + margin * 2, height + margin * 2
    view_x, view_y, view_width, view_height = _fit_viewbox(view_x, view_y, view_width, view_height)
    transform_y = 2 * view_y + view_height
    body = "\n".join(
        f'<path {data} fill="none" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>'
        for data in path_data
    )
    background = f'<rect x="{_fmt(view_x)}" y="{_fmt(view_y)}" width="{_fmt(view_width)}" height="{_fmt(view_height)}" fill="#ffffff"/>'
    svg = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<svg xmlns="{SVG_NS}" width="1600" height="1200" viewBox="{_fmt(view_x)} {_fmt(view_y)} {_fmt(view_width)} {_fmt(view_height)}" preserveAspectRatio="xMidYMid meet">\n'
        f'{background}\n<g transform="translate(0 {_fmt(transform_y)}) scale(1 -1)">\n{body}\n</g>\n</svg>\n'
    )
    warnings = list(result["warnings"])
    if unsupported:
        warnings.append({
            "code": "entities_omitted",
            "message": "Some entity types are not represented in the linework preview: " + ", ".join(f"{name} ({count})" for name, count in sorted(unsupported.items())) + ".",
        })
    if bounds is not None and bounds["min_z"] != bounds["max_z"]:
        warnings.append({
            "code": "xy_projection",
            "message": "The preview projects geometry onto the XY plane; non-planar 3D features are not shown as a 3D model.",
        })
    report = {
        "format": source_format,
        "preview_kind": "generated_vector_linework",
        "paths_written": len(path_data),
        "expanded_entity_count": expanded_entity_count,
        "source_extents": bounds,
        "preview_extents": {"min_x": minimum_x, "min_y": minimum_y, "max_x": maximum_x, "max_y": maximum_y},
        "viewbox": {"min_x": view_x, "min_y": view_y, "width": view_width, "height": view_height},
    }
    if converter:
        report["conversion"] = converter
    return svg.encode("utf-8"), report, warnings


def _runtime_package(runtime_dir: str | None) -> Path:
    if not runtime_dir:
        raise _attention(
            "converter_runtime_required",
            "DWG input needs the optional LibreDWG runtime. Install @mlightcad/libredwg-web@0.7.9 in a local runtime directory and pass --runtime-dir.",
            setup_command="npm install --prefix <runtime-dir> --no-save @mlightcad/libredwg-web@0.7.9",
        )
    root = Path(runtime_dir).expanduser()
    package = root / "node_modules" / "@mlightcad" / "libredwg-web"
    if not (package / "package.json").is_file():
        raise _attention(
            "converter_runtime_missing",
            "The selected runtime directory does not contain @mlightcad/libredwg-web@0.7.9.",
            setup_command="npm install --prefix <runtime-dir> --no-save @mlightcad/libredwg-web@0.7.9",
        )
    return package


def _run_dwg_bridge(source: Path, runtime_dir: str | None, output: Path) -> dict[str, str]:
    _runtime_package(runtime_dir)
    node = shutil.which("node")
    if not node:
        raise _attention("node_missing", "DWG conversion requires Node.js 20 or later; no node executable was found.")
    try:
        node_version = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=5, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise _attention("node_unavailable", "Node.js was found but its version could not be checked safely.") from exc
    version_match = re.fullmatch(r"v(\d+)(?:\.\d+){0,2}\s*", node_version.stdout)
    if node_version.returncode != 0 or version_match is None or int(version_match.group(1)) < 20:
        raise _attention("node_version_unsupported", "DWG conversion requires Node.js 20 or later.", version=node_version.stdout.strip()[:40])
    try:
        completed = subprocess.run(
            [
                node,
                str(BRIDGE),
                "--input",
                str(source),
                "--output",
                str(output),
                "--runtime-dir",
                str(Path(runtime_dir or "").expanduser().absolute()),
            ],
            capture_output=True,
            text=True,
            timeout=240,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise CadRescueError("conversion_timeout", "DWG conversion exceeded the four-minute limit.") from exc
    except OSError as exc:
        raise CadRescueError("converter_launch_failed", "The Node.js DWG converter could not be started.", details={"reason": exc.strerror or exc.__class__.__name__}) from exc
    try:
        bridge_result = json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        raise CadRescueError(
            "converter_failed",
            "The DWG converter did not return a valid result.",
            details={"exit_code": completed.returncode},
        ) from exc
    if completed.returncode != 0 or bridge_result.get("status") != "ok":
        code = str(bridge_result.get("error_code", "conversion_failed"))
        message = str(bridge_result.get("summary", "DWG could not be converted to DXF."))
        raise _attention(code, message)
    if not output.is_file() or output.stat().st_size == 0:
        raise _attention("conversion_output_missing", "The DWG converter returned without producing DXF data.")
    return {"name": "libredwg-web", "version": str(bridge_result.get("version", "0.7.9"))}


def _converted_dxf_report(source: Path, runtime_dir: str | None, operation: Callable[[Path, dict[str, str]], dict[str, Any]]) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="cad-rescue-dwg-") as directory:
        converted = Path(directory) / "converted.dxf"
        converter = _run_dwg_bridge(source, runtime_dir, converted)
        try:
            result = operation(converted, converter)
        except CadRescueError:
            raise
        result.setdefault("data", {})["source_file"] = source.name
        result["data"]["source_format"] = "dwg"
        return result


def _inspect(args: argparse.Namespace) -> dict[str, Any]:
    path = _input_path(args.input, allowed_suffixes={".dxf", ".svg", ".dwg"})
    suffix = path.suffix.lower()
    if suffix == ".svg":
        return _svg_inspection(path)
    if suffix == ".dwg":
        return _converted_dxf_report(path, args.runtime_dir, lambda converted, converter: _inspect_dxf(converted, source_format="dwg", converter=converter))
    return _inspect_dxf(path)


def _preview(args: argparse.Namespace) -> dict[str, Any]:
    path = _input_path(args.input, allowed_suffixes={".dxf", ".svg", ".dwg"})
    output = _preflight_output(Path(args.output), path)
    if path.suffix.lower() == ".svg":
        contents, data, warnings = _safe_svg(path)
    elif path.suffix.lower() == ".dwg":
        def render(converted: Path, converter: dict[str, str]) -> dict[str, Any]:
            contents, data, warnings = _dxf_preview(converted, source_format="dwg", converter=converter)
            receipt = _atomic_write(output, contents, source=path)
            data["receipt"] = receipt
            return _envelope("needs_attention" if any(w["code"] == "entities_omitted" for w in warnings) else "ok", "Created a safe generated preview from the temporary DWG-to-DXF export.", data=data, artifacts=[{"path": receipt["path"], "label": "Generated vector preview", "media_type": "image/svg+xml"}], warnings=warnings)
        return _converted_dxf_report(path, args.runtime_dir, render)
    else:
        contents, data, warnings = _dxf_preview(path)
    receipt = _atomic_write(output, contents, source=path)
    data["receipt"] = receipt
    status = "needs_attention" if any(w["code"] == "entities_omitted" for w in warnings) else "ok"
    return _envelope(
        status,
        "Created a safe vector preview from the drawing geometry.",
        data=data,
        artifacts=[{"path": receipt["path"], "label": "Generated vector preview", "media_type": "image/svg+xml"}],
        warnings=warnings,
    )


def _recover(args: argparse.Namespace) -> dict[str, Any]:
    ezdxf, _bbox_module, _disassemble, recover_module, _units, _path_api = _dependency()
    source = _input_path(args.input, allowed_suffixes={".dxf"})
    output = Path(args.output).expanduser().absolute()
    if output.resolve(strict=False) == source.resolve(strict=True):
        raise CadRescueError("same_input_output", "Choose an output path separate from the source drawing.")
    if os.path.lexists(output):
        raise CadRescueError("output_exists", "The chosen output already exists; no file was replaced.")
    preview = _preflight_output(Path(args.preview), source) if args.preview else None
    if preview == output:
        raise CadRescueError("same_input_output", "Choose different paths for the recovered drawing and its preview.")
    raw = source.read_bytes()
    try:
        ezdxf.readfile(source)
        opened_before = True
    except Exception:
        opened_before = False
    patched, repairs = _repair_tags(raw)
    try:
        document, recovery_auditor = recover_module.read(io.BytesIO(patched))
    except Exception as exc:
        raise _attention(
            "recovery_failed",
            "ezdxf could not recover a valid drawing from this DXF; no output was written.",
            reason=exc.__class__.__name__,
        ) from exc
    recovery_fixes = [_audit_item(item) for item in getattr(recovery_auditor, "fixes", [])]
    recovery_errors = [_audit_item(item) for item in getattr(recovery_auditor, "errors", [])]
    if not repairs and not recovery_fixes and not recovery_errors:
        raise _attention("nothing_to_recover", "ezdxf found no repairable DXF structure; no copy was written.")
    try:
        final_audit = document.audit()
    except Exception as exc:
        raise _attention("recovery_validation_failed", "The recovered in-memory drawing could not pass validation.", reason=exc.__class__.__name__) from exc
    remaining_errors = [_audit_item(item) for item in getattr(final_audit, "errors", [])]
    source_entities = Counter(entity.dxftype() for entity in document.modelspace())
    if remaining_errors:
        raise _attention(
            "recovery_validation_failed",
            "The recovered drawing still has unresolved audit errors; no output was written.",
            remaining_errors=remaining_errors,
        )
    if not output.parent.is_dir():
        raise _attention("output_directory_missing", "The output directory must already exist.")
    temporary_dir: str | None = None
    try:
        temporary_dir = tempfile.mkdtemp(prefix=f".{output.name}.cad-rescue-", dir=output.parent)
        candidate = Path(temporary_dir) / "recovered.dxf"
        document.saveas(candidate)
        validated = ezdxf.readfile(candidate)
        candidate_audit = validated.audit()
        if getattr(candidate_audit, "errors", []):
            raise _attention("recovery_validation_failed", "The exported recovery did not reopen cleanly; no output was written.")
        output_entities = Counter(entity.dxftype() for entity in validated.modelspace())
        if output_entities != source_entities:
            raise _attention(
                "recovery_geometry_changed",
                "The exported recovery changed model-space entity counts; no output was written.",
                before=dict(sorted(source_entities.items())),
                after=dict(sorted(output_entities.items())),
            )
        temporary = candidate
        try:
            os.link(temporary, output)
        except FileExistsError as exc:
            raise CadRescueError("output_exists", "The chosen output already exists; no file was replaced.") from exc
        except OSError as exc:
            raise CadRescueError("output_write_failed", "The recovered DXF could not be written safely.", details={"reason": exc.strerror or exc.__class__.__name__}) from exc
    finally:
        if temporary_dir is not None:
            shutil.rmtree(temporary_dir, ignore_errors=True)
    repairs.extend({"code": item["code"], "message": item["message"], "line": None, "before": None, "after": None,
                    "outcome": "dropped" if item["code"].startswith("REMOVED_") else "repaired",
                    "entity_type": item.get("entity_type"), "handle": item.get("handle"), "layer": item.get("layer")}
                   for item in [*recovery_fixes, *recovery_errors])
    for item in repairs:
        entity = document.entitydb.get(item["handle"]) if item["handle"] else None
        item["at"] = None
        if entity is not None:
            try:
                centre = _bbox_module.extents([entity], fast=False).center
                item["at"] = [round(centre.x, 6), round(centre.y, 6)]
            except Exception:
                pass  # The entity has no drawable extent; the repair is still listed.
    dropped = sum(item["outcome"] == "dropped" for item in repairs)
    receipt = {"path": str(output), "sha256": _sha256(output), "size_bytes": output.stat().st_size}
    artifacts = [{"path": receipt["path"], "label": "Recovered DXF copy", "media_type": "application/dxf"}]
    if preview:
        contents, _report, _warnings = _draw_document(document, source, "dxf", None, {item["handle"]: item["code"] for item in repairs if item["handle"] and item["at"]})
        drawn = _atomic_write(preview, contents, source=source)
        artifacts.append({"path": drawn["path"], "label": "Preview with repairs marked", "media_type": "image/svg+xml"})
    entity_total = sum(source_entities.values())
    first = repairs[0]
    contract.because("The original does not open in a strict parser." if not opened_before else "The original opens, but its audit asks for changes.", "opened_before", "Read once with ezdxf's strict reader before any repair.")
    contract.because(first["message"], "repairs[0]", f"Found at line {first['line']} of the source: {first['before']} became {first['after']}." if first["before"] else "Reported while the drawing was read; the entity and its handle are listed.")
    if dropped:
        lost = next(index for index, item in enumerate(repairs) if item["outcome"] == "dropped")
        contract.because(f"{dropped} damaged {'entity' if dropped == 1 else 'entities'} could not be saved.", f"repairs[{lost}]", repairs[lost]["message"])
    return _envelope(
        "needs_attention" if dropped else "ok",
        f"Repaired {len(repairs) - dropped} problems and kept {entity_total} entities"
        + (f"; {dropped} could not be saved." if dropped else ".") + " The source file is unchanged.",
        data={
            "source_file": source.name,
            "source_sha256": _sha256(source),
            "output_sha256": receipt["sha256"],
            "entity_count": entity_total,
            "opened_before": opened_before,
            "repairs": repairs,
            "repaired": len(repairs) - dropped,
            "dropped": dropped,
            "validation": {"reopened": True, "remaining_audit_errors": 0, "entity_counts_preserved": True},
            "receipt": receipt,
        },
        artifacts=artifacts,
        warnings=[{"code": "entities_dropped", "message": f"{dropped} damaged {'entity is' if dropped == 1 else 'entities are'} not in the recovered copy; redraw what is missing."}] if dropped else [],
    )


def _convert(args: argparse.Namespace) -> dict[str, Any]:
    source = _input_path(args.input, allowed_suffixes={".dwg"})
    output = Path(args.output).expanduser().absolute()
    if output.suffix.lower() != ".dxf":
        raise CadRescueError("output_extension", "DWG conversion output must use the .dxf extension.")
    if not output.parent.is_dir():
        raise _attention("output_directory_missing", "The output directory must already exist.")
    if output.resolve(strict=False) == source.resolve(strict=True):
        raise CadRescueError("same_input_output", "Choose an output path separate from the source drawing.")
    if os.path.lexists(output):
        raise CadRescueError("output_exists", "The chosen output already exists; no file was replaced.")
    with tempfile.TemporaryDirectory(prefix=f".{output.name}.cad-rescue-", dir=output.parent) as directory:
        candidate = Path(directory) / "converted.dxf"
        converter = _run_dwg_bridge(source, args.runtime_dir, candidate)
        ezdxf, _bbox_module, _disassemble, _recover, _units, _path_api = _dependency()
        try:
            document = ezdxf.readfile(candidate)
            validation = document.audit()
        except Exception as exc:
            raise _attention("conversion_validation_failed", "The produced DXF could not be reopened; no output was written.", reason=exc.__class__.__name__) from exc
        if getattr(validation, "errors", []):
            raise _attention("conversion_validation_failed", "The produced DXF contains audit errors; no output was written.")
        entity_count = len(document.modelspace())
        if entity_count == 0:
            raise _attention("empty_conversion", "The DWG export contains no model-space entities; no DXF was written.")
        source_hash = _sha256(source)
        try:
            os.link(candidate, output)
        except FileExistsError as exc:
            raise CadRescueError("output_exists", "The chosen output already exists; no file was replaced.") from exc
        except OSError as exc:
            raise CadRescueError("output_write_failed", "The converted DXF could not be written safely.", details={"reason": exc.strerror or exc.__class__.__name__}) from exc
    receipt = {"path": str(output), "sha256": _sha256(output), "size_bytes": output.stat().st_size}
    return _envelope(
        "ok",
        f"Converted the DWG to a DXF that ezdxf reopened with {entity_count} model-space entities.",
        data={
            "source_file": source.name,
            "source_sha256": source_hash,
            "output_sha256": receipt["sha256"],
            "entity_count": entity_count,
            "converter": converter,
            "validation": {"reopened": True, "audit_errors": 0},
            "receipt": receipt,
        },
        artifacts=[{"path": receipt["path"], "label": "Converted DXF", "media_type": "application/dxf"}],
        warnings=[{"code": "conversion_limits", "message": "LibreDWG conversion may omit unsupported DWG features; review the DXF in your CAD application before relying on it."}],
    )


def _parser() -> argparse.ArgumentParser:
    parser = contract.parser(description="Inspect and preview DXF/SVG drawings; convert DWG only with an explicit optional runtime.")
    commands = parser.add_subparsers(dest="command", required=True)
    for command, help_text in (
        ("inspect", "Report drawing geometry, units, layers, extents and diagnostics."),
        ("preview", "Create a safe generated SVG preview."),
        ("recover", "Write a validated copy when ezdxf reports real DXF repairs."),
        ("convert", "Convert DWG to DXF using the optional LibreDWG runtime."),
    ):
        subparser = commands.add_parser(command, help=help_text)
        subparser.add_argument("--input", required=True, help="One selected .dxf, .svg or .dwg file as supported by the command.")
        if command in {"preview", "recover", "convert"}:
            subparser.add_argument("--output", required=True, help="New output path; existing files are never replaced.")
        if command == "recover":
            subparser.add_argument("--preview", help="Also write an SVG of the recovered drawing with every repaired entity in red.")
        if command in {"inspect", "preview", "convert"}:
            subparser.add_argument("--runtime-dir", help="Directory whose node_modules contains @mlightcad/libredwg-web@0.7.9 (DWG only).")
        subparser.set_defaults(handler={"inspect": _inspect, "preview": _preview, "recover": _recover, "convert": _convert}[command])
    return parser


def main(argv: list[str] | None = None) -> int:
    try:
        args = _parser().parse_args(contract.begin(argv))
        result = args.handler(args)
    except CadRescueError as exc:
        result = _envelope(exc.status, exc.message, data={"error_code": exc.code, **exc.details}, warnings=exc.warnings)
    except KeyboardInterrupt:
        result = _envelope("error", "The operation was interrupted.", data={"error_code": "cancelled"})
    except Exception as exc:
        result = _envelope("error", "CAD Rescue could not complete this operation.", data={"error_code": "operation_failed", "reason": exc.__class__.__name__})
    return contract.finish(**result)


if __name__ == "__main__":
    raise SystemExit(main())
