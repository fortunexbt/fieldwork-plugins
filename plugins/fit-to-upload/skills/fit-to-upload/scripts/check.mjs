// Written by scripts/sync_contract.py from checks/fit-to-upload.mjs and checks/core.mjs. Edit those.
const TOOL = "fit-to-upload";

// Reads the MP4 boxes directly: no ffprobe, no ffmpeg.
function boxes(bytes, start = 0, end = bytes.length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [];
  for (let position = start; position + 8 <= end;) {
    let size = view.getUint32(position), head = 8;
    if (size === 1) { size = Number(view.getBigUint64(position + 8)); head = 16; }
    if (size === 0) size = end - position;
    if (size < head) break;
    out.push({ type: String.fromCharCode(...bytes.subarray(position + 4, position + 8)), from: position + head, to: Math.min(end, position + size) });
    position += size;
  }
  return out;
}
function movie(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const inside = (box, ...path) => path.reduce((found, type) => found && boxes(bytes, found.from, found.to).find((item) => item.type === type), box);
  const moov = boxes(bytes).find((item) => item.type === "moov");
  if (!moov) throw new Unchecked("This checker reads MP4 and MOV files only.");
  const clock = (box) => { const wide = bytes[box.from] === 1; return wide ? [view.getUint32(box.from + 20), Number(view.getBigUint64(box.from + 24))] : [view.getUint32(box.from + 12), view.getUint32(box.from + 16)]; };
  const [scale, length] = clock(inside(moov, "mvhd"));
  const tracks = boxes(bytes, moov.from, moov.to).filter((item) => item.type === "trak").map((track) => {
    const handler = inside(track, "mdia", "hdlr"), kind = String.fromCharCode(...bytes.subarray(handler.from + 8, handler.from + 12));
    const table = inside(track, "mdia", "minf", "stbl"), stsd = inside(table, "stsd"), entry = boxes(bytes, stsd.from + 8, stsd.to)[0];
    const [rate, ticks] = clock(inside(track, "mdia", "mdhd")), stsz = inside(table, "stsz"), samples = view.getUint32(stsz.from + 8), fixed = view.getUint32(stsz.from + 4);
    let payload = fixed * samples;
    if (!fixed) for (let index = 0; index < samples; index += 1) payload += view.getUint32(stsz.from + 12 + index * 4);
    return { kind: { vide: "video", soun: "audio" }[kind] ?? kind, codec: entry.type, seconds: ticks / rate, samples, payload, width: kind === "vide" ? view.getUint16(entry.from + 24) : null, height: kind === "vide" ? view.getUint16(entry.from + 26) : null };
  });
  return { seconds: length / scale, tracks, video: tracks.find((item) => item.kind === "video"), audio: tracks.filter((item) => item.kind === "audio") };
}

const CODECS = { avc1: "h264", avc3: "h264", hvc1: "hevc", hev1: "hevc", mp4a: "aac", av01: "av1", vp09: "vp9" };
function arg(run, name) { const list = run.result.provenance.arguments; return list.includes(name) ? list[list.indexOf(name) + 1] : undefined; }

function source(run, bytes) {
  const film = movie(bytes);
  run.same("source_bytes", bytes.length, `The source is ${bytes.length.toLocaleString("en")} bytes.`, "Measured the file.");
  const unit = [["--max-bytes", "bytes", 1], ["--max-mb", "MB", 1e6], ["--max-mib", "MiB", 1048576]].find(([flag]) => arg(run, flag) !== undefined);
  if (unit) run.same("max_bytes", Math.floor(Number(arg(run, unit[0])) * unit[2]), "The cap is the one that was asked for.", "Read it from the command.", { within: 1 });
  return film;
}
const named = (run) => { run.asked("input", "--input", "The answer names the file it read."); if (run.data.output !== undefined) run.asked("output", "--output", "The output is where it was asked to be."); };
const lasts = (run, path, film, says = "The duration is right.") => run.same(path, Math.max(film.seconds, ...film.tracks.map((item) => item.seconds)), says, "Read the time tables inside the file.", { within: 0.03 });

