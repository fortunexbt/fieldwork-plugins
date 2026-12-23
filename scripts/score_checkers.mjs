// Plants wrong answers and counts how many each checker catches.
//
// Every recorded answer is true: its checker must accept it first. Then one value at a
// time is changed and the checker is asked again. Up to SAMPLES places are tried for each
// field, so a field with six hundred entries counts no more than a field with one.
//
//   node scripts/score_checkers.mjs [--only ID]  score every plugin, or one
//   node scripts/score_checkers.mjs --publish    put the scores in site/recorded/scores.json
//   node scripts/score_checkers.mjs --check      only make sure every recorded answer holds
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SAMPLES = 6;
const args = process.argv.slice(2), only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const load = async (path) => JSON.parse(await readFile(ROOT + path, "utf8"));

let state = 1;
const random = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
const pick = (list, count) => { const rest = [...list], out = []; while (rest.length && out.length < count) out.push(rest.splice(Math.floor(random() * rest.length), 1)[0]); return out; };

function* places(value, path = []) {
  if (value !== null && typeof value === "object") {
    if (Array.isArray(value)) yield { path, value };
    for (const key of Object.keys(value)) yield* places(value[key], [...path, Array.isArray(value) ? Number(key) : key]);
  } else yield { path, value };
}
const name = (path) => path.map((key) => (typeof key === "number" ? "[]" : `.${key}`)).join("").replace(/^\./, "");

function lies(value) {
  if (typeof value === "number") {
    const digits = (String(value).split(".")[1] ?? "").length, step = 10 ** -digits;
    const list = [["last digit", Number((value + step).toFixed(digits))], ["times ten", value * 10], ["sign", -value], ["one percent", digits ? Number((value * 1.01).toFixed(digits)) : Math.round(value * 1.01)], ["removed", null]];
    return list.filter(([, lie]) => !Object.is(lie, value) && !(lie === 0 && value === 0));
  }
  if (typeof value === "boolean") return [["flipped", !value], ["removed", null]];
  if (typeof value === "string") {
    const digit = value.search(/\d(?=\D*$)/);
    return [["last character", `${value.slice(0, -1)}${value.endsWith("x") ? "y" : "x"}`], ...(digit >= 0 ? [["last digit", `${value.slice(0, digit)}${(Number(value[digit]) + 1) % 10}${value.slice(digit + 1)}`]] : []), ["removed", null]];
  }
  if (Array.isArray(value)) return value.length ? [["one entry dropped", value.slice(0, -1)], ["one entry doubled", [...value, value[0]]], ...(value.length > 1 && JSON.stringify(value[0]) !== JSON.stringify(value[1]) ? [["two entries swapped", [value[1], value[0], ...value.slice(2)]]] : [])] : [["one entry made up", [1]]];
  return [["made up", 1]];
}
function changed(result, path, lie) {
  const copy = structuredClone(result);
  let at = copy.data;
  for (const key of path.slice(0, -1)) at = at[key];
  at[path.at(-1)] = lie;
  return copy;
}

export async function worldOf(run) {
  const bytes = {}, stored = (path) => ROOT + (path.startsWith("samples/") ? path : `site/${path}`);
  for (const [file, path] of Object.entries(run.files)) bytes[file] = new Uint8Array(await readFile(stored(path)));
  const urls = {};
  for (const [url, item] of Object.entries(run.urls ?? {})) urls[url] = { status: item.status, bytes: new Uint8Array(await readFile(stored(item.file))) };
  const find = (path) => bytes[path] ?? Object.entries(bytes).find(([file]) => String(path).endsWith(`/${file}`))?.[1] ?? null;
  return {
    file: async (path) => find(path),
    list: async (path) => { const folder = String(path).split("/").at(-1); const files = Object.keys(bytes).filter((file) => file.startsWith(`${folder}/`)).map((file) => file.slice(folder.length + 1)).filter((file) => !file.includes("/")); return files.length ? files : null; },
    get: async (url) => { if (!urls[url]) throw new Error("not recorded"); return urls[url]; },
  };
}

