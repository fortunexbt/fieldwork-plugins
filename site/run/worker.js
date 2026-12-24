// Runs the plugin command-line tools in Pyodide, off the main thread. Files the page
// hands over go into this worker's memory and nowhere else.
import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/pyodide.mjs';

const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/';
const FFMPEG = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/';
const BASE = new URL('../', self.location.href);

let booting, media;
const tools = new Map();
const say = (id, text) => self.postMessage({ id, type: 'progress', text });

function boot(id) {
  booting ??= (async () => {
    say(id, 'Loading Python');
    const runtime = await loadPyodide({ indexURL: PYODIDE });
    const { FS } = runtime;
    // Two names for one file, which is all a hard link is.
    self.shareFile = (from, to) => {
      const source = FS.lookupPath(from).node, target = FS.lookupPath(to).node;
      target.contents = source.contents;
      target.usedBytes = source.usedBytes;
      target.mode = source.mode;
      target.id = source.id;
      for (const time of ['atime', 'mtime', 'ctime']) if (time in source) target[time] = source[time];
    };
    self.runMedia = (program, args, folder) => runMedia(FS, program, JSON.parse(args), folder);
    runtime.runPython(await (await fetch(new URL('run/harness.py', BASE))).text());
    return runtime;
  })();
  return booting;
}

async function loadMedia(id) {
  if (media) return;
  say(id, 'Loading FFmpeg, 32 MB');
  const { default: create } = await import(`${FFMPEG}ffmpeg-core.js`);
  const core = await create({ mainScriptUrlOrBlob: `${FFMPEG}ffmpeg-core.js#${btoa(JSON.stringify({ wasmURL: `${FFMPEG}ffmpeg-core.wasm`, workerURL: '' }))}` });
  media = { core, sent: new Map() };
}

function walk(FS, folder, out = []) {
  for (const name of FS.readdir(folder)) {
    if (name === '.' || name === '..') continue;
    const path = `${folder}/${name}`, { mode } = FS.stat(path);
    if (FS.isDir(mode)) walk(FS, path, out); else if (FS.isFile(mode)) out.push(path);
  }
  return out;
}
const stamp = (FS, path) => { const { size, mtime } = FS.stat(path); return `${size} ${+mtime}`; };

// FFmpeg has its own memory, so the working folder is copied across before a run and
// whatever changed is copied back after it.
function runMedia(FS, program, args, folder) {
  const { core, sent } = media, lines = { stdout: [], stderr: [] };
  const roots = [folder, '/tmp'].filter((path) => FS.analyzePath(path).exists);
  const make = (target, path) => { let at = ''; for (const part of path.split('/').slice(1, -1)) { at += `/${part}`; if (!target.analyzePath(at).exists) target.mkdir(at); } };
  for (const path of roots.flatMap((root) => walk(FS, root))) {
    const now = stamp(FS, path);
    if (sent.get(path) === now) continue;
    make(core.FS, path);
    core.FS.writeFile(path, FS.readFile(path));
    sent.set(path, now);
  }
  const folders = (root) => { for (const name of FS.readdir(root)) if (name !== '.' && name !== '..' && FS.isDir(FS.stat(`${root}/${name}`).mode)) { make(core.FS, `${root}/${name}/x`); folders(`${root}/${name}`); } };
  for (const root of roots) { make(core.FS, `${root}/x`); folders(root); }
  core.FS.chdir(folder);
  const before = new Map(roots.flatMap((root) => walk(core.FS, root)).map((path) => [path, stamp(core.FS, path)]));
  core.setLogger(({ type, message }) => (type === 'stdout' ? lines.stdout : lines.stderr).push(message));
  core.setTimeout(-1);
  let code;
  try { code = program === 'ffprobe' ? core.ffprobe(...args) : core.exec(...args); } catch (error) { lines.stderr.push(String(error)); code = 1; }
  // This build of ffprobe never sets its exit code, so its error messages decide.
  code = program === 'ffprobe' ? Number(lines.stderr.length > 0) : core.ret ?? code;
  core.reset();
  for (const path of roots.flatMap((root) => walk(core.FS, root))) {
    if (before.get(path) === stamp(core.FS, path)) continue;
    make(FS, path);
    FS.writeFile(path, core.FS.readFile(path));
    sent.set(path, stamp(FS, path));
  }
  return JSON.stringify({ code, out: lines.stdout.join('\n'), err: `${lines.stderr.join('\n')}\n` });
}

async function run({ id, plugin, steps, files, folder, requires = [], needs }) {
  const runtime = await boot(id), { FS } = runtime;
  if (requires.length) {
    say(id, `Loading ${requires.join(', ')}`);
    await runtime.loadPackage('micropip');
    await runtime.pyimport('micropip').install(runtime.toPy(requires));
  }
  if (needs === 'ffmpeg') await loadMedia(id);
  runtime.globals.get('prepare')(needs === 'ffmpeg');
  if (!tools.has(plugin)) {
    const source = await (await fetch(new URL(`cli/${plugin}.py`, BASE))).text();
    runtime.globals.get('install')(plugin, source);
    tools.set(plugin, source);
  }
  const work = `/work/${folder}`;
  FS.mkdirTree(work);
  for (const [path, bytes] of Object.entries(files ?? {})) {
    FS.mkdirTree(`${work}/${path}`.replace(/\/[^/]*$/, ''));
    FS.writeFile(`${work}/${path}`, bytes);
  }
  FS.chdir(work);
  for (const { name, argv, folders = [] } of steps) {
    say(id, 'Running the tool');
    folders.forEach((path) => FS.mkdirTree(`${work}/${path}`));
    const done = JSON.parse(runtime.globals.get('run')(plugin, JSON.stringify([...argv, '--json', '--explain'])));
    let result = null;
    try { result = JSON.parse(done.stdout); } catch { /* The page shows what the tool printed instead. */ }
    const after = {};
    for (const path of walk(FS, work)) after[path.slice(work.length + 1)] = FS.readFile(path);
    self.postMessage({ id, type: 'step', name, argv, exit: done.exit, seconds: done.seconds, result, stderr: done.stderr, files: after }, [...new Set(Object.values(after).map((bytes) => bytes.buffer))]);
  }
  self.postMessage({ id, type: 'done' });
}

// All runs share one interpreter, so they happen one at a time.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try { if (data.type === 'boot') { await boot(data.id); self.postMessage({ id: data.id, type: 'done' }); } else await run(data); } catch (error) { self.postMessage({ id: data.id, type: 'error', message: String(error?.message ?? error) }); }
  });
};
