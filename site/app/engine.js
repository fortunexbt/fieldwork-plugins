// Answers, files and the two workers: one runs the tools, the other runs the checkers.
export const catalog = JSON.parse(document.getElementById('catalog').textContent);
export const plugin = (id) => catalog.plugins.find((item) => item.id === id);

const bytesAt = new Map();
export function load(path) {
  if (!bytesAt.has(path)) bytesAt.set(path, fetch(path).then(async (response) => { if (!response.ok) throw new Error(`${path} did not load (${response.status})`); return new Uint8Array(await response.arrayBuffer()); }).catch((error) => { bytesAt.delete(path); throw error; }));
  return bytesAt.get(path);
}

// One run: what the tool answered, and the files as they were when it finished.
export class Run {
  constructor({ name, argv, result, files, pictures, urls, seconds, live = false, own = false, date, using, exit, stderr }) {
    Object.assign(this, { name, argv, result, stored: files, pictures: pictures ?? {}, urls, seconds, live, own, date, using, exit, stderr, key: `${name} ${crypto.randomUUID?.() ?? Math.random()}` });
  }
  has(name) { return name in this.stored; }
  async file(name) { const item = this.stored[name]; return typeof item === 'string' ? load(item) : item ?? null; }
  async text(name) { return new TextDecoder().decode(await this.file(name)); }
  names() { return Object.keys(this.stored); }
}

const recorded = new Map();
export function recording(id) {
  if (!recorded.has(id)) recorded.set(id, fetch(`recorded/${id}.json`).then((response) => response.json()).then((saved) => new Map(saved.runs.map((run) => [run.name, new Run({ ...run, date: saved.recorded, using: saved.with })]))));
  return recorded.get(id);
}

function client(url) {
  let worker, next = 0;
  const waiting = new Map();
  return (message, { onStep, onText } = {}, transfer = []) => new Promise((resolve, reject) => {
    if (!worker) {
      worker = new Worker(new URL(url, document.baseURI), { type: 'module' });
      worker.onmessage = ({ data }) => {
        const call = waiting.get(data.id);
        if (!call) return;
        if (data.type === 'progress') call.onText?.(data.text);
        else if (data.type === 'step') call.onStep?.(data);
        else { waiting.delete(data.id); if (data.type === 'error') call.reject(new Error(data.message)); else call.resolve(data.value); }
      };
      worker.onerror = (event) => { for (const call of waiting.values()) call.reject(new Error(event.message || 'The worker did not start.')); waiting.clear(); worker = null; };
    }
    const id = next += 1;
    waiting.set(id, { resolve, reject, onStep, onText });
    worker.postMessage({ ...message, id }, transfer);
  });
}
const tools = client('run/worker.js'), checks = client('run/check-worker.js');

export async function execute(id, steps, files, { folder, onText, own = false, extra = {} }) {
  const { demo } = plugin(id), runs = new Map();
  await tools({ type: 'run', plugin: id, steps, files, folder, requires: demo.requires, needs: demo.needs, ...extra }, {
    onText, onStep: (step) => runs.set(step.name, new Run({ ...step, live: true, own })),
  });
  return runs;
}

const sent = new Set();
export async function check(id, run, { result = run.result, says } = {}) {
  let world;
  if (!sent.has(run.key)) {
    sent.add(run.key);
    world = { files: run.stored, urls: run.live ? null : run.urls ?? null };
  }
  return checks({ type: 'check', plugin: id, key: run.key, world, result, says });
}
export const trace = (id, result, sentence) => checks({ type: 'trace', plugin: id, result, sentence });

// Leaves that change on every run and say nothing about the file.
const passing = /(^|\.)(created_at_utc|root|receipt|input|output|source_file|path|file_id|plan_sha256|date|age|age_seconds|may_stay_cached_seconds|x-cache|x-served-by|content-length)(\.|\[|$)/;
export function differences(a, b, path = '') {
  if (passing.test(path)) return [];
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b ? [] : [path.replace(/^\./, '').replace(/\.\d+(?=\.|$)/g, '')];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) => differences(a[key], b[key], `${path}.${key}`));
}
