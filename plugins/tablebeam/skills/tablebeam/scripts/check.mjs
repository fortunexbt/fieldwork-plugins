// Written by scripts/sync_contract.py from checks/tablebeam.mjs and checks/core.mjs. Edit those.
const TOOL = "tablebeam";

// Reads CSV one character at a time and does arithmetic on whole numbers, so it shares
// neither the parser nor the decimal library the tool uses.
function readCsv(source, delimiter) {
  const rows = [];
  let row = [], cell = "", quoted = false, wasQuoted = false, line = 1, start = 1;
  const endRow = () => { if (row.length || cell !== "" || wasQuoted) { row.push(cell); rows.push({ cells: row, from: start, to: line }); } row = []; cell = ""; wasQuoted = false; };
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; } else if (char === '"') quoted = false;
      else { cell += char; if (char === "\n" || (char === "\r" && source[index + 1] !== "\n")) line += 1; }
    } else if (char === '"' && cell === "") { quoted = true; wasQuoted = true; } else if (char === delimiter) { row.push(cell); cell = ""; wasQuoted = false; if (row.length === 1 && row[0] === "") wasQuoted = true; } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      endRow(); line += 1; start = line;
    } else cell += char;
  }
  endRow();
  return rows;
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const ten = (power) => 10n ** BigInt(power);
function fraction(raw) {
  const [mantissa, exponent = "0"] = raw.trim().toLowerCase().split("e");
  const [whole, part = ""] = mantissa.replace("+", "").split(".");
  const power = Number(exponent) - part.length;
  const units = BigInt((whole + part).replace(/^(-?)$/, "$10"));
  return power >= 0 ? [units * ten(power), 1n] : [units, ten(-power)];
}
const plus = ([a, b], [c, d]) => (b === d ? [a + c, b] : [a * d + c * b, b * d]);
const less = ([a, b], [c, d]) => a * d < c * b;
const same = ([a, b], [c, d]) => a * d === c * b;
const magnitude = (value) => (value < 0n ? -value : value);
const reduced = ([a, b]) => { let [x, y] = [magnitude(a), b]; while (y) [x, y] = [y, x % y]; return x ? [a / x, b / x] : [0n, 1n]; };

// Is `printed` this fraction, correctly rounded to `digits` significant digits (or exact)?
function rounds(printed, value, digits) {
  if (!DECIMAL.test(printed)) return false;
  const shown = fraction(printed);
  if (same(shown, value)) return true;
  const [mantissa, exponent = "0"] = printed.toLowerCase().split("e");
  const places = (mantissa.split(".")[1] ?? "").length - Number(exponent);
  if (mantissa.replace(/^[-+]?[0.]*/, "").replace(".", "").length !== digits && !mantissa.endsWith("0") && mantissa.replace(/^[-+]?[0.]*/, "").replace(".", "").length > digits) return false;
  if (mantissa.replace(/^[-+]?[0.]*/, "").replace(".", "").length < digits - 6) return false;
  const gap = [magnitude(shown[0] * value[1] - value[0] * shown[1]), shown[1] * value[1]];
  const half = places >= 0 ? [1n, 2n * ten(places)] : [ten(-places), 2n];
  return !less(half, gap);
}
function doubleFraction(value) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const power = Number((bits >> 52n) & 2047n);
  const units = (bits & ((1n << 52n) - 1n)) | (power ? 1n << 52n : 0n);
  const shift = BigInt((power || 1) - 1075);
  const signed = bits >> 63n ? -units : units;
  return shift >= 0n ? [signed << shift, 1n] : [signed, 1n << -shift];
}

function ranges(pairs) {
  const out = [];
  for (const [from, to] of pairs) {
    if (out.length && from <= out.at(-1)[1] + 1) out.at(-1)[1] = Math.max(out.at(-1)[1], to);
    else out.push([from, to]);
  }
  return { ranges: out.slice(0, 100), range_count: out.length, ranges_truncated: out.length > 100 };
}

function argument(run, name) {
  const list = run.result.provenance?.arguments ?? [];
  const joined = list.find((item) => item.startsWith(`${name}=`));
  return joined ? joined.slice(name.length + 1) : list.includes(name) ? list[list.indexOf(name) + 1] : undefined;
}

