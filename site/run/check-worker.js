// Runs the checkers away from the page. They are the same files the plugins ship.
const BASE = new URL('../', self.location.href);
const modules = new Map(), worlds = new Map(), fetched = new Map();

const module = (id) => { if (!modules.has(id)) modules.set(id, import(new URL(`check/${id}.mjs`, BASE))); return modules.get(id); };
async function bytes(path) {
  if (!fetched.has(path)) fetched.set(path, fetch(new URL(path, BASE)).then(async (response) => { if (!response.ok) throw new Error(`${path} did not load`); return new Uint8Array(await response.arrayBuffer()); }));
  return fetched.get(path);
}

function world({ files, urls }) {
  const read = (item) => (typeof item === 'string' ? bytes(item) : item);
  return {
    async file(path) {
      const name = path in files ? path : Object.keys(files).find((file) => String(path).endsWith(`/${file}`));
      return name === undefined ? null : read(files[name]);
    },
    async list(path) {
      const folder = String(path).split('/').at(-1), inside = Object.keys(files).filter((file) => file.startsWith(`${folder}/`)).map((file) => file.slice(folder.length + 1)).filter((file) => !file.includes('/'));
      return inside.length ? inside : null;
    },
    async get(url) {
      if (urls?.[url]) return { status: urls[url].status, bytes: await bytes(urls[url].file) };
      const response = await fetch(url, { cache: 'no-store' });
      return { status: response.status, url: response.url, bytes: new Uint8Array(await response.arrayBuffer()) };
    },
  };
}

self.onmessage = async ({ data }) => {
  const { id, type, plugin, key, result, says, sentence } = data;
  try {
    if (data.world) worlds.set(key, world(data.world));
    const { check, trace } = await module(plugin);
    self.postMessage({ id, type: 'done', value: type === 'trace' ? trace(result, sentence) : await check(result, worlds.get(key), { says }) });
  } catch (error) {
    self.postMessage({ id, type: 'error', message: String(error?.message ?? error) });
  }
};
