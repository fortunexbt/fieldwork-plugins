import { LAYOUTS } from './layout.js';
import { calm, h, narrow, size } from './lib.js';
import { catalog, recording } from './engine.js';

export const SHORT = { 'frame-lab': 'Frame Lab', 'fit-to-upload': 'Fit to Upload', tablebeam: 'Tablebeam', shipproof: 'ShipProof', 'safe-tidy': 'Safe Tidy', 'cad-rescue': 'CAD Rescue', 'ci-spend-check': 'CI Spend Check', 'asset-check': 'Asset Check' };
export const JOBS = { 'frame-lab': 'Finds the slow frames an average hides', 'fit-to-upload': 'Fits a video under an upload limit', tablebeam: 'Adds up a table without rounding', shipproof: 'Proves the live file is the one you built', 'safe-tidy': 'Sorts a folder, with a way back', 'cad-rescue': 'Repairs a drawing that will not open', 'ci-spend-check': 'Finds the failure you keep paying for', 'asset-check': 'Weighs a 3D model before you ship it' };

const round = (radius, degrees) => [radius * Math.sin(degrees * Math.PI / 180), -radius * Math.cos(degrees * Math.PI / 180)];
const text = (x, y, value, attributes = {}) => h('svg:text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central', ...attributes }, value);

