export function h(tag, attributes = {}, ...children) {
  const svg = tag.startsWith('svg:');
  const node = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag.slice(4)) : document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'class') node.setAttribute('class', value);
    else if (name === 'style' && typeof value === 'object') for (const [key, item] of Object.entries(value)) node.style.setProperty(key, item);
    else if (name in node && !svg && typeof value !== 'string') node[name] = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat(3).filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
export const count = (value) => Number(value).toLocaleString('en-GB');
export const plural = (value, one, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;
export const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const narrow = matchMedia('(max-width: 760px)');
export function size(bytes) {
  if (bytes < 1000) return plural(bytes, 'byte');
  if (bytes < 1e6) return `${(bytes / 1e3).toFixed(bytes < 1e5 ? 1 : 0)} kB`;
  return `${(bytes / 1e6).toFixed(bytes < 1e8 ? 2 : 0)} MB`;
}
export const at = (root, path) => path.split(/[.[\]]+/).filter(Boolean).reduce((value, key) => value?.[key], root);
export function put(root, path, value) {
  const keys = path.split(/[.[\]]+/).filter(Boolean), last = keys.pop();
  keys.reduce((node, key) => node[key], root)[last] = value;
}

// A canvas that keeps its pixels sharp and redraws when its box changes size.
export function canvas(draw, label) {
  const node = h('canvas', { role: 'img', 'aria-label': label });
  let width = 0, height = 0, waiting = false;
  const paint = () => {
    waiting = false;
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio || 1, 2.5), context = node.getContext('2d');
    if (node.width !== Math.round(width * ratio)) { node.width = Math.round(width * ratio); }
    if (node.height !== Math.round(height * ratio)) { node.height = Math.round(height * ratio); }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    draw(context, width, height);
  };
  const redraw = () => { if (!waiting) { waiting = true; requestAnimationFrame(paint); } };
  new ResizeObserver(([entry]) => { ({ width, height } = entry.contentRect); redraw(); }).observe(node);
  return { node, redraw };
}

// Follow a pointer from press to release, with keyboard-free callbacks in local pixels.
export function drag(node, move, done) {
  node.addEventListener('pointerdown', (event) => {
    if (event.button) return;
    node.setPointerCapture(event.pointerId);
    const report = (now) => { const box = node.getBoundingClientRect(); move({ x: now.clientX - box.left, y: now.clientY - box.top, dx: now.clientX - event.clientX, dy: now.clientY - event.clientY, box, event: now, first: now === event }); };
    report(event);
    const stop = () => { node.removeEventListener('pointermove', report); node.removeEventListener('pointerup', stop); node.removeEventListener('pointercancel', stop); done?.(); };
    node.addEventListener('pointermove', report);
    node.addEventListener('pointerup', stop);
    node.addEventListener('pointercancel', stop);
  });
}

export async function copy(text, button) {
  const before = button.textContent;
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; } catch { button.textContent = 'Select and copy it by hand'; }
  setTimeout(() => { button.textContent = before; }, 1600);
}
export function save(name, bytes, type = 'application/octet-stream') {
  const link = h('a', { href: URL.createObjectURL(new Blob([bytes], { type })), download: name.split('/').at(-1) });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

export const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
