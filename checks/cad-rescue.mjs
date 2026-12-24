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
