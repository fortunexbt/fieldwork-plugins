// Written by scripts/sync_contract.py from checks/frame-lab.mjs and checks/core.mjs. Edit those.
const TOOL = "frame-lab";

// Works by counting. "The 99th percentile is 15.7 ms" is true when at least 99% of frames
// took 15.7 ms or less and fewer than 99% took less, so no percentile routine is needed here.
const COLUMNS = { interval_ns: 1e-6, msbetweenpresents: 1, frametime: 1, frametime_ms: 1, frame_time_ms: 1, ms: 1 };

function readFrames(source) {
  const lines = source.split(/\r\n|\n|\r/).filter((line) => line !== "").map((line) => line.split(",").map((cell) => cell.trim().replace(/^"|"$/g, "")));
  let head = -1, column = 0, name = null, factor = 1;
  find: for (let index = 0; index < Math.min(30, lines.length); index += 1) {
    for (const known of Object.keys(COLUMNS)) {
      const position = lines[index].findIndex((cell) => cell.toLowerCase() === known);
      if (position >= 0) { head = index; column = position; name = lines[index][position]; factor = COLUMNS[known]; break find; }
    }
  }
  let body = lines.slice(head + 1), application = null;
  const app = head >= 0 ? lines[head].findIndex((cell) => cell.toLowerCase() === "application") : -1;
  if (app >= 0) {
    const counts = new Map();
    for (const row of body) if (row.length > app) counts.set(row[app], (counts.get(row[app]) ?? 0) + 1);
    application = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    body = body.filter((row) => row[app] === application);
  }
  let dropped = 0;
  const raw = [];
  body.forEach((row, index) => {
    const cell = row[column];
    const value = cell === undefined || cell === "" ? NaN : Number(cell);
    if (Number.isNaN(value)) dropped += 1;
    else if (value > 0 && Number.isFinite(value)) raw.push(value * factor);
    else if (index) dropped += 1;
  });
  const half = raw.filter((value) => value > 1000).length > raw.length / 2;
  const micro = factor === 1 && half;
  return { frames: micro ? raw.map((value) => value / 1000) : raw, source: { column: name, unit: micro ? "microseconds" : factor === 1 ? "milliseconds" : "nanoseconds", application, rows_dropped: dropped, format: head < 0 ? "one value per line" : "csv" } };
}

const total = (list) => list.reduce((sum, value) => sum + value, 0);
const ranked = (frames, rank) => once(frames, `rank ${rank}`, () => halve(frames, rank));
// The value that has exactly `rank` frames at or below it, found by halving, not sorting.
function halve(frames, rank) {
  let [low, high] = [Math.min(...frames.slice(0, 1)), 0];
  for (const value of frames) { low = Math.min(low, value); high = Math.max(high, value); }
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (frames.reduce((count, value) => count + (value <= middle), 0) >= rank) high = middle; else low = middle;
  }
  return high;
}
function slowest(frames, count) {
  const cut = ranked(frames, frames.length - count + 1);
  const above = frames.filter((value) => value > cut * (1 + 1e-12));
  return [...above, ...Array(count - above.length).fill(cut)];
}

