// Written by scripts/sync_contract.py from checks/cad-rescue.mjs and checks/core.mjs. Edit those.
const TOOL = "cad-rescue";

// Reads both drawings as plain text, line pair by line pair, with no CAD library, and
// compares them entity by entity. Every entity in the damaged file must be in the
// repaired one with the same numbers, or be listed as changed or lost.
const isFloat = (code) => (code >= 10 && code <= 59) || (code >= 110 && code <= 149) || (code >= 210 && code <= 239);
// Loose on purpose: it says what a person would read in a damaged number.
const reading = (value) => { const found = /^\s*([+-]?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?)/.exec(value); return found ? Number(found[1].replace(",", ".")) : NaN; };
const group = (value) => Number(value.trim().replace(/[oO]/g, "0").replace(/[lI]/g, "1"));

function readDrawing(source) {
  const lines = source.split(/\r\n|\n|\r/), pairs = [];
  for (let index = 0; index + 1 < lines.length; index += 2) pairs.push({ code: group(lines[index]), raw: lines[index + 1], value: lines[index + 1].trim(), line: index + 1 });
  const entities = [], header = {}, tables = new Set();
  let section = "", current = null, finished = false;
  pairs.forEach((pair, index) => {
    if (pair.code === 0) {
      current = null;
      if (pair.value === "SECTION") section = pairs[index + 1]?.value ?? "";
      else if (pair.value === "ENDSEC") section = "";
      else if (pair.value === "EOF") finished = true;
      else if (section === "ENTITIES") entities.push(current = { type: pair.value, line: pair.line, numbers: [], layer: "0", handle: null, paper: false });
      else if (section === "TABLES") tables.add(pair.value);
    } else if (current) {
      if (pair.code === 5) current.handle = pair.value.toUpperCase();
      else if (pair.code === 8) current.layer = pair.value;
      else if (pair.code === 67) current.paper = pair.value === "1";
      else if (pair.code === 70 && current.type === "LWPOLYLINE") current.closed = (Number(pair.value) & 1) === 1;
      else if (isFloat(pair.code) && !(pair.code >= 210)) current.numbers.push([pair.code, reading(pair.value)]);
    } else if (section === "HEADER" && pair.code === 9) header[pair.value] = pairs[index + 1]?.value;
  });
  // Vertices and end marks belong to the entity before them.
  return { lines, finished, header, entities: entities.filter((item) => !["VERTEX", "SEQEND", "ATTRIB"].includes(item.type) && !item.paper) };
}
const numbers = (entity) => { const out = {}; for (const [code, value] of entity.numbers) (out[code] ??= []).push(value); return out; };
const defaults = { 30: 0, 31: 0, 38: 0, 39: 0, 40: 0, 41: 0, 42: 0, 43: 0, 48: 1 };
function sameShape(a, b) {
  const [left, right] = [numbers(a), numbers(b)];
  for (const code of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const [x, y] = [left[code], right[code]];
    // A writer may leave out a value equal to the format's default.
    if (!x || !y) { if ((x ?? y).some((value) => value !== defaults[code])) return false; continue; }
    if (x.length !== y.length) return false;
    if (x.some((value, index) => !(Math.abs(value - y[index]) <= 1e-9 * Math.max(1, Math.abs(value))))) return false;
  }
  return true;
}
function reach(entity) {
  const at = numbers(entity), [x, y] = [at[10] ?? [], at[20] ?? []];
  if (entity.type === "LINE" || entity.type === "POINT") return [[...x, ...(at[11] ?? [])], [...y, ...(at[21] ?? [])]];
  if (entity.type === "CIRCLE") return [[x[0] - at[40][0], x[0] + at[40][0]], [y[0] - at[40][0], y[0] + at[40][0]]];
  if (entity.type === "ARC") {
    const [from, to] = [at[50][0], at[51][0]], turn = (to - from + 360) % 360 || 360, angles = [from, to, ...[0, 90, 180, 270].filter((angle) => (angle - from + 360) % 360 <= turn)];
    return [angles.map((angle) => x[0] + at[40][0] * Math.cos(angle * Math.PI / 180)), angles.map((angle) => y[0] + at[40][0] * Math.sin(angle * Math.PI / 180))];
  }
  if (entity.type === "LWPOLYLINE" && !(at[42] ?? []).some(Boolean)) return [x, y];
  return null;
}
function tips(entity) {
  const at = numbers(entity);
  if (entity.type === "LINE") return [[at[10][0], at[20][0]], [at[11][0], at[21][0]]];
  if (entity.type === "ARC") return [at[50][0], at[51][0]].map((angle) => [at[10][0] + at[40][0] * Math.cos(angle * Math.PI / 180), at[20][0] + at[40][0] * Math.sin(angle * Math.PI / 180)]);
  if (entity.type === "LWPOLYLINE" && !entity.closed) { const ends = [0, at[10].length - 1].map((index) => [at[10][index], at[20][index]]); return Math.hypot(ends[0][0] - ends[1][0], ends[0][1] - ends[1][1]) < 1e-9 ? [] : ends; }
  return [];
}
const tally = (list) => { const out = {}; for (const item of [...list].sort()) out[item] = (out[item] ?? 0) + 1; return out; };
const UNITS = { 0: "Unitless", 1: "Inches", 2: "Feet", 4: "Millimeters", 5: "Centimeters", 6: "Meters" };
const base = (path) => String(path).split("/").at(-1);

