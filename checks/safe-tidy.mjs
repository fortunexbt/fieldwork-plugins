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
