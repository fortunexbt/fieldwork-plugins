// Written by scripts/sync_contract.py from checks/shipproof.mjs and checks/core.mjs. Edit those.
const TOOL = "shipproof";

// Fetches the URL itself. A difference is proved by pointing at it: the bytes before the
// stated offset must all be equal and the byte at it must not be.
const starts = (bytes, prefix) => prefix.every((byte, index) => bytes[index] === byte);
const equal = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);
const plain = (bytes) => text(bytes).replaceAll("\r\n", "\n").trimEnd();
const isPage = (bytes) => /^\s*<(?:!doctype html|html)/i.test(text(bytes.subarray(0, 512)));

function contains(whole, part) {
  // Look for the run by its first bytes, then compare the rest.
  outer: for (let from = whole.indexOf(part[0]); from >= 0 && from + part.length <= whole.length; from = whole.indexOf(part[0], from + 1)) {
    for (let index = 1; index < part.length; index += 1) if (whole[from + index] !== part[index]) continue outer;
    return true;
  }
  return false;
}
async function gunzip(bytes) {
  try { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()); } catch { return new Uint8Array(); }
}

const rules = {
  async verify(run) {
    const { resources } = run.data;
    for (const [index, resource] of resources.entries()) {
      const where = `resources[${index}]`, { comparison, diagnosis } = resource;
      const args = run.result.provenance.arguments, asset = resource.asset ?? args[args.indexOf("--asset") + 1];
      if (!comparison) throw new Unchecked("The tool compared no bytes, so there is nothing to test again.");
      const expected = await run.input(String(asset).split("/").at(-1));
      const urls = args.flatMap((value, position) => (value === "--url" ? [args[position + 1]] : []));
      if (urls.length === resources.length) run.same(`${where}.request_url`, urls[index], "The URL is the one that was asked for.", "Read it from the command.");
      let live;
      try { live = await run.world.get(urls[index] ?? resource.request_url); } catch (error) { throw new Unchecked(`${resource.request_url} could not be fetched (${error.message}).`); }
      const served = live.bytes, same = equal(expected, served);
      run.same(`${where}.status_code`, live.status, `The URL answers ${live.status}.`, "Asked for it again.");
      run.same(`${where}.comparison.expected_bytes`, expected.length, `The local file is ${expected.length.toLocaleString("en")} bytes.`, "Measured it.");
      run.same(`${where}.comparison.served_bytes`, served.length, `The URL serves ${served.length.toLocaleString("en")} bytes.`, "Fetched it and measured.");
      run.test(`${where}.result`, same ? resource.result === "match" || resource.checks.some((item) => item.result !== "match") : resource.result === "mismatch", same ? "The live file is the local file." : "The live file is not the local file.", "Compared them byte by byte.");
      if (same) {
        run.same(`${where}.comparison.first_difference`, null, "There is no difference to point at.", "Compared them byte by byte.");
        run.same(`${where}.comparison.shared_bytes`, expected.length, "Every byte is shared.", "Compared them byte by byte.");
        run.same(`${where}.comparison.regions`, expected.length ? [[0, expected.length, true]] : [], "The map is one matching piece.", "Compared them byte by byte.");
        run.same(`${where}.diagnosis`, null, "There is nothing to diagnose.", "The files are equal.");
      } else {
        const { offset } = comparison.first_difference;
        run.test(`${where}.comparison.first_difference.offset`, equal(expected.subarray(0, offset), served.subarray(0, offset)) && expected[offset] !== served[offset], `The files agree up to byte ${offset.toLocaleString("en")} and differ there.`, "Compared both sides of it.");
        run.same(`${where}.comparison.first_difference.line`, expected.subarray(0, offset).filter((byte) => byte === 10).length + 1, "It is on the stated line.", "Counted the line breaks before it.");
        const near = (bytes) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(Math.max(0, offset - 12), offset + 28));
        for (const [key, bytes] of [["expected", expected], ["served", served]]) {
          const quote = near(bytes);
          if (quote.includes("\ufffd")) continue; // A cut character has no single right spelling.
          run.same(`${where}.comparison.first_difference.${key}`, quote, `The ${key} text is quoted from the file.`, "Read the same bytes.");
        }
        let next = 0, found = true;
        for (const region of comparison.regions) {
          const [from, length, present] = region;
          if (from !== next || region.length !== 3 || typeof present !== "boolean") found = false;
          next = from + length;
          if (contains(served, expected.subarray(from, next)) !== present && (present || length < 48)) {
            // A piece marked as shared may be several shared cuts in a row, so test it cut by cut.
            for (let step = from; step < next; step += 48) if (present && !contains(served, expected.subarray(step, Math.min(next, step + 48)))) found = false;
          } else if (!present && contains(served, expected.subarray(from, next))) found = false;
        }
        run.test(`${where}.comparison.regions`, found && (comparison.regions.length >= 400 || next === expected.length), "Every piece marked as shared is in the live file, and every other piece is not.", "Searched for each one.");
        run.same(`${where}.comparison.shared_bytes`, comparison.regions.filter((item) => item[2]).reduce((sum, item) => sum + item[1], 0), "The shared bytes add up.", "Added the shared pieces.");
        const previous = args.flatMap((value, position) => (value === "--previous" ? [args[position + 1]] : [])).map((path) => String(path).split("/").at(-1));
        const old = [];
        for (const name of previous) { const bytes = await run.world.file(name); if (bytes) old.push([name, bytes]); }
        const stale = old.find(([, bytes]) => equal(bytes, served));
        const cause = stale ? "previous_release" : isPage(served) && !isPage(expected) ? "html_instead_of_asset"
          : starts(served, [31, 139]) && equal(await gunzip(served), expected) ? "undeclared_gzip"
            : equal(expected.subarray(0, served.length), served) ? "truncated" : plain(expected) === plain(served) ? "line_endings_or_bom"
              : equal(served.subarray(0, expected.length), expected) ? "content_appended" : "different_content";
        run.same(`${where}.diagnosis.cause`, cause, `The cause is ${cause.replaceAll("_", " ")}.`, "Tried each explanation on the two files.");
        run.sentence(`${where}.diagnosis.detail`, diagnosis.detail);
        if (stale) run.test(`${where}.diagnosis.detail`, diagnosis.detail.includes(stale[0]), "It names the right old build.", "Compared the live file with each one.");
      }
      if (live.url) run.same(`${where}.final_url`, live.url, "It ended at the stated address.", "Followed it again.");
      if (urls.length) run.same("resources.length", urls.length, "Every URL was looked at.", "Counted them in the command.");
      const age = resource.cache, header = resource.headers;
      if (age) run.same(`${where}.cache`, { max_age_seconds: Number(/(?:s-maxage|max-age)=(\d+)/.exec(header["cache-control"])?.[1]), age_seconds: header.age === undefined ? null : Number(header.age), may_stay_cached_seconds: Math.max(0, Number(/(?:s-maxage|max-age)=(\d+)/.exec(header["cache-control"])?.[1]) - Number(header.age ?? 0)) }, "The cache times follow from the headers it recorded.", "Subtracted the age from the limit.");
      const hashes = [await sha256(expected), await sha256(served)];
      const markers = args.flatMap((value, position) => (value === "--marker" ? [args[position + 1]] : [])), body = text(served);
      resource.checks.forEach((item, position) => {
        const path = `${where}.checks[${position}]`;
        const outcome = (ok) => run.same(`${path}.result`, ok ? "match" : "mismatch", `The ${item.check.replaceAll("_", " ")} check has the right outcome.`, "Did it again on the live file.");
        const values = (wanted) => run.same(path, { ...wanted, result: SKIP }, "It compared the right two things.", "Looked at both again.");
        if (item.check === "http_status") { outcome(live.status === item.expected); values({ check: item.check, expected: item.expected, actual: live.status }); }
        else if (item.check === "sha256") { outcome(same); values({ check: item.check, expected: hashes[0], actual: hashes[1] }); }
        else if (item.check === "marker") {
          outcome(body.includes(item.marker));
          const word = (ok) => (ok ? "match" : "mismatch");
          values({ check: item.check, marker: markers[position - resource.checks.findIndex((other) => other.check === "marker")] ?? item.marker, expected_asset: word(text(expected).includes(item.marker)), served_response: word(body.includes(item.marker)) });
        }
      });
      run.test(`${where}.checks.length`, (resource.checks.filter((item) => item.check === "marker").length === markers.length || !markers.length) && ["http_status", "sha256"].every((name) => resource.checks.filter((item) => item.check === name).length === 1)
        && resource.checks.every((item) => ["http_status", "sha256", "marker", "header", "manifest_sha256", "expected_asset", "response_body"].includes(item.check) || !args.includes("--marker")), "Every check was made once, and every marker was looked for.", "Counted them in the command.");
    }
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