const rules = {
  async inspect(run) {
    const bytes = await run.input(run.data.source_file);
    if (run.data.format !== "dxf") throw new Unchecked(`This checker reads DXF, not ${run.data.format}.`);
    const drawing = readDrawing(text(bytes)), { entities } = drawing;
    run.asked("source_file", "--input", "The answer names the file it read.");
    run.same("entity_count", entities.length, `The drawing holds ${entities.length} entities.`, "Counted them in the text of the file.");
    run.same("entity_types", tally(entities.map((item) => item.type)), "They are of the stated kinds.", "Counted each kind.");
    const layers = {};
    for (const name of new Set(entities.map((item) => item.layer))) { const on = entities.filter((item) => item.layer === name); layers[name] = { entities: on.length, entity_types: tally(on.map((item) => item.type)) }; }
    run.same("layers", layers, `They sit on ${Object.keys(layers).length} layers.`, "Read each entity's layer.");
    const code = Number(drawing.header.$INSUNITS ?? 0);
    run.same("units", { code, name: UNITS[code] ?? SKIP, status: code ? "declared" : "not_declared" }, code ? `The units are ${UNITS[code] ?? code}.` : "The drawing does not state its units.", "Read the header.");
    const spans = entities.map(reach);
    if (spans.length && spans.every(Boolean)) {
      const [xs, ys] = [spans.flatMap((item) => item[0]), spans.flatMap((item) => item[1])];
      const least = (list) => list.reduce((a, b) => Math.min(a, b)), most = (list) => list.reduce((a, b) => Math.max(a, b)), slack = 1e-6 * Math.max(1, most(xs) - least(xs));
      for (const [key, value] of [["min_x", least(xs)], ["max_x", most(xs)], ["min_y", least(ys)], ["max_y", most(ys)]]) run.same(`extents.${key}`, value, `The drawing's ${key.replace("_", " ")} is right.`, "Took it from the coordinates in the file.", { within: slack });
    }
    if (run.data.linework?.status === "checked") {
      const simple = entities.filter((item) => ["LINE", "ARC", "CIRCLE", "LWPOLYLINE"].includes(item.type)).length === entities.length;
      if (simple) {
        run.same("linework.paths", entities.length, "Every entity was checked as a line to cut.", "Counted them.");
        run.same("linework.closed", entities.filter((item) => item.type === "CIRCLE" || item.closed || (item.type === "LWPOLYLINE" && item.numbers[0]?.[1] === numbers(item)[10].at(-1) && numbers(item)[20][0] === numbers(item)[20].at(-1))).length, "The closed outlines are counted right.", "Read the closed flag of each.");
      }
      if (simple) {
        const span = run.data.extents, wide = Math.hypot(span.max_x - span.min_x, span.max_y - span.min_y), ends = entities.flatMap(tips);
        const alone = ends.filter((end, index) => !ends.some((other, position) => position !== index && Math.hypot(end[0] - other[0], end[1] - other[1]) <= wide * 1e-6));
        run.same("linework.loose_ends", alone.length, alone.length ? `${alone.length} line ends meet nothing.` : "Every line end meets another.", "Measured from each end to every other.");
        const close = new Set(alone.flatMap((end, index) => (alone.some((other, position) => position !== index && Math.hypot(end[0] - other[0], end[1] - other[1]) <= wide * 0.002) ? [index] : [])));
        run.test("linework.gaps.length", close.size ? run.data.linework.gaps.length > 0 && run.data.linework.gaps.length <= close.size : run.data.linework.gaps.length === 0, "No small gap was missed.", "Measured from each loose end to every other.");
        const twice = entities.filter((item, index) => entities.some((other, position) => position < index && other.type === item.type && sameShape(item, other)));
        run.test("linework.drawn_twice.length", twice.length <= run.data.linework.drawn_twice.length || twice.length === 0, "No line drawn twice was missed.", "Compared every pair of entities.");
      }
      const byHandle = new Map(entities.map((item) => [item.handle, item]));
      for (const [index, gap] of run.data.linework.gaps.entries()) {
        const touches = ([x, y]) => gap.handles.some((handle) => { const span = byHandle.get(handle) && reach(byHandle.get(handle)); return span && span[0].some((value) => Math.abs(value - x) < 1e-5) && span[1].some((value) => Math.abs(value - y) < 1e-5); });
        run.test(`linework.gaps[${index}]`, Math.abs(Math.hypot(gap.from[0] - gap.to[0], gap.from[1] - gap.to[1]) - gap.distance) < 2e-6 && gap.distance > 0 && touches(gap.from) && touches(gap.to), `Gap ${index + 1} is real.`, "Measured between the two ends in the file.");
      }
      run.data.linework.drawn_twice.forEach((pair, index) => {
        const items = pair.map((handle) => byHandle.get(handle));
        run.test(`linework.drawn_twice[${index}]`, items.every(Boolean) && items.every((item) => item.type === items[0].type), `Double line ${index + 1} is real.`, "Found both entities in the file.");
      });
    }
  },

  async recover(run) {
    const source = await run.input(run.data.source_file), listed = run.result.artifacts.find((item) => item.media_type === "application/dxf");
    const copy = listed && (await run.world.file(listed.path) ?? await run.world.file(base(listed.path)));
    if (!copy) throw new Unchecked("The repaired copy was not found, so it could not be compared with the original.");
    const hash = await sha256(copy);
    run.asked("source_file", "--input", "The answer names the file it read.");
    run.asked("receipt.path", "--output", "The copy is where it was asked to be.");
    run.same("source_sha256", await sha256(source), "The original is the file that was read, unchanged.", "Hashed it again.");
    run.same("output_sha256", hash, "The repaired copy is the one the answer describes.", "Hashed it again.");
    run.same("receipt.sha256", hash, "The receipt is for the same copy.", "Hashed it again.");
    run.same("receipt.size_bytes", copy.length, "The copy has the stated size.", "Measured it.");
    const before = readDrawing(text(source)), after = readDrawing(text(copy)), { repairs } = run.data;
    run.same("entity_count", after.entities.length, `The copy holds ${after.entities.length} entities.`, "Counted them in the text of the file.");
    run.test("validation.reopened", after.finished && run.data.validation.reopened === true, "The copy is a complete file.", "Read it to its end mark.");
    const lost = repairs.filter((item) => item.outcome === "dropped");
    run.same("repaired", repairs.length - lost.length, `${repairs.length - lost.length} problems were repaired.`, "Counted the list.");
    run.same("dropped", lost.length, `${lost.length} could not be saved.`, "Counted the list.");
    run.same("validation.entity_counts_preserved", after.entities.length === before.entities.length - lost.filter((item) => item.entity_type).length, "Nothing else went missing.", "Counted the entities in the damaged file and in the copy.");
    // Pair the two drawings in order. Whatever is not in the copy must be on the list of losses.
    const wrong = [], left = [...after.entities];
    let missing = 0;
    for (const entity of before.entities) {
      const position = left.findIndex((item) => item.type === entity.type && item.layer === entity.layer && sameShape(entity, item));
      if (position >= 0) left.splice(position, 1);
      else if (lost.some((item) => item.entity_type === entity.type && item.handle === entity.handle)) missing += 1;
      else wrong.push({ at: `${entity.type} at line ${entity.line}`, answer: "kept unchanged", found: "different or missing in the copy" });
    }
    for (const item of left) wrong.push({ at: `${item.type} ${item.handle}`, answer: "from the original", found: "not in the original" });
    run.record("entities", wrong.length === 0, "Every surviving entity has the numbers a person would read in the damaged file.", "Compared the two files coordinate by coordinate.", wrong);
    const byHandle = new Map(after.entities.map((item) => [item.handle, item]));
    let start = run.data.repairs.length;
    repairs.forEach((item, index) => {
      const where = `repairs[${index}]`, found = byHandle.get(item.handle);
      start = Math.min(start, index);
      if (item.line !== null && item.before !== null) run.test([`${where}.line`, `${where}.before`], before.lines[item.line - 1]?.trim() === item.before, `Line ${item.line} of the damaged file says "${item.before}".`, "Read that line.");
      if (item.code === "DUPLICATE_HANDLE") {
        run.test([`${where}.after`, `${where}.code`], found !== undefined && before.entities.filter((entity) => entity.handle === item.before).length > 1 && item.after === item.handle, `Handle ${item.before} was used twice, and one is now ${item.after}.`, "Looked for both in the two files.");
      } else if (["DECIMAL_COMMA", "NUMBER_WITH_SUFFIX"].includes(item.code)) {
        run.test([`${where}.after`, `${where}.code`], Number(item.after) === reading(item.before) && item.before.includes(",") === (item.code === "DECIMAL_COMMA"), `"${item.before}" means ${item.after}.`, "Read the number again.");
      } else if (item.code === "GROUP_CODE_TYPO") run.test([`${where}.after`, `${where}.code`], Number(item.after) === group(item.before) && !/^-?\d+$/.test(item.before), `Code "${item.before}" means ${item.after}.`, "Read the code again.");
      else if (item.code === "MISSING_SECTION_END") run.test([`${where}.after`, `${where}.code`], !before.finished && after.finished, "The damaged file has no end, and the copy has one.", "Read both to the last line.");
      else if (item.code === "CUT_OFF_ENTITY") run.test([`${where}.code`, `${where}.line`], before.entities.at(-1)?.line === item.line && !byHandle.has(item.handle), "The last entity in the damaged file is the one left out.", "Looked at where the text stops.");
      if (item.handle && item.outcome === "repaired") {
        run.same(`${where}.entity_type`, found?.type, `Entity ${item.handle} is a ${found?.type ?? "missing entity"}.`, "Found it in the copy.");
        run.same(`${where}.layer`, found?.layer, `It is on layer ${found?.layer}.`, "Found it in the copy.");
        const span = found && reach(found);
        if (span && item.at) run.test(`${where}.at`, item.at.length === 2 && item.at.every((value) => typeof value === "number") && span.every((list, axis) => Math.abs((list.reduce((a, b) => Math.min(a, b)) + list.reduce((a, b) => Math.max(a, b))) / 2 - item.at[axis]) < 1e-4), "It is where the answer puts it.", "Worked out its middle from the coordinates.");
      } else if (item.outcome === "dropped") {
        const gone = before.entities.find((entity) => entity.line === item.line);
        if (gone) { run.same(`${where}.entity_type`, gone.type, `What was lost is a ${gone.type}.`, "Read the damaged file."); run.same(`${where}.handle`, gone.handle, "It is named by its handle.", "Read the damaged file."); run.same(`${where}.layer`, gone.layer, "Its layer is right.", "Read the damaged file."); }
      }
      run.test(`${where}.outcome`, item.outcome === (["CUT_OFF_ENTITY"].includes(item.code) || item.code.startsWith("REMOVED_") ? "dropped" : "repaired"), "The outcome matches the kind of repair.", "Looked for the entity in the copy.");
    });
  },
};