async function load(run) {
  const bytes = await run.input(run.data.source?.filename);
  const encoding = (argument(run, "--encoding") ?? "utf-8").replace("utf-8-sig", "utf-8");
  let source;
  try { source = new TextDecoder(encoding).decode(bytes); } catch { throw new Unchecked(`This checker cannot read ${encoding}.`); }
  const asked = argument(run, "--delimiter")?.replace(/^(?:tab|TAB|\\t)$/, "\t");
  const wanted = run.data.delimiter ?? asked;
  // Without a stated delimiter, take the one that splits the header the most ways.
  const best = [",", ";", "\t", "|"].map((mark) => [readCsv(source.slice(0, 20_000), mark)[0]?.cells.length ?? 0, mark]).sort((a, b) => b[0] - a[0])[0][1];
  const rows = readCsv(source, wanted ?? best);
  const headers = rows.shift()?.cells ?? [];
  return { headers, best, asked, rows: rows.map((row, index) => ({ id: index + 1, from: row.from, to: row.to, cells: headers.map((_, column) => row.cells[column] ?? null), extra: row.cells.slice(headers.length) })) };
}

const empty = (cell) => cell === null || cell === "";
const fold = (value) => value.toLowerCase().replaceAll("ß", "ss");
const passes = {
  eq: (a, b) => a === b, ne: (a, b) => a !== b, contains: (a, b) => fold(a).includes(fold(b)), starts_with: (a, b) => fold(a).startsWith(fold(b)), ends_with: (a, b) => fold(a).endsWith(fold(b)),
  gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b,
};
function keep(cell, filter) {
  if (filter.op === "is_null") return empty(cell);
  if (empty(cell)) return false;
  if (filter.op === "is_not_null") return true;
  if (filter.type !== "decimal") return passes[filter.op](cell, filter.value);
  const [a, b] = [fraction(cell), fraction(filter.value)];
  return passes[filter.op](less(a, b) ? -1 : same(a, b) ? 0 : 1, 0);
}