function describe(run, at, frames, source, trace) {
  const mine = at ? run.data.against : run.data;
  const n = frames.length, seconds = total(frames) / 1000, enough = n >= 1000;
  const put = (key, value, says, how, options) => run.same(at + key, value, says, how, options);
  put("source", { file: SKIP, ...source }, "The right column was read in the right unit.", "Found the frame-time column again.");
  put("frame_intervals", n, `The log holds ${n.toLocaleString("en")} frames.`, "Counted the rows that hold a frame time.");
  put("seconds", seconds, `It covers ${seconds.toFixed(1)} seconds.`, "Added every frame.", { digits: 3 });
  put("average_fps", n / seconds, `The average is ${(n / seconds).toFixed(1)} FPS.`, "Frames divided by seconds, not an average of rates.", { digits: 3 });
  const counted = "Counted how many frames are at or under it.";
  put("median_ms", n % 2 ? ranked(frames, (n + 1) / 2) : (ranked(frames, n / 2) + ranked(frames, n / 2 + 1)) / 2, "Half the frames are at or under the median.", counted, { digits: 4 });
  for (const [key, share, ok] of [["p95_ms", 0.95, true], ["p99_ms", 0.99, enough], ["p999_ms", 0.999, n >= 10_000]]) {
    put(key, ok ? ranked(frames, Math.ceil(share * n)) : null, ok ? `${share * 100}% of frames are at or under ${key.replace("_ms", "")}.` : `There are too few frames for ${key.replace("_ms", "")}.`, counted, { digits: 4 });
  }
  const worst = frames.reduce((a, b) => Math.max(a, b), 0);
  put("slowest_ms", worst, `The slowest frame took ${worst.toFixed(1)} ms.`, "Looked at every frame.", { digits: 4 });
  if (enough) {
    const tail = slowest(frames, Math.ceil(n / 100));
    put("lows.slowest_mean_fps", 1000 / (total(tail) / tail.length), "The slowest 1% average is right.", "Took the frames above the cut and averaged them.", { digits: 3 });
    put("lows.percentile_fps", 1000 / ranked(frames, Math.ceil(0.99 * n)), "The 99th percentile figure is right.", counted, { digits: 3 });
    // The time-based figure: the frame at which the slowest frames add up to 1% of the run.
    const answer = 1000 / mine.lows.integral_fps;
    const over = total(frames.filter((value) => value > answer * (1 + 1e-5))), upto = total(frames.filter((value) => value >= answer * (1 - 1e-5)));
    run.test(`${at}lows.integral_fps`, over < seconds * 10 && upto >= seconds * 10 && frames.some((value) => Math.abs(1000 / value - 1000 / answer) <= 0.000501), "The time-based figure is right.", "Added up every frame slower than it: under 1% of the time without that frame, over with it.");
  } else put("lows", { slowest_mean_fps: null, percentile_fps: null, integral_fps: null }, "There are too few frames for a 1% figure.", "Counted.");
  put("budgets", [60, 90, 120, 144, 240].map((hz) => {
    const over = frames.filter((value) => value > 1000 / hz);
    return { hz, budget_ms: Math.round(1e7 / hz) / 1e4, frames_over: over.length, time_over_share: total(over) / total(frames) };
  }), "The frames over each refresh budget are counted right.", "Compared every frame with each budget.", { digits: 5 });
  const list = mine.histogram;
  const right = list.every((bin) => frames.filter((value) => value >= bin.from_ms - 6e-5 && value < bin.to_ms + 6e-5).length >= bin.frames && frames.filter((value) => value >= bin.from_ms + 6e-5 && value < bin.to_ms - 6e-5).length <= bin.frames
    && Math.abs(bin.to_ms / bin.from_ms - 2 ** 0.125) < 3e-4 && Math.abs(Math.log2(bin.from_ms) * 8 - Math.round(Math.log2(bin.from_ms) * 8)) < 2e-3 && Math.abs(2 ** (Math.round(Math.log2(bin.from_ms) * 8) / 8) - bin.from_ms) <= 5.1e-5 && Math.abs(2 ** (Math.round(Math.log2(bin.to_ms) * 8) / 8) - bin.to_ms) <= 5.1e-5);
  run.test(`${at}histogram`, right && total(list.map((bin) => bin.frames)) === n && list.every((bin, index) => !index || bin.from_ms > list[index - 1].from_ms), "The histogram holds every frame once.", "Refilled each bar.");
  stutters(run, at, frames);
  if (trace) {
    const step = n / trace, starts = [];
    frames.reduce((clock, value) => { starts.push(clock); return clock + value; }, 0);
    put("trace", Array.from({ length: Math.min(trace, n) }, (_, index) => {
      const low = step > 1 ? Math.floor(index * step) : index, high = step > 1 ? Math.max(low + 1, Math.floor((index + 1) * step)) : index + 1;
      const part = frames.slice(low, high).sort((a, b) => a - b), middle = part.length / 2;
      return [starts[low] / 1000, part.length % 2 ? part[Math.floor(middle)] : (part[middle - 1] + part[middle]) / 2, part.at(-1)];
    }), "The plotted trace follows the frames.", "Cut the run into the same slices.", { digits: 3 });
  }
}

function findStutters(frames) {
  const events = [];
  let clock = 0, count = 0, lost = 0, last = -Infinity;
  frames.forEach((value, index) => {
    // Sorts the 31 neighbours afresh for every slow frame; the tool keeps a running window.
    if (value >= 4) {
      const near = frames.slice(Math.max(0, index - 15), index + 16).sort((a, b) => a - b), local = near[Math.floor(near.length / 2)];
      if (value >= 2 * local && value - local >= 4) {
        count += 1; lost += value - local;
        const event = { frame: index, at_seconds: Math.round(clock) / 1000, ms: value, local_median_ms: local };
        if (event.at_seconds - last < 0.1) { if (value > events.at(-1).ms) events[events.length - 1] = event; } else events.push(event);
        last = event.at_seconds;
      }
    }
    clock += value;
  });
  return { events, clock, count, lost };
}