// A checker never runs the tool or shares code with it. It reads the tool's answer and
// your file, works the answer out again its own way, and compares the two value by value.
// Every value in the answer ends up in one of three lists: holds, broken, or not checked.

const isObject = (value) => value !== null && typeof value === "object";
const text = (bytes) => new TextDecoder("utf-8", { ignoreBOM: false }).decode(bytes);
const hex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));

// Work that depends only on the file is kept, so checking an edited answer again is quick.
const kept = new WeakMap();
function once(object, key, make) {
  if (!kept.has(object)) kept.set(object, new Map());
  const store = kept.get(object);
  if (!store.has(key)) store.set(key, make());
  return store.get(key);
}

function at(root, path) {
  return path.split(/[.[\]]+/).filter(Boolean).reduce((value, key) => (isObject(value) ? value[key] : undefined), root);
}

function leaves(value, path = "", out = []) {
  if (Array.isArray(value)) {
    out.push(`${path}.length`);
    value.forEach((item, index) => leaves(item, `${path}[${index}]`, out));
  } else if (isObject(value)) {
    for (const key of Object.keys(value)) leaves(value[key], path ? `${path}.${key}` : key, out);
  } else out.push(path);
  return out;
}

const show = (value) => {
  const shown = value === undefined ? "nothing" : JSON.stringify(value);
  return shown.length > 90 ? `${shown.slice(0, 87)}...` : shown;
};