// Every byte of the cap must be spoken for, and the video share must follow from the rate.
function budget(run, film, cap) {
  const spent = run.data.budget;
  if (!spent) return;
  const parts = spent.container_bytes + spent.audio_bytes + spent.video_bytes + spent.reserve_bytes;
  run.test(["budget.container_bytes", "budget.audio_bytes", "budget.video_bytes", "budget.reserve_bytes"], parts === cap && Object.values(spent).every((value) => Number.isInteger(value) && value >= 0)
    && Math.abs(spent.container_bytes - Math.max(2048, Math.min(65536, Math.floor(cap * 0.025)))) <= 1
    && Math.abs(spent.video_bytes - spent.video_bitrate_bps * run.data.duration_seconds / 8) <= 1
    && (run.data.audio_choice !== "copy" || Math.abs(spent.audio_bytes - film.audio.reduce((sum, item) => sum + item.payload, 0)) <= 0.05 * spent.audio_bytes + 64) && (run.data.audio_choice !== "drop" || spent.audio_bytes === 0),
  "The budget accounts for every byte of the cap.", "Added the parts, measured the audio inside the file and multiplied the video rate back out.");
  run.test("budget.video_bitrate_bps", Math.abs(spent.video_bitrate_bps * run.data.duration_seconds / 8 - 0.9 * (cap - spent.container_bytes - spent.audio_bytes)) <= 2, "Video gets nine tenths of what is left.", "Worked it out from the other parts.");
}

function streams(run, path, film) {
  run.same(`${path}.length`, film.tracks.length, `The file holds ${film.tracks.length} streams.`, "Counted the tracks.");
  film.tracks.forEach((track, index) => {
    const stated = run.data[path][index];
    run.same(`${path}[${index}].type`, track.kind, `Stream ${index} is ${track.kind}.`, "Read the track header.");
    if (CODECS[track.codec]) run.same(`${path}[${index}].codec`, CODECS[track.codec], `Stream ${index} is ${CODECS[track.codec]}.`, "Read the sample description.");
    if (track.kind === "video") {
      run.same(`${path}[${index}].width`, track.width, "The width is right.", "Read the sample description.");
      run.same(`${path}[${index}].height`, track.height, "The height is right.", "Read the sample description.");
      const [top, bottom] = String(stated.frame_rate).split("/").map(Number);
      run.test(`${path}[${index}].frame_rate`, Math.abs(top / bottom - track.samples / track.seconds) < 0.01 * track.samples / track.seconds, "The frame rate is right.", "Divided the frames by the time they cover.");
    }
    if (stated.bitrate_bps || path === "streams") run.test(`${path}[${index}].bitrate_bps`, Math.abs(stated.bitrate_bps - track.payload * 8 / track.seconds) < 0.005 * stated.bitrate_bps, `Stream ${index} has the stated bitrate.`, "Added up its sample sizes.");
    if (stated.duration_seconds || path === "streams") run.test(`${path}[${index}].duration_seconds`, Math.abs(stated.duration_seconds - track.seconds) < 0.03, `Stream ${index} has the stated length.`, "Read its time table.");
  });
}

