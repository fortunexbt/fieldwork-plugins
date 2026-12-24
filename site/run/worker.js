// Runs the plugin command-line tools in Pyodide, off the main thread. Files the page
// hands over go into this worker's memory and nowhere else.
import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/pyodide.mjs';

const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/';
const BASE = new URL('../', self.location.href);

let booting;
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
    runtime.runPython(await (await fetch(new URL('run/harness.py', BASE))).text());
    return runtime;
  })();
  return booting;
}

function walk(FS, folder, out = []) {
  for (const name of FS.readdir(folder)) {
    if (name === '.' || name === '..') continue;
    const path = `${folder}/${name}`, { mode } = FS.stat(path);
    if (FS.isDir(mode)) walk(FS, path, out); else if (FS.isFile(mode)) out.push(path);
  }
  return out;
}

async function run({ id, plugin, steps, files, folder, requires = [] }) {
  const runtime = await boot(id), { FS } = runtime;
  if (requires.length) {
    say(id, `Loading ${requires.join(', ')}`);
    await runtime.loadPackage('micropip');
    await runtime.pyimport('micropip').install(runtime.toPy(requires));
  }
  runtime.globals.get('prepare')();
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
  for (const { name, argv } of steps) {
    say(id, 'Running the tool');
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