class Check {
  constructor(result, world) {
    this.result = result;
    this.data = result.data ?? {};
    this.world = world;
    this.claims = [];
    this.covered = new Map(); // leaf path -> verdict
    this.command = result.command;
  }

  // The value at `path` must equal `expected`. With `digits`, the answer must be `expected`
  // correctly rounded to that many places; with `within`, it may differ by that much.
  same(path, expected, says, how, { digits, within } = {}) {
    const wrong = [];
    const visit = (actual, wanted, where) => {
      if (Array.isArray(wanted)) {
        if (!Array.isArray(actual)) return miss(where, actual, wanted);
        mark(`${where}.length`, actual.length === wanted.length, actual.length, wanted.length);
        for (let index = 0; index < Math.max(actual.length, wanted.length); index += 1) {
          if (index < actual.length && index < wanted.length) visit(actual[index], wanted[index], `${where}[${index}]`);
          else if (index < actual.length) leaves(actual[index], `${where}[${index}]`).forEach((leaf) => this.covered.set(leaf, false));
        }
      } else if (isObject(wanted)) {
        if (!isObject(actual) || Array.isArray(actual)) return miss(where, actual, wanted);
        for (const key of new Set([...Object.keys(wanted), ...Object.keys(actual)])) {
          const next = where ? `${where}.${key}` : key;
          if (!(key in wanted)) leaves(actual[key], next).forEach((leaf) => mark(leaf, false, at(this.data, leaf), undefined));
          else if (wanted[key] !== SKIP) visit(actual[key], wanted[key], next);
        }
      } else mark(where, equal(actual, wanted), actual, wanted);
    };
    const equal = (actual, wanted) => {
      if (typeof wanted !== "number" || typeof actual !== "number") return Object.is(actual, wanted) || (actual === 0 && wanted === 0);
      const slack = within ?? (digits === undefined ? 0 : 0.5 * 10 ** -digits);
      return Math.abs(actual - wanted) <= slack * (1 + 1e-9) + Math.abs(wanted) * 1e-13;
    };
    const mark = (where, ok, actual, wanted) => {
      this.covered.set(where, ok && this.covered.get(where) !== false);
      if (!ok) wrong.push({ at: where, answer: actual ?? null, found: wanted ?? null });
    };
    const miss = (where, actual, wanted) => {
      leaves(actual ?? null, where).forEach((leaf) => this.covered.set(leaf, false));
      wrong.push({ at: where, answer: actual ?? null, found: wanted });
    };
    visit(at(this.data, path), expected, path);
    return this.record(path, wrong.length === 0, says, how, wrong);
  }

