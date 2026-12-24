// Written by scripts/sync_contract.py from checks/ci-spend-check.mjs and checks/core.mjs. Edit those.
const TOOL = "ci-spend-check";

// Counts from the raw run records with its own grouping. Times are whole seconds, so the
// totals here are integers until the last division.
const BAD = ["failure", "timed_out", "startup_failure", "action_required"];
const seconds = (from, to) => { const [a, b] = [Date.parse(from), Date.parse(to)]; return Number.isFinite(a) && Number.isFinite(b) && b >= a ? (b - a) / 1000 : null; };
const known = (list) => list.filter((value) => value !== null);
const added = (list) => list.reduce((sum, value) => sum + value, 0);
const inMinutes = (list) => (known(list).length ? added(known(list)) / 60 : null);

function readRuns(payload) {
  const rows = Array.isArray(payload) ? payload : payload.workflow_runs ?? [], runs = new Map();
  let repeats = 0, blind = 0;
  for (const row of rows) {
    const id = `${row.id}/${row.run_attempt ?? 1}`;
    if (runs.has(id)) { repeats += 1; continue; }
    const done = row.status === "completed", failed = done && BAD.includes(row.conclusion), jobs = Array.isArray(row.jobs) ? row.jobs : row.jobs?.jobs ?? [];
    const unique = [...new Map(jobs.map((job, index) => [job.id ?? `#${index}`, job])).values()];
    const spans = unique.map((job) => (job.status === "completed" && job.conclusion !== "skipped" ? seconds(job.started_at, job.completed_at) : null));
    blind += spans.filter((span) => span === null).length;
    const broke = failed ? unique.find((job) => BAD.includes(job.conclusion)) : null;
    const whole = done ? seconds(row.run_started_at, row.updated_at) : null;
    runs.set(id, { row, done, failed, whole, spans: known(spans), spent: known(spans).length ? added(known(spans)) : whole, workflow: String(row.workflow_id ?? row.path ?? row.name ?? "unknown"),
      name: String(row.name ?? "Unnamed workflow").replace(/ - Update #\d+$/, ""), job: broke ? broke.name || "unnamed job" : null, step: broke?.steps?.find?.((step) => BAD.includes(step.conclusion))?.name ?? null });
  }
  const order = (run) => [run.row.run_started_at ?? "", String(run.row.id), String(run.row.run_attempt ?? 1)].join("\u0000");
  return { runs: [...runs.values()].sort((a, b) => (order(a) < order(b) ? -1 : 1)), repeats, blind, total: Array.isArray(payload) ? null : payload.total_count ?? null };
}
const groupBy = (list, key) => { const out = new Map(); for (const item of list) { const id = key(item); if (!out.has(id)) out.set(id, []); out.get(id).push(item); } return out; };
const title = (members) => { const names = new Set(members.map((run) => run.name)), { path } = members[0].row; return names.size === 1 || !path ? members[0].name : path.split("/").at(-1).replace(/\.[^.]+$/, ""); };
const point = (run) => ({ run_id: run.row.id, started: run.row.run_started_at ?? null, url: run.row.html_url ?? null });

async function analyze(run) {
  const payload = JSON.parse(text(await run.input())), { runs, repeats, blind, total } = readRuns(payload), usable = runs.filter((item) => item.row.id !== undefined && item.row.id !== null), failed = usable.filter((item) => item.failed);
  run.same("runs_analyzed", usable.length, `The file holds ${usable.length} run attempts.`, "Counted them by ID.");
  run.same("available_run_count", total, "GitHub's own count is quoted.", "Read it from the file.");
  run.same("sampled", total !== null && total > new Set(usable.map((item) => String(item.row.id))).size, "It says whether runs are missing.", "Compared the two counts.");
  run.same("duplicate_records_ignored", repeats, "Repeated records are counted once.", "Looked for repeated IDs.");
  run.same("unknown_run_durations", usable.filter((item) => item.whole === null).length, "Runs without a length are not counted as zero.", "Looked for missing times.");
  run.same("unknown_job_durations", blind, "Jobs without a length are not counted as zero.", "Looked for missing times.");
  run.same("failed_runs", failed.length, `${failed.length} runs failed.`, "Read each conclusion.");
  run.same("measured_minutes", added(known(usable.map((item) => item.spent))) / 60, "The measured time is right.", "Added the seconds between timestamps.", { digits: 3 });
  const places = [...groupBy(failed, (item) => JSON.stringify([item.workflow, item.job, item.step])).values()], stated = run.data.failure_signatures, order = [], wasted = [];
  run.same("failure_signatures.length", places.length, `They broke in ${places.length} different places.`, "Grouped them by workflow, job and first failed step.");
  stated.forEach((item, index) => {
    const at = `failure_signatures[${index}]`, members = places.find((list) => list[0].workflow === item.workflow_id && list[0].job === item.job && list[0].step === item.step && !order.includes(list));
    if (!members) { run.test(at, false, `Place ${index + 1} is real.`, "Looked for a failure there."); return; }
    order.push(members);
    const last = members.at(-1), later = usable.find((other) => other.workflow === last.workflow && other.row.conclusion === "success" && other.row.run_started_at > last.row.run_started_at), again = known(members.slice(1).map((member) => member.spent));
    wasted.push(Math.round(added(again) / 60 * 1000) / 1000);
    run.same(at, {
      workflow: title(members), workflow_id: last.workflow, job: last.job, step: last.step, failures: members.length, repeats: members.length - 1, minutes: SKIP, repeat_minutes: SKIP,
      commits: new Set(members.map((member) => member.row.head_sha).filter(Boolean)).size, branches: [...new Set(members.map((member) => member.row.head_branch).filter(Boolean))].sort((a, b) => (a < b ? -1 : 1)),
      first_failure: point(members[0]), last_failure: point(last), next_success: later ? point(later) : null, run_ids: members.map((member) => member.row.id),
    }, `${members.length} runs broke at ${[title(members), last.job, last.step].filter(Boolean).join(" / ")}.`, "Listed the runs that failed there.");
    run.same(`${at}.minutes`, inMinutes(members.map((member) => member.spent)), "The time they took is right.", "Added the seconds between timestamps.", { digits: 3 });
    run.same(`${at}.repeat_minutes`, again.length || members.length === 1 ? added(again) / 60 : null, "The time after the first failure is right.", "Left out the first and added the rest.", { digits: 3 });
  });
  run.test("failure_signatures.length", stated.every((item, index) => !index || item.failures <= stated[index - 1].failures), "The worst place comes first.", "Compared the counts.");
  run.same("repeat_minutes", added(wasted), "The repeated time adds up.", "Added the places.", { digits: 3 });
  const commits = [...groupBy(usable.filter((item) => item.row.head_sha && item.done), (item) => JSON.stringify([item.workflow, item.name, item.row.head_sha])).values()], entry = (list) => ({ workflow: list[0].name, commit: list[0].row.head_sha, run_ids: list.map((item) => item.row.id) });
  run.same("mixed_result_commits", commits.filter((list) => list.some((item) => item.failed) && list.some((item) => item.row.conclusion === "success")).map(entry), "Commits that both passed and failed are listed.", "Compared the runs of each commit.");
  run.same("double_triggered_commits", commits.filter((list) => ["push", "pull_request"].every((event) => list.some((item) => item.row.event === event))).map(entry), "Commits that were checked twice are listed.", "Compared what started the runs of each commit.");
  run.same("billed_cost", null, "No bill is claimed.", "The records hold times, not prices.");
  run.test("workflows.length", run.data.workflows.every((flow, index) => !index || (flow.failed_runs ?? 0) <= run.data.workflows[index - 1].failed_runs), "The workflow that failed most comes first.", "Compared the counts.");
  const flows = groupBy(usable, (item) => item.workflow);
  run.same("workflows.length", flows.size, `There are ${flows.size} workflows.`, "Counted them by ID.");
  run.data.workflows.forEach((flow, index) => {
    const at = `workflows[${index}]`, members = flows.get(flow.workflow_id) ?? [], bad = members.filter((item) => item.failed), done = members.filter((item) => item.done), jobs = members.flatMap((item) => item.spans);
    if (!members.length) { run.test(at, false, "The workflow is in the file.", "Looked for its ID."); return; }
    run.same(at, {
      workflow_id: members[0].workflow, name: title(members), runs: members.length, completed_runs: done.length, failed_runs: bad.length, cancelled_runs: done.filter((item) => item.row.conclusion === "cancelled").length, successful_runs: done.filter((item) => item.row.conclusion === "success").length,
      failure_rate: SKIP, run_elapsed_minutes: SKIP, failed_elapsed_minutes: SKIP, measured_job_minutes: SKIP, rounded_job_minutes: jobs.length ? added(jobs.map((value) => Math.max(1, Math.ceil(value / 60)))) : null, recommendations: SKIP, evidence: SKIP,
    }, `${title(members)} ran ${members.length} times and failed ${bad.length}.`, "Counted its runs.");
    run.same(`${at}.failure_rate`, done.length ? bad.length / done.length : null, "Its failure rate is right.", "Divided the two counts.", { digits: 4 });
    const advice = [[bad.length > 1, /failure logs/], [members.some((item) => item.done && item.row.conclusion === "cancelled"), /cancellation/], [known(members.map((item) => item.whole)).some(Boolean) && !jobs.length, /job timestamps/]].filter(([due]) => due);
    run.test(`${at}.recommendations`, flow.recommendations.length === advice.length && advice.every(([, words], place) => words.test(flow.recommendations[place])), "Its advice follows from its counts.", "Applied the three rules again.");
    for (const [key, value] of [["run_elapsed_minutes", inMinutes(members.map((item) => item.whole))], ["failed_elapsed_minutes", inMinutes(bad.map((item) => item.whole))], ["measured_job_minutes", jobs.length ? added(jobs) / 60 : null]]) run.same(`${at}.${key}`, value, `Its ${key.replaceAll("_", " ")} are right.`, "Added the seconds between timestamps.", { digits: 3 });
    run.same(`${at}.evidence`, members.map((item) => ({ run_id: item.row.id, attempt: item.row.run_attempt ?? 1, status: item.row.status ?? null, conclusion: item.row.conclusion ?? null, url: item.row.html_url ?? null, elapsed_minutes: item.whole === null ? null : item.whole / 60 })), "The runs listed for it are its runs.", "Compared each one with the file.", { digits: 3 });
  });
  run.same("timeline", usable.map((item) => {
    const place = order.findIndex((list) => list.includes(item));
    return { run_id: item.row.id, attempt: item.row.run_attempt ?? 1, workflow: item.name, event: item.row.event ?? null, branch: item.row.head_branch ?? null, commit: item.row.head_sha?.slice(0, 7) ?? null, started: item.row.run_started_at ?? null,
      minutes: item.spent === null ? null : item.spent / 60, conclusion: item.row.conclusion ?? null, signature: place < 0 ? null : place, repeat: place >= 0 && order[place][0] !== item, url: item.row.html_url ?? null };
  }), "The timeline has every run once, in order.", "Rebuilt it from the file.", { digits: 3 });
}
const rules = { analyze };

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
