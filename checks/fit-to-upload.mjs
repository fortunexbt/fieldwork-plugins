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