  // A direct test of one or more values, for claims that are easier to test than to recompute.
  test(paths, ok, says, how, wrong = []) {
    const list = [paths].flat();
    for (const path of list) {
      const value = at(this.data, path);
      for (const leaf of leaves(value === undefined ? null : value, path)) this.covered.set(leaf, ok && this.covered.get(leaf) !== false);
    }
    return this.record(list[0], ok, says, how, wrong.length || ok ? wrong : [{ at: list[0], answer: at(this.data, list[0]) ?? null, found: null }]);
  }

  record(path, ok, says, how, wrong) {
    this.claims.push({ says, how, at: path, verdict: ok ? "holds" : "broken", wrong: wrong.slice(0, 5), wrong_count: wrong.length });
    return ok;
  }

  // The answer must be about these exact bytes.
  async input(name) {
    const listed = (this.result.provenance?.inputs ?? []).filter((item) => !name || item.name === name);
    const record = listed[0];
    if (!record) {
      this.record("provenance.inputs", false, "The answer names the file it read.", "Looked it up in the answer's own list of inputs.", [{ at: "provenance.inputs", answer: null, found: name ?? null }]);
      throw new Unchecked("The answer does not say which file it read.");
    }
    const bytes = await this.world.file(record.name);
    if (!bytes) throw new Unchecked(`${record.name} was not found, so nothing about it could be checked.`);
    const found = { bytes: bytes.length, sha256: await sha256(bytes) };
    const ok = found.sha256 === record.sha256 && found.bytes === record.bytes;
    this.record("provenance.inputs", ok, `The answer is about this ${record.name}.`, "Hashed the file again.",
      ok ? [] : [{ at: "provenance.inputs", answer: record.sha256, found: found.sha256 }]);
    return bytes;
  }

