// Written by scripts/sync_contract.py from checks/safe-tidy.mjs and checks/core.mjs. Edit those.
const TOOL = "safe-tidy";

// Hashes the files that are in the folder now. An undo is only right if every file is back
// where it was with the same bytes, so that is what gets tested.
const SUFFIX = [/ - Copy( \(\d+\))?$/i, / copy( \d+)?$/i, / ?\(\d+\)$/, / [2-9]$/];
function plainName(name) {
  const dot = name.lastIndexOf("."), split = dot > 0 ? dot : name.length;
  const stem = name.slice(0, split), rule = SUFFIX.find((item) => item.test(stem));
  return (rule ? stem.replace(rule, "") || stem : stem) + name.slice(split);
}
const folder = (name) => { const dot = name.lastIndexOf("."); return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "no-extension"; };
const join = (root, name) => `${root}/${name}`;
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
const sealed = async (value, field) => { const { [field]: _, ...rest } = value; return sha256(new TextEncoder().encode(canonical(rest))); };
const base = (path) => String(path).split("/").at(-1);

async function document(run, path, label) {
  const bytes = await run.world.file(path) ?? await run.world.file(base(path));
  if (!bytes) throw new Unchecked(`The ${label} ${base(path)} was not found.`);
  return JSON.parse(text(bytes));
}
async function verifyMoves(run, moves, root, place) {
  const wrong = [];
  for (const move of moves) {
    const [here, gone] = place === "destination" ? [move.destination, move.source] : [move.source, move.destination];
    const bytes = await run.world.file(join(root, here));
    if (!bytes) wrong.push({ at: here, answer: "a file", found: null });
    else if (bytes.length !== move.size_bytes || await sha256(bytes) !== move.sha256) wrong.push({ at: here, answer: move.sha256, found: await sha256(bytes) });
    if (await run.world.file(join(root, gone))) wrong.push({ at: gone, answer: null, found: "a file" });
  }
  return wrong;
}

