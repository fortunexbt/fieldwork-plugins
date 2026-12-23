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