  // The value must be the option that was asked for on the command line.
  asked(path, option, says) {
    const list = this.result.provenance?.arguments ?? [], value = option === null ? list[1] : list[list.indexOf(option) + 1];
    const base = (item) => String(item).split("/").at(-1), told = at(this.data, path);
    return this.test(path, typeof told === "string" && base(told) === base(value), says, "Read it from the command.");
  }

  // Every number in a sentence must be a number in the checked answer, as printed.
  sentence(where, sentence) {
    const wrong = this.trace(sentence).filter((item) => item.at === null).map((item) => ({ at: where, answer: item.text, found: null }));
    return this.record(where, wrong.length === 0, `Every number in "${sentence.length > 80 ? `${sentence.slice(0, 77)}...` : sentence}" is in the answer.`,
      "Matched each printed number to a value in the data, allowing only for rounding.", wrong);
  }

  // Finds where in the answer each number of a sentence comes from. When several values
  // would do, it takes the one whose name shares most words with the sentence.
  trace(sentence) {
    const words = new Set((sentence.toLowerCase().match(/[a-z]{3,}/g) ?? []).map(stem));
    const score = (path) => (path.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((word) => words.has(stem(word))).length - path.length / 1000;
    return numbersIn(sentence).map((item) => {
      const from = this.numbers().filter((known) => fits(item, known.value)).map((known) => known.path);
      return { text: item.text, index: item.index, at: from.length ? from.reduce((a, b) => (score(b) > score(a) ? b : a)) : null };
    });
  }

  numbers() {
    if (this.known) return this.known;
    const known = [];
    const add = (value, path) => {
      if (typeof value === "number") known.push({ value, path });
      else if (typeof value === "string" && value.length < 400) known.push(...numbersIn(value).map((item) => ({ value: item.value, path })));
      else if (Array.isArray(value)) {
        known.push({ value: value.length, path });
        if (value.length <= 60) value.forEach((item, index) => add(item, `${path}[${index}]`)); // A long series would match almost any number.
      } else if (isObject(value)) for (const key of Object.keys(value)) add(value[key], path ? `${path}.${key}` : key);
    };
    add(this.data, "");
    add(this.result.provenance?.inputs, "inputs");
    this.known = known;
    return known;
  }

  finish(extra = {}) {
    const all = leaves(this.data);
    const unchecked = all.filter((leaf) => !this.covered.has(leaf));
    const broken = this.claims.filter((claim) => claim.verdict === "broken").length;
    return {
      checker_version: 1, tool: this.result.tool, command: this.command,
      verdict: broken ? "broken" : this.claims.length ? "holds" : "not_checked",
      claims: this.claims, values: all.length, values_checked: all.length - unchecked.length,
      not_checked: [...new Set(unchecked.map((leaf) => leaf.replace(/\[\d+\]/g, "[]")))], ...extra,
    };
  }
}

const stem = (word) => word.replace(/(?:ies|es|s|ed|ing)$/, "").slice(0, 6);
class Unchecked extends Error {}
const SKIP = Symbol("not part of this comparison");

const NUMBER = /(?<![\w.])[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w])|(?<![\w.])[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
function numbersIn(sentence) {
  return [...sentence.matchAll(NUMBER)].map((match) => {
    const plain = match[0].replace(/,/g, "");
    const percent = /^\s?(?:%|percent)/.test(sentence.slice(match.index + match[0].length));
    return { text: match[0], index: match.index, value: Number(plain), percent, digits: (plain.split(".")[1] ?? "").replace(/e.*/i, "").length };
  });
}
function fits(item, value) {
  const wanted = item.percent ? [value, value * 100] : [value];
  const slack = 0.5 * 10 ** -item.digits * (1 + 1e-9);
  // "-1.0" and "1.0 lower" are both fair ways to print a difference.
  return wanted.some((candidate) => Math.abs(Math.abs(item.value) - Math.abs(candidate)) <= (item.text.includes("e") ? 0 : slack) && (item.digits > 0 || Number.isInteger(candidate) || Math.abs(candidate) >= 1));
}

export async function check(result, world, { says } = {}) {
  const run = new Check(result, world);
  let note = null;
  if (result.schema_version !== 2 || result.tool !== TOOL) return { ...run.finish(), verdict: "not_checked", note: `This is not a ${TOOL} answer.` };
  const code = { ok: 0, needs_attention: 3 }[result.status];
  if (code === undefined) return { ...run.finish(), verdict: "not_checked", note: "The tool reported an error, so there is no answer to check." };
  run.record("exit_code", result.exit_code === code, "The exit code matches the status.", "Compared the two.", result.exit_code === code ? [] : [{ at: "exit_code", answer: result.exit_code, found: code }]);
  try {
    if (!rules[result.command]) throw new Unchecked(`There is no checker for the ${result.command} command.`);
    await rules[result.command](run);
    run.sentence("summary", result.summary);
    (result.explain ?? []).forEach((reason, index) => {
      const value = at(result.data, reason.at);
      if (value === undefined) run.record(`explain[${index}]`, false, "Each reason points at a value in the answer.", "Followed the path.", [{ at: reason.at, answer: null, found: null }]);
      else run.sentence(`explain[${index}]`, reason.claim);
    });
  } catch (error) {
    if (error instanceof Unchecked) note = error.message;
    else if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) {
      // The answer has the wrong shape for this command. That is a wrong answer, not a crash.
      run.record("data", false, "The answer has the shape this command returns.", "Read it.", [{ at: "data", answer: String(error.message), found: null }]);
    } else throw error;
  }
  const report = run.finish(note ? { note } : {});
  if (note && report.verdict === "holds") report.verdict = "not_checked";
  if (says !== undefined) {
    report.said = run.trace(says);
    if (report.verdict === "holds" && report.said.some((item) => item.at === null)) report.verdict = "broken";
  }
  return report;
}