// The faces show recorded results, drawn over the rendered instruments in millimetres.
const FACES = {
  'frame-lab'({ result }) {
    const turn = (ms) => -52 + 104 * Math.log2(Math.max(1, ms)) / 5, dial = h('svg:g', { class: 'dial', transform: 'translate(0 5)' });
    dial.append(h('svg:path', { class: 'zone', d: `M${round(51, turn(16.67))} A51 51 0 0 1 ${round(51, 52)}` }), h('svg:path', { class: 'scale', d: `M${round(47, -52)} A47 47 0 0 1 ${round(47, 52)}` }));
    for (const ms of [1, 2, 4, 8, 16, 32]) { const [a, b] = [round(47, turn(ms)), round(53.5, turn(ms))]; dial.append(h('svg:line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }), text(...round(60, turn(ms)), ms, { 'font-size': 8 })); }
    const needle = h('svg:g', { class: 'needle' }, h('svg:path', { d: 'M-1.1 6 L-0.35 -52 L0.35 -52 L1.1 6 Z' }), h('svg:circle', { r: 4.4 }));
    dial.append(text(0, -22, 'ms a frame', { 'font-size': 7.4 }), needle);
    // The needle replays the recorded run at its real speed, from each slice's slowest frame.
    const { trace, seconds } = result.data;
    let angle = -40, speed = 0, last = 0;
    return { node: dial, step(now) {
      const slice = trace[Math.floor((now / 1000 % seconds) / seconds * trace.length)], gap = Math.min(0.05, (now - last) / 1000);
      last = now;
      const pull = (turn(slice[2]) - angle) * 420 - speed * 24;
      speed += pull * gap; angle += speed * gap;
      needle.setAttribute('transform', `rotate(${angle.toFixed(2)})`);
    }, rest() { needle.setAttribute('transform', `rotate(${turn(1000 / result.data.lows.slowest_mean_fps)})`); } };
  },
  'ci-spend-check'({ result }) {
    const { timeline, repeat_minutes: lost } = result.data, dial = h('svg:g', { class: 'dial', transform: 'translate(0 8)' });
    timeline.forEach((run, index) => { const at = index * 360 / timeline.length, [a, b] = [round(run.signature === null ? 39 : 34, at), round(43, at)]; dial.append(h('svg:line', { class: run.signature === null ? 'pass' : run.repeat ? 'again' : 'fail', x1: a[0], y1: a[1], x2: b[0], y2: b[1] })); });
    const hand = h('svg:g', { class: 'needle' }, h('svg:path', { d: 'M-0.9 9 L-0.4 -40 L0.4 -40 L0.9 9 Z' }), h('svg:circle', { r: 2.8 }));
    dial.append(text(0, 13, `${lost.toFixed(1)} min`, { 'font-size': 10.5, class: 'strong' }), text(0, 23, 'on repeats', { 'font-size': 6.6 }), hand);
    return { node: dial, step(now) { hand.setAttribute('transform', `rotate(${(now / 1000 * 6) % 360})`); }, rest() { hand.setAttribute('transform', `rotate(${360 * lost / result.data.measured_minutes})`); } };
  },
  'safe-tidy'({ result }) {
    return { node: h('svg:g', { class: 'dial on-black', transform: 'translate(-24 -1.5)' }, text(0, -4, size(result.data.reclaimable_bytes).replace(/\.\d/, ''), { 'font-size': 11, class: 'strong' }), text(0, 7, 'stored twice', { 'font-size': 6.6 })) };
  },
  'asset-check'({ result }) {
    // The balance hangs ring up, so its scale reads downwards.
    const total = result.data.file_footprint.total_asset_bytes, limit = result.data.budgets.bytes.limit, along = (bytes) => -56 + 112 * bytes / 220_000, dial = h('svg:g', { class: 'dial', transform: 'translate(-2 0)' });
    for (let bytes = 0; bytes <= 220_000; bytes += 20_000) dial.append(h('svg:line', { x1: along(bytes), x2: along(bytes), y1: -9.5, y2: bytes % 100_000 ? -5 : -2 }), !(bytes % 100_000) && h('svg:g', { transform: `translate(${along(bytes)} 4.4) rotate(-90)` }, text(0, 0, bytes / 1000, { 'font-size': 6 })));
    dial.append(h('svg:rect', { class: 'zone-fill', x: along(limit), width: along(220_000) - along(limit), y: -11, height: 2.4 }), h('svg:path', { class: 'mark', d: `M${along(total)} -1 l-3 9 h6 Z` }));
    return { node: dial };
  },
};

export async function drawCase(host, open) {
  const faces = new Map();
  const layout = () => LAYOUTS[narrow.matches ? 'tall' : 'wide'];
  const pieces = new Map();
  function place() {
    const { width, height, lip, tools } = layout(), name = narrow.matches ? 'tall' : 'wide', whole = height + 2 * lip;
    host.style.aspectRatio = `${width} / ${whole}`;
    for (const { id } of catalog.plugins) {
      const { box, at, turn, label } = tools[id], piece = pieces.get(id), [left, top, right, bottom] = box;
      const share = { left: left / width, top: top / whole, width: (right - left) / width, height: (bottom - top) / whole };
      for (const [key, value] of Object.entries(share)) piece.style.setProperty(key, `${value * 100}%`);
      const pocket = piece.querySelector('.pocket');
      pocket.style.backgroundImage = `url(art/${name}-empty.webp)`;
      pocket.style.backgroundSize = `${100 / share.width}% ${100 / share.height}%`;
      pocket.style.backgroundPosition = `${100 * share.left / (1 - share.width)}% ${100 * share.top / (1 - share.height)}%`;
      piece.querySelector('.sprite').src = `art/${name}-${id}.webp`;
      const face = piece.querySelector('svg');
      face.setAttribute('viewBox', `${left} ${top} ${right - left} ${bottom - top}`);
      face.firstChild.setAttribute('transform', `translate(${at[0]} ${at[1]}) rotate(${-turn})`);
      const name2 = piece.querySelector('.name');
      name2.style.left = `${100 * (label[0] - left) / (right - left)}%`;
      name2.style.top = `${100 * (label[1] - top) / (bottom - top)}%`;
    }
  }
  for (const { id } of catalog.plugins) {
    const piece = h('a', { class: 'tool', href: `#${id}`, 'data-tool': id, 'aria-label': `${SHORT[id]}. ${JOBS[id]}.`, onclick(event) { if (event.metaKey || event.ctrlKey) return; event.preventDefault(); open(id); } },
      h('span', { class: 'pocket' }), h('span', { class: 'body' }, h('img', { class: 'sprite', alt: '', decoding: 'async', loading: 'lazy' }), h('svg:svg', { 'aria-hidden': 'true' }, h('svg:g', {}))), h('span', { class: 'name' }, SHORT[id]));
    pieces.set(id, piece);
    host.append(piece);
  }
  place();
  narrow.addEventListener('change', place);

  const first = { 'frame-lab': 'measure', 'ci-spend-check': 'analyze', 'safe-tidy': 'inventory', 'asset-check': 'inspect' };
  await Promise.all(Object.entries(first).map(async ([id, name]) => {
    const face = FACES[id]((await recording(id)).get(name));
    pieces.get(id).querySelector('svg > g').append(face.node);
    face.rest?.();
    faces.set(id, face);
  }));
  // Two hands move while the case is on screen, and nothing else does.
  let visible = true, running = false;
  const moving = [...faces.values()].filter((face) => face.step);
  const frame = (now) => { if (!visible || document.hidden || calm.matches || host.closest('[hidden]')) { running = false; return; } for (const face of moving) face.step(now); requestAnimationFrame(frame); };
  const wake = () => { if (!running) { running = true; requestAnimationFrame(frame); } };
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) wake(); }).observe(host);
  document.addEventListener('visibilitychange', wake);
  return { pieces, wake };
}