const base = (path) => String(path).split("/").at(-1);
const rules = {
  async plan(run) {
    const film = source(run, await run.input());
    named(run);
    const { max_bytes: cap, source_bytes: size } = run.data;
    if (film.video) lasts(run, "duration_seconds", film);
    run.same("source_under_cap", size <= cap, size <= cap ? "The source already fits." : "The source is over the cap.", "Compared the two sizes.");
    if (run.data.source_streams) streams(run, "source_streams", film);
    budget(run, film, cap);
    if (run.data.budget) {
      run.same("video_bitrate_bps", run.data.budget.video_bitrate_bps, "The plan uses the budgeted rate.", "Compared the two.");
      run.same("container_allowance_bytes", run.data.budget.container_bytes, "The plan uses the budgeted allowance.", "Compared the two.");
      const [wide, high] = [film.video.width - film.video.width % 2, film.video.height - film.video.height % 2], asked = Number(arg(run, "--height")) || high, tall = asked - asked % 2;
      run.same("output_dimensions", tall < high ? { width: Math.max(2, Math.round(wide * tall / high / 2) * 2), height: tall } : { width: wide, height: high }, "The output keeps the source's shape.", "Scaled it again.");
      run.test("action", run.data.action === "two-pass H.264 encode", "The plan is to encode.", "A source over the cap has to be.");
      run.same("already_fits", false, "The source needs work.", "Compared the two sizes.");
    }
    run.test("audio_choice", (arg(run, "--audio") ?? "copy") === run.data.audio_choice, "Audio is treated as asked.", "Read it from the command.");
    run.same("cap_unit", arg(run, "--max-mib") ? "MiB" : arg(run, "--max-mb") ? "MB" : "bytes", "The cap's unit is the one asked for.", "Read it from the command.");
  },

  async encode(run) {
    const before = source(run, await run.input());
    named(run);
    const made = await run.world.file(run.data.output) ?? await run.world.file(base(run.data.output));
    if (!made) throw new Unchecked(`${base(run.data.output)} was not found, so the encode could not be measured.`);
    const listed = run.result.artifacts.find((item) => base(item.path) === base(run.data.output));
    const ok = listed && await sha256(made) === listed.sha256 && made.length === listed.bytes;
    run.record("artifacts", ok, "The file on disk is the one the answer describes.", "Hashed it again.", ok ? [] : [{ at: "artifacts", answer: listed?.sha256 ?? null, found: await sha256(made) }]);
    const after = movie(made);
    run.same("actual_bytes", made.length, `The encode is ${made.length.toLocaleString("en")} bytes.`, "Measured the file.");
    run.same("bytes_under_cap", run.data.max_bytes - made.length, "The room to spare is right.", "Subtracted the two sizes.");
    run.test("max_bytes", made.length <= run.data.max_bytes, "It is under the cap.", "Compared the measured size with the cap.");
    lasts(run, "duration_seconds", after);
    streams(run, "streams", after);
    const kept = Math.abs(before.video.seconds - after.video.seconds) <= Math.max(0.15, 2 * before.video.seconds / before.video.samples);
    run.same("validation.within_cap", made.length <= run.data.max_bytes, "The cap check was honest.", "Did it again.");
    run.same("validation.duration_preserved", kept, "Nothing was cut from the end.", "Compared the two running times.");
    run.same("validation.audio_stream_count", after.audio.length, "The audio tracks are all there.", "Counted them.");
  },

  async ladder(run) {
    const film = source(run, await run.input());
    named(run);
    run.same("cap_unit", arg(run, "--max-mib") ? "MiB" : arg(run, "--max-mb") ? "MB" : "bytes", "The cap's unit is the one asked for.", "Read it from the command.");
    const { rungs, sample, budget: spent, source_dimensions: size } = run.data;
    lasts(run, "duration_seconds", film);
    run.same("source_dimensions", { width: film.video.width, height: film.video.height }, "The source size is right.", "Read the sample description.");
    run.same("frame_rate", film.video.samples / film.video.seconds, "The frame rate is right.", "Divided the frames by the time they cover.", { within: 0.02 });
    budget(run, film, run.data.max_bytes);
    run.test(["sample.start_seconds", "sample.seconds"], typeof sample.start_seconds === "number" && sample.seconds <= run.data.duration_seconds + 0.001 && Math.abs(sample.start_seconds * 2 + sample.seconds - run.data.duration_seconds) < 0.003, "The sample is the middle of the film.", "Compared the time before it with the time after.");
    const best = Math.max(...rungs.map((rung) => rung.ssim)), close = rungs.filter((rung) => rung.ssim >= best - 0.001 - 1e-12), pick = close.reduce((a, b) => (b.height > a.height ? b : a));
    run.same("chosen_height", pick.height, "The chosen size scored best.", "Applied the rule to the scores: highest wins, a near tie goes to the larger picture.");
    run.same("chosen_ssim", pick.ssim, "Its score is quoted correctly.", "Compared it with the ladder.");
    run.same("frame_shown", pick.worst_frame, "The frame shown is that size's weakest.", "Compared it with the ladder.");
    rungs.forEach((rung, index) => {
      run.test([`rungs[${index}].width`, `rungs[${index}].height`], rung.height <= size.height && rung.height % 2 === 0 && (rung.height >= size.height - 1 ? rung.width === size.width - size.width % 2 : rung.width % 2 === 0 && Math.abs(rung.width / rung.height - (size.width - size.width % 2) / (size.height - size.height % 2)) < 2 / rung.height), `Rung ${index + 1} keeps the source's shape.`, "Compared the two shapes.");
      run.same(`rungs[${index}].bits_per_pixel`, spent.video_bitrate_bps / (rung.width * rung.height * film.video.samples / film.video.seconds), `Rung ${index + 1} has the stated bits per pixel.`, "Divided the rate by the pixels.", { digits: 4 });
      run.same(`rungs[${index}].frames`, Math.round(sample.seconds * film.video.samples / film.video.seconds), `Rung ${index + 1} was compared on every sampled frame.`, "Counted the frames in the sample.", { within: 1 });
    });
    run.same("audio_choice", arg(run, "--audio") ?? "copy", "Audio is treated as asked.", "Read it from the command.");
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