// Says which value in the answer each number of a sentence comes from.
export const trace = (result, sentence) => new Check(result, null).trace(sentence);

// Run from a terminal: node check.mjs answer.json [--in DIR] [--says TEXT] [--json]
if (typeof process !== "undefined" && process.argv?.[1] && import.meta.url.startsWith("file:")) {
  const [{ readFile, readdir, realpath }, { basename, join, resolve }, { fileURLToPath }] = await Promise.all([import("node:fs/promises"), import("node:path"), import("node:url")]);
  if (await realpath(process.argv[1]).catch(() => "") === await realpath(fileURLToPath(import.meta.url))) {
    const args = process.argv.slice(2);
    const take = (name) => { const index = args.indexOf(name); return index < 0 ? undefined : args.splice(index, 2)[1]; };
    const [dir, says] = [take("--in") ?? ".", take("--says")];
    const asJson = args.includes("--json");
    const target = args.find((value) => !value.startsWith("--"));
    if (!target) {
      console.error(`usage: node check.mjs answer.json [--in DIR] [--says "what the agent told you"] [--json]\n\nChecks an answer saved from ${TOOL} --json against the files it read. Use - to read standard input.\nExit codes: 0 every checked value holds, 3 something is wrong, 1 could not check.`);
      process.exit(2);
    }
    const read = async (path) => { try { return new Uint8Array(await readFile(path)); } catch { return null; } };
    let result;
    try {
      const parts = [];
      if (target === "-") for await (const part of process.stdin) parts.push(part);
      const raw = target === "-" ? Buffer.concat(parts) : await readFile(target);
      result = JSON.parse(raw.toString("utf8"));
    } catch (error) {
      console.error(`Could not read the answer: ${error.message}`);
      process.exit(1);
    }
    const named = (result.provenance?.arguments ?? []).filter((value) => typeof value === "string" && !value.startsWith("--"));
    const world = {
      async file(name) {
        const paths = [name, join(dir, name), ...named.filter((value) => basename(value) === name || basename(value) === basename(name)).flatMap((value) => [value, join(dir, value)]),
          ...named.flatMap((value) => [join(value, name), join(value, "..", name), join(dir, value, name)])];
        for (const path of paths) { const bytes = await read(resolve(path)); if (bytes) return bytes; }
        return null;
      },
      async list(path) { try { return (await readdir(path, { withFileTypes: true })).filter((item) => item.isFile()).map((item) => item.name); } catch { return null; } },
      async get(url) {
        const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
        return { status: response.status, url: response.url, bytes: new Uint8Array(await response.arrayBuffer()) };
      },
    };
    const report = await check(result, world, { says });
    if (asJson) console.log(JSON.stringify(report));
    else {
      console.log(`${{ holds: "holds", broken: "BROKEN", not_checked: "not checked" }[report.verdict]}: ${report.values_checked} of ${report.values} values in this ${report.tool} answer were worked out again.`);
      if (report.note) console.log(`  ${report.note}`);
      for (const claim of report.claims) {
        console.log(`  ${claim.verdict === "holds" ? "ok " : "BAD"} ${claim.says}`);
        for (const item of claim.wrong) console.log(`        ${item.at}: the answer says ${show(item.answer)}, the file says ${show(item.found)}`);
      }
      for (const item of report.said ?? []) console.log(item.at === null ? `  BAD ${item.text} is not in the answer` : `  ok  ${item.text} is ${item.at}`);
      if (report.not_checked.length) console.log(`  not checked: ${report.not_checked.join(", ")}`);
    }
    process.exit({ holds: 0, broken: 3, not_checked: 1 }[report.verdict]);
  }
}