// Adds up what this script and plant_bugs.py left in .artifacts.
async function publish() {
  const scores = { plugins: {}, bugs: {} }, add = (list, key) => list.reduce((sum, item) => sum + item[key], 0), parts = await readdir(`${ROOT}.artifacts/bugs`);
  for (const { id } of catalog.plugins) {
    scores.plugins[id] = await load(`.artifacts/scores/${id}.json`);
    const mine = await Promise.all(parts.filter((name) => name.startsWith(`${id}-`)).map((name) => load(`.artifacts/bugs/${name}`))), count = Number(parts.find((name) => name.startsWith(`${id}-`))?.match(/of(\d+)/)[1]);
    if (mine.length !== count || new Set(mine.map((item) => item.seed)).size !== 1) throw new Error(`${id}: the planted bugs are incomplete or from different rounds`);
    scores.bugs[id] = { seed: mine[0].seed, command: mine[0].command, ...Object.fromEntries(["planted", "stopped", "same", "caught", "missed"].map((key) => [key, add(mine, key)])), misses: mine.flatMap((item) => item.misses).sort() };
  }
  const all = Object.values(scores.plugins), bugs = Object.values(scores.bugs);
  scores.total = { ...Object.fromEntries(["planted", "caught", "missed", "declared"].map((key) => [key, add(all, key)])), text: { planted: add(all.map((item) => item.text), "planted"), caught: add(all.map((item) => item.text), "caught") }, bugs: { planted: add(bugs, "planted"), changed: add(bugs, "caught") + add(bugs, "missed"), caught: add(bugs, "caught") } };
  await writeFile(`${ROOT}site/recorded/scores.json`, `${JSON.stringify(scores, null, 1)}\n`);
  console.log(scores.total);
}

const catalog = await load("catalog.json");
if (args.includes("--publish")) { await publish(); process.exit(0); }
await mkdir(`${ROOT}.artifacts/scores`, { recursive: true });
let failed = false;
for (const { id } of catalog.plugins) {
  if (only && id !== only) continue;
  const { check } = await import(`${ROOT}plugins/${id}/skills/${id}/scripts/check.mjs`), { runs } = await load(`site/recorded/${id}.json`);
  const score = { answers: 0, planted: 0, caught: 0, missed: 0, declared: 0, misses: {}, text: { planted: 0, caught: 0 } };
  for (const run of runs) {
    const world = await worldOf(run), truth = await check(run.result, world);
    if (truth.verdict !== "holds") { failed = true; console.error(`${id} ${run.name}: the recorded answer is ${truth.verdict}`, truth.note ?? "", JSON.stringify(truth.claims.filter((claim) => claim.verdict === "broken")).slice(0, 700)); continue; }
    score.answers += 1;
    if (args.includes("--check")) continue;
    if (run.name.startsWith("ladder-") && run.name !== "ladder-400000") continue; // Five ladders, one shape of answer.
    const open = new Set(truth.not_checked), fields = Map.groupBy(places(run.result.data), (place) => name(place.path) + (Array.isArray(place.value) ? ".length" : ""));
    for (const [field, list] of fields) {
      if (!field) continue;
      for (const place of pick(list, SAMPLES)) for (const [kind, lie] of lies(place.value)) {
        const { verdict } = await check(changed(run.result, place.path, lie), world);
        score.planted += 1;
        if (verdict === "broken") score.caught += 1;
        else if (open.has(field)) { score.declared += 1; (score.open ??= {})[`${run.result.command} ${field}`] = true; }
        else { score.missed += 1; const key = `${run.result.command} ${field}, ${kind}`; score.misses[key] = (score.misses[key] ?? 0) + 1; }
      }
    }
    // What an agent might say: each sentence of the answer with one number changed.
    for (const sentence of [run.result.summary, ...run.result.explain.map((item) => item.claim)]) {
      for (const match of sentence.matchAll(/(?<![\w.])\d[\d,]*(?:\.\d+)?/g)) {
        const digits = match[0].replace(/,/g, ""), last = digits.length - 1, wrong = digits.slice(0, last) + ((Number(digits[last]) + 3) % 10);
        const { verdict } = await check(run.result, world, { says: sentence.slice(0, match.index) + wrong + sentence.slice(match.index + match[0].length) });
        score.text.planted += 1;
        if (verdict === "broken") score.text.caught += 1;
      }
    }
  }
  score.open = Object.keys(score.open ?? {});
  if (args.includes("--check")) continue;
  await writeFile(`${ROOT}.artifacts/scores/${id}.json`, JSON.stringify(score));
  console.log(`${id}: ${score.caught} of ${score.planted} wrong answers caught, ${score.missed} missed, ${score.declared} in ${score.open.length} fields listed as not checked; ${score.text.caught} of ${score.text.planted} wrong sentences caught`);
  if (only) { console.log(score.misses); console.log(score.open.join("\n")); }
}
if (args.includes("--check")) console.log(failed ? "Some recorded answers do not hold." : "Every recorded answer holds.");
process.exit(failed ? 1 : 0);