const rules = {
  async inventory(run) {
    const { root } = run.data;
    run.asked("root", "--root", "It looked in the folder that was asked for.");
    const names = await run.world.list(root);
    if (!names) throw new Unchecked("The folder was not found, so its files could not be hashed again.");
    const found = [];
    for (const name of names.filter((item) => !item.startsWith(".")).sort((a, b) => (a < b ? -1 : 1))) {
      const bytes = await run.world.file(join(root, name));
      found.push({ path: name, size_bytes: bytes.length, sha256: await sha256(bytes), file_id: SKIP });
    }
    const skipped = new Set(run.data.skipped.map((item) => item.path)), files = found.filter((file) => !skipped.has(file.path));
    run.same("files", files, `All ${files.length} files hash to the stated values.`, "Read and hashed each one.");
    run.same("files_scanned", files.length, "No file was left out.", "Counted them.");
    run.same("bytes_hashed", files.reduce((sum, file) => sum + file.size_bytes, 0), "The byte total is right.", "Added the sizes.");
    const by = (key) => { const groups = new Map(); for (const file of files) groups.set(key(file), [...(groups.get(key(file)) ?? []), file]); return [...groups.values()]; };
    const inode = new Map(run.data.files.map((file) => [file.path, `${file.file_id.device}:${file.file_id.inode}`]));
    const groups = by((file) => file.sha256).filter((group) => group.length > 1).sort((a, b) => (a[0].sha256 < b[0].sha256 ? -1 : 1)).map((group) => {
      const paths = group.map((file) => file.path), rank = (path) => [path === plainName(path) ? 0 : 1, path.length];
      return { sha256: group[0].sha256, size_bytes: group[0].size_bytes, paths, suggested_keep: [...paths].sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1] || (a < b ? -1 : 1))[0], reclaimable_bytes: group[0].size_bytes * (new Set(paths.map((path) => inode.get(path))).size - 1) };
    });
    run.same("duplicate_groups", groups, `There are ${groups.length} groups of identical files.`, "Grouped the new hashes.");
    run.same("reclaimable_bytes", groups.reduce((sum, group) => sum + group.reclaimable_bytes, 0), "The space the copies take is right.", "Added it up.");
    const families = by((file) => plainName(file.path).toLowerCase()).map((group) => {
      const versions = new Map();
      for (const file of group) versions.set(file.sha256, [...(versions.get(file.sha256) ?? []), file]);
      return { name: plainName(group[0].path), versions: [...versions.values()].map((same) => ({ sha256: same[0].sha256, size_bytes: same[0].size_bytes, paths: same.map((file) => file.path) })) };
    }).filter((family) => family.versions.length > 1).sort((a, b) => (a.name < b.name ? -1 : 1));
    run.same("copy_families", families, families.length ? `${families.length} sets of look-alike names hold different files.` : "No look-alike names hold different files.", "Compared names without their copy suffix, then their hashes.");
  },

  async plan(run) {
    run.asked("root", "--root", "It looked in the folder that was asked for.");
    const { root, moves } = run.data, args = run.result.provenance.arguments;
    const written = await document(run, args[args.indexOf("--output") + 1], "plan");
    const seal = await sealed(written, "plan_sha256");
    run.same("plan_sha256", seal, "The plan on disk carries the stated seal.", "Hashed its contents again.");
    run.same("moves", written.moves, "The answer lists the moves that are in the plan.", "Compared the two.");
    run.same("conflicts", written.conflicts, "The answer lists the plan's conflicts.", "Compared the two.");
    run.same("skipped", written.skipped, "The answer lists what the plan skipped.", "Compared the two.");
    const targets = moves.every((move) => move.destination === `${folder(move.source)}/${move.source}`);
    run.test("moves", targets && new Set(moves.map((move) => move.destination)).size === moves.length, "Each file goes to a folder named after its extension, and no two collide.", "Worked out every destination again.");
    const names = await run.world.list(root);
    if (!names) return;
    const listed = new Set([...moves, ...written.conflicts].map((move) => move.source).concat(written.skipped.map((item) => item.path)));
    const missing = names.filter((name) => !listed.has(name) && !name.startsWith("."));
    const stillThere = await verifyMoves(run, moves, root, "source");
    run.test("moves", missing.length === 0 && stillThere.length === 0, "Every file is accounted for, and nothing has moved yet.", "Listed the folder and hashed each file.", [...missing.map((name) => ({ at: name, answer: null, found: "a file" })), ...stillThere]);
  },

  async apply(run) {
    run.asked("receipt", "--receipt", "The receipt is where it was asked to be.");
    const { moves } = run.data, receipt = await document(run, run.data.receipt, "receipt");
    const intact = await sealed(receipt, "receipt_sha256") === receipt.receipt_sha256;
    run.record("receipt seal", intact, "The undo receipt is intact.", "Hashed its contents again.", intact ? [] : [{ at: "receipt", answer: receipt.receipt_sha256, found: "another hash" }]);
    run.same("plan_sha256", receipt.plan_sha256, "The receipt is for the same plan.", "Compared the two.");
    run.same("moves", receipt.moves.map(({ source_sha256: _a, destination_sha256: _b, ...move }) => move), "The answer lists the moves that are in the receipt.", "Compared the two.");
    run.same("moves_applied", receipt.moves.length, `${receipt.moves.length} files moved.`, "Counted the receipt.");
    const wrong = await verifyMoves(run, moves, receipt.root, "destination");
    run.test("moves", wrong.length === 0, "Every file is in its new place with the same bytes, and gone from the old one.", "Hashed each file where it is now.", wrong);
  },

  async undo(run) {
    run.asked("receipt", "--receipt", "It used the receipt it was given.");
    const receipt = await document(run, run.data.receipt, "receipt");
    const intact = await sealed(receipt, "receipt_sha256") === receipt.receipt_sha256;
    run.record("receipt seal", intact, "The undo receipt is intact.", "Hashed its contents again.", intact ? [] : [{ at: "receipt", answer: receipt.receipt_sha256, found: "another hash" }]);
    run.test(["files_restored", "files_already_original"], run.data.files_restored + run.data.files_already_original === receipt.moves.length && [run.data.files_restored, run.data.files_already_original].every((value) => Number.isInteger(value) && value >= 0), "Every file in the receipt is accounted for.", "Added the two counts.");
    const wrong = await verifyMoves(run, receipt.moves, receipt.root, "source");
    run.record("undo", wrong.length === 0, "Every file is back where it started with the same bytes.", "Hashed each file in its original place.", wrong);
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