const rules = {
  async query(run) {
    const { headers, rows } = await load(run);
    const { query } = run.data;
    const filters = query.where ?? [], groupBy = query.group_by ?? [], aggregate = query.aggregate;
    for (const name of [...filters.map((item) => item.column), ...groupBy, aggregate?.column].filter((name) => name !== undefined)) {
      if (!headers.includes(name)) return run.record("query", false, "The query names real columns.", "Looked for each name in the header.", [{ at: "query", answer: name, found: null }]);
    }
    run.test("query", true, "The query names real columns.", "Looked for each name in the header.");
    run.same("source.filename", run.result.provenance.inputs[0].name, "The answer names the file it read.", "Compared it with the listed input.");
    const column = (name) => headers.indexOf(name);
    const matched = rows.filter((row) => filters.every((filter) => keep(row.cells[column(filter.column)], filter)));
    const cover = (list) => ({ matched_row_count: list.length, row_id_ranges: ranges(list.map((row) => [row.id, row.id])), source_line_ranges: ranges(list.map((row) => [row.from, row.to])) });
    run.same("matched_row_count", matched.length, `${matched.length} of ${rows.length} rows pass the filters.`, "Split the file character by character and tested every row.");
    run.same("source_coverage", cover(matched), "The listed rows and lines are the ones that pass.", "Rebuilt the ranges from the rows found here.");
    if (!aggregate) {
      const shown = matched.slice(0, 50).map((row) => ({ row_id: row.id, line_start: row.from, line_end: row.to, values: Object.fromEntries(headers.map((name, index) => [name, row.cells[index]])), extra_cells: row.extra }));
      run.same("result_rows", shown, "Every returned cell matches the file.", "Compared cell by cell.");
      run.same("preview", { kind: "rows", limit: 50, returned: shown.length, total: matched.length, truncated: matched.length > 50 }, "The preview says how much it left out.", "Counted.");
      return undefined;
    }
    const groups = new Map();
    for (const row of matched) {
      const key = groupBy.map((name) => (empty(row.cells[column(name)]) ? null : row.cells[column(name)]));
      const id = JSON.stringify(key);
      if (!groups.has(id)) groups.set(id, { key, rows: [] });
      groups.get(id).rows.push(row);
    }
    if (!groupBy.length && !groups.size) groups.set("[]", { key: [], rows: [] });
    run.same("aggregate", { op: aggregate.op, column: aggregate.column ?? null, group_by: groupBy }, "The answer describes the calculation that was asked for.", "Compared it with the query.");
    run.same("result_group_count", groups.size, `There are ${groups.size} groups.`, "Grouped the rows again.");
    const visible = [...groups.values()].slice(0, 50);
    run.same("preview", { kind: "groups", limit: 50, returned: visible.length, total: groups.size, truncated: groups.size > 50 }, "The preview says how much it left out.", "Counted.");
    run.same("result_rows.length", visible.length, "Every group is listed.", "Counted.");
    visible.forEach((group, index) => {
      const name = group.key.map((part) => part ?? "(empty)").join(", ") || "all rows";
      const where = `result_rows[${index}]`;
      const cells = aggregate.column === undefined ? [] : group.rows.map((row) => row.cells[column(aggregate.column)]);
      const present = cells.filter((cell) => !empty(cell));
      const count = aggregate.op === "count" ? group.rows.length : present.length;
      run.same(`${where}.group`, Object.fromEntries(groupBy.map((part, position) => [part, group.key[position]])), `Group ${index + 1} is ${name}.`, "Groups come in the order they first appear.");
      run.same(`${where}.rows`, group.rows.length, `${name} has ${group.rows.length} rows.`, "Counted.");
      run.same(`${where}.value_count`, count, `${count} cells went into ${name}.`, "Counted the cells that are not empty.");
      run.same(`${where}.missing_count`, aggregate.op === "count" ? 0 : cells.length - present.length, `${name} left out the empty cells.`, "Counted.");
      run.same(`${where}.source_row_coverage`, { row_count: group.rows.length, ...ranges(group.rows.map((row) => [row.id, row.id])) }, `The rows listed for ${name} are the right ones.`, "Rebuilt the ranges.");
      const answer = run.data.result_rows[index]?.value;
      const how = "Added the digits as whole numbers and compared fractions, with no rounding.";
      if (["count", "count_non_missing"].includes(aggregate.op)) return run.same(`${where}.value`, count, `The count for ${name} is right.`, "Counted.");
      if (!present.length) return run.same(`${where}.value`, null, `${name} has nothing to add up.`, "Every cell is empty.");
      if (present.some((cell) => !DECIMAL.test(cell.trim()))) return run.test(`${where}.value`, false, `The ${aggregate.op} for ${name} is right.`, "A cell is not a number, so there is no answer.");
      const numbers = present.map(fraction);
      if (aggregate.op === "min" || aggregate.op === "max") {
        const ok = present.includes(answer) && numbers.every((number) => (aggregate.op === "min" ? !less(number, fraction(answer)) : !less(fraction(answer), number)));
        return run.test(`${where}.value`, ok, `No cell in ${name} is ${aggregate.op === "min" ? "below" : "above"} the answer.`, "Compared the answer with every cell.");
      }
      let total = numbers.reduce(plus, [0n, 1n]);
      if (aggregate.op === "sum") run.test(`${where}.value`, typeof answer === "string" && DECIMAL.test(answer) && same(fraction(answer), total) && !/^[+]|^-?0\d/.test(answer), `The sum for ${name} is right.`, how);
      else {
        if (aggregate.op === "median") {
          // The median has as many cells on one side as on the other. Sorting is the plainest way to see it.
          const sorted = [...numbers].sort((a, b) => (less(a, b) ? -1 : less(b, a) ? 1 : 0));
          const middle = sorted.slice(Math.floor((sorted.length - 1) / 2), Math.floor(sorted.length / 2) + 1);
          total = middle.reduce(plus, [0n, 1n]);
          total = [total[0], total[1] * BigInt(middle.length)];
        } else total = [total[0], total[1] * BigInt(numbers.length)];
        const [top, bottom] = reduced(total);
        run.same(`${where}.value.exact`, `${top}/${bottom}`, `The exact ${aggregate.op} for ${name} is ${top}/${bottom}.`, how);
        run.test(`${where}.value.decimal`, typeof answer?.decimal === "string" && rounds(answer.decimal, total, 34), `The printed ${aggregate.op} for ${name} is that fraction, rounded once.`, "Multiplied it back out.");
      }
      const float = run.data.result_rows[index]?.float_check;
      if (["sum", "avg"].includes(aggregate.op) && present.length && !float) run.test(`${where}.float_check`, present.some((cell) => !Number.isFinite(Number(cell))), `The answer shows what floats would give for ${name}.`, "Looked for it.");
      if (float && ["sum", "avg"].includes(aggregate.op)) {
        let sum = 0;
        for (const cell of present) sum += Number(cell);
        if (aggregate.op === "avg") sum /= present.length;
        const [a, b] = doubleFraction(sum);
        const drift = reduced([a * total[1] - total[0] * b, b * total[1]]);
        run.test(`${where}.float_check.float`, float.float.replace(/\.0$/, "") === String(sum), `Ordinary floats give ${sum} for ${name}.`, "Added the cells left to right in this program's own floats.");
        run.test(`${where}.float_check.drift`, rounds(float.drift, drift, 6), `The float error for ${name} is as stated.`, "Subtracted the two exactly.");
      } else if (float) run.same(`${where}.float_check`, null, "Only a sum or an average has a float comparison.", "Read the operation.");
      return undefined;
    });
    return undefined;
  },

  async profile(run) {
    const { headers, rows, best, asked } = await load(run);
    run.same("source.filename", run.result.provenance.inputs[0].name, "The answer names the file it read.", "Compared it with the listed input.");
    run.same("delimiter", asked ?? best, "Cells are split on the right character.", "Tried each common delimiter on the header.");
    run.same("profile.row_count", rows.length, `There are ${rows.length} rows.`, "Split the file character by character.");
    run.same("profile.column_count", headers.length, `There are ${headers.length} columns.`, "Counted the header.");
    const shown = Math.min(headers.length, 100);
    run.same("profile.preview", { kind: "columns", limit: 100, returned: shown, total: headers.length, truncated: shown < headers.length }, "The preview says how much it left out.", "Counted.");
    run.same("profile.columns.length", shown, "Every column is listed.", "Counted.");
    headers.slice(0, 100).forEach((name, index) => {
      const cells = rows.map((row) => row.cells[index]);
      const present = cells.filter((cell) => !empty(cell));
      const blocked = present.filter((cell) => !DECIMAL.test(cell.trim()));
      const distinct = [...new Set(present)];
      const kind = present.length === 0 ? "empty" : blocked.length ? "text" : undefined;
      const spellings = [...new Set(blocked)].map((value) => ({ value: value.slice(0, 200), count: blocked.filter((cell) => cell === value).length, first_row_id: cells.indexOf(value) + 1, looks_like: /^[+-]?\d{1,3}(?:[,\u00a0' ]\d{3})+(?:\.\d+)?$/.test(value.trim()) ? "grouped_number" : "marker_or_text" }));
      const numeric = present.length - blocked.length;
      const almost = kind === "text" && spellings.length <= 8 && numeric >= blocked.length ? { numeric_cells: numeric, blocking_cells: blocked.length, values: spellings.sort((a, b) => b.count - a.count) } : null;
      run.same(`profile.columns[${index}]`, {
        index, name, almost_numeric: almost, inferred_type: kind ?? SKIP, numeric_candidate: kind === undefined, type_confidence: kind ? "none" : SKIP,
        non_missing_count: present.length, missing_count: cells.length - present.length,
        sample_values: distinct.slice(0, 5).map((value) => (value.length > 200 ? `${value.slice(0, 200)}…` : value)), sample_value_character_counts: distinct.slice(0, 5).map((value) => value.length), sample_values_truncated: distinct.slice(0, 5).some((value) => value.length > 200),
      }, `Column ${name || index + 1} is described correctly.`, "Read every cell in it.");
      if (kind === undefined) run.test(`profile.columns[${index}].inferred_type`, ["numeric_candidate", "ambiguous_numeric", "identifier_like"].includes(run.data.profile.columns[index].inferred_type), `Column ${name} holds only numbers.`, "Read every cell in it.");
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