function stutters(run, at, frames) {
  const { events, clock, count, lost } = once(frames, "stutters", () => findStutters(frames));
  const how = "Sorted the 31 frames around each slow one and compared.";
  run.same(`${at}stutter.events`, events.length, `There were ${events.length} stutters.`, how);
  run.same(`${at}stutter.frames`, count, `${count} frames broke the local rhythm.`, how);
  run.same(`${at}stutter.lost_ms`, lost, `They cost ${lost.toFixed(0)} ms.`, how, { digits: 3 });
  run.same(`${at}stutter.events_per_minute`, events.length / (clock / 60_000), "The stutter rate is right.", "Divided by the length of the run.", { digits: 2 });
  run.same(`${at}stutter.worst`, [...events].sort((a, b) => b.ms - a.ms).slice(0, 12), "The worst stutters are where the answer puts them.", how, { digits: 3 });
  const middle = (list) => { const sorted = [...list].sort((a, b) => a - b), half = sorted.length / 2; return sorted.length % 2 ? sorted[Math.floor(half)] : (sorted[half - 1] + sorted[half]) / 2; };
  const gaps = events.slice(1).map((event, index) => event.at_seconds - events[index].at_seconds);
  if (gaps.length < 5) run.same(`${at}stutter.rhythm`, null, "Too few stutters to have a rhythm.", "Counted the gaps.");
  else {
    const gap = middle(gaps), spread = middle(gaps.map((value) => Math.abs(value - gap)));
    run.same(`${at}stutter.rhythm`, { median_gap_seconds: gap, spread_seconds: spread, regular: spread < 0.15 * gap }, spread < 0.15 * gap ? "The stutters are regular." : "The stutters have no regular beat.", "Measured the gaps between them.", { within: 0.0011 });
  }
}

const rules = {
  async measure(run) {
    const args = run.result.provenance.arguments, value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const name = run.data.source.file, trace = Number(value("--trace")) || null;
    const read = async (file) => { const bytes = await run.input(file); return once(bytes, "frames", () => readFrames(text(bytes))); };
    const first = await read(name);
    run.same("source.file", run.result.provenance.inputs[0].name, "The answer names the file it read.", "Compared it with the listed input.");
    describe(run, "", first.frames, first.source, trace);
    let second = null;
    if (run.data.against || args.includes("--against")) {
      second = await read(run.data.against?.source?.file ?? "");
      run.same("against.source.file", run.result.provenance.inputs.at(-1).name, "The second file is named.", "Compared it with the listed input.");
      describe(run, "against.", second.frames, second.source, trace);
    }
    if (!run.data.uncertainty) {
      if (first.frames.length >= 1000 && (!second || second.frames.length >= 1000)) run.record("uncertainty", false, "The answer states its uncertainty.", "Looked for it.", [{ at: "uncertainty", answer: null, found: "an interval" }]);
      return;
    }
    // A resampled interval depends on the random draws, so this makes its own and asks for a near match.
    const generator = (state) => () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const resample = (frames, seed) => once(frames, `resampled ${seed}`, () => {
      const random = generator(seed);
      const size = Math.max(50, Math.ceil(frames.length / 40)), blocks = [];
      for (let start = 0; start < frames.length; start += size) blocks.push(frames.slice(start, start + size));
      return Array.from({ length: 400 }, () => {
        const all = blocks.flatMap(() => blocks[Math.floor(random() * blocks.length)]).sort((a, b) => b - a), tail = all.slice(0, Math.ceil(all.length / 100));
        return [1000 * all.length / total(all), 1000 * tail.length / total(tail)];
      });
    });
    const span = (list) => { const sorted = [...list].sort((a, b) => a - b); return [sorted[Math.floor(sorted.length * 0.025)], sorted[Math.floor(sorted.length * 0.975)]]; };
    const how = "Drew new random blocks with a different generator. The ends may differ by a quarter of the interval.";
    const one = resample(first.frames, 20_261_223), near = (key, list, says) => { const wanted = span(list); run.same(key, wanted, says, how, { within: Math.max(0.02, (wanted[1] - wanted[0]) / 4) }); return wanted; };
    near("uncertainty.average_fps", one.map((item) => item[0]), "The interval around the average comes out again.");
    near("uncertainty.slowest_mean_fps", one.map((item) => item[1]), "The interval around the slowest 1% comes out again.");
    if (second) {
      const two = resample(second.frames, 31_415_926), low = (frames) => { const tail = slowest(frames, Math.ceil(frames.length / 100)); return 1000 / (total(tail) / tail.length); }, rate = (frames) => 1000 * frames.length / total(frames);
      [["average_fps", 0, rate], ["slowest_mean_fps", 1, low]].forEach(([key, index, figure]) => {
        run.same(`difference.${key}.change`, figure(second.frames) - figure(first.frames), "The change between the two logs is right.", "Subtracted the two figures.", { within: 0.0011 });
        near(`difference.${key}.interval`, two.map((item, position) => item[index] - one[position][index]), "The interval around the change comes out again.");
        const [from, to] = run.data.difference[key].interval;
        run.same(`difference.${key}.separable`, !(from <= 0 && to >= 0), "The verdict follows from the interval.", "Looked for zero inside it.");
      });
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
