import { clamp, count, drag, h, plural } from '../lib.js';

export const accepts = 'A DXF drawing. DWG needs a converter that does not run in a browser; the installed plugin can use one.';
export const types = '.dxf';
export function own(files) {
  const [name] = Object.keys(files);
  return { steps: [{ name: 'recover', argv: ['recover', '--input', name, '--output', 'repaired.dxf', '--preview', 'repaired.svg'] }, { name: 'inspect', argv: ['inspect', '--input', name] }, { name: 'preview', argv: ['preview', '--input', name, '--output', 'drawing.svg'] }], files };
}
const TITLES = { GROUP_CODE_TYPO: 'A letter in a group code', NUMBER_WITH_SUFFIX: 'A unit written after a number', DECIMAL_COMMA: 'A decimal comma', DUPLICATE_HANDLE: 'Two entities, one handle', CUT_OFF_ENTITY: 'The file stops mid-entity', MISSING_SECTION_END: 'A section that never ends', INVALID_COLOR_INDEX: 'A colour that does not exist' };

export async function mount(host, runs, api) {
  const recovered = runs.get('recover')?.result, good = recovered?.data?.repairs?.length ? runs.get('recover') : runs.get('preview') ?? runs.get('recover'), repairs = recovered?.data?.repairs ?? [];
  api.show(repairs.length ? 'recover' : 'inspect');
  const name = good && ['repaired.svg', 'drawing.svg'].find((file) => good.has(file));
  if (!name) { host.append(h('p', { class: 'readout' }, runs.get('inspect')?.result.summary ?? recovered?.summary)); return; }
  // The preview comes from the tool, but only plain shapes and numbers are taken from it.
  const parsed = new DOMParser().parseFromString(await good.text(name), 'image/svg+xml'), box = parsed.documentElement.getAttribute('viewBox').split(/\s+/).map(Number);
  const flip = parsed.querySelector('g')?.getAttribute('transform') ?? '', shapes = h('svg:g', { transform: /^[\w\s().,-]*$/.test(flip) ? flip : '' });
  for (const item of parsed.querySelectorAll('path,circle,line,polyline,polygon,ellipse')) {
    const shape = h(`svg:${item.localName}`, { class: item.dataset.repair ? 'fixed' : 'sound', 'vector-effect': 'non-scaling-stroke' });
    for (const key of ['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'points', 'transform']) if (item.hasAttribute(key)) shape.setAttribute(key, item.getAttribute(key));
    for (const key of ['handle', 'layer', 'repair', 'type']) if (item.dataset[key]) shape.dataset[key] = item.dataset[key];
    shapes.append(shape);
  }
  const extents = { ...box }, pin = h('svg:g', { class: 'pin' }), drawing = h('svg:svg', { class: 'drawing', viewBox: box.join(' '), role: 'img', 'aria-label': `${plural(shapes.childElementCount, 'entity', 'entities')}, ${repairs.length} repairs in red.` }, shapes, pin);
  const view = [...box], home = () => { for (let index = 0; index < 4; index += 1) view[index] = extents[index]; set(); }, set = () => drawing.setAttribute('viewBox', view.join(' '));
  const zoom = (factor, x = 0.5, y = 0.5) => { const next = clamp(view[2] / factor, box[2] / 60, box[2]), ratio = next / view[2]; view[0] += view[2] * (1 - ratio) * x; view[1] += view[3] * (1 - ratio) * y; view[2] *= ratio; view[3] *= ratio; set(); };
  drawing.addEventListener('wheel', (event) => { if (!event.ctrlKey && !event.metaKey) return; event.preventDefault(); const at = drawing.getBoundingClientRect(); zoom(Math.exp(-event.deltaY / 120), (event.clientX - at.left) / at.width, (event.clientY - at.top) / at.height); }, { passive: false });
  let held;
  drag(drawing, ({ dx, dy, box: frame, first }) => { if (first) held = [...view]; const unit = Math.max(held[2] / frame.width, held[3] / frame.height); view[0] = held[0] - dx * unit; view[1] = held[1] - dy * unit; set(); });
  const said = h('p', { class: 'readout', 'aria-live': 'polite' }, repairs.length ? 'Pick a repair to see where it is.' : runs.get('inspect').result.summary);
  const pick = (repair, button) => {
    list.querySelectorAll('button').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
    shapes.querySelectorAll('.lit').forEach((item) => item.classList.remove('lit'));
    const shape = repair.handle && shapes.querySelector(`[data-handle="${CSS.escape(repair.handle)}"]`);
    shape?.classList.add('lit');
    pin.replaceChildren();
    if (repair.at) { const [x, y] = [repair.at[0], -repair.at[1]], reach = box[2] / 34; pin.append(h('svg:circle', { cx: x, cy: y, r: reach, 'vector-effect': 'non-scaling-stroke' })); }
    said.textContent = `${repair.line ? `Line ${count(repair.line)}: ` : ''}${repair.message}`;
  };
  const list = h('ol', { class: 'repairs' }, repairs.map((repair) => h('li', {}, h('button', { type: 'button', onclick(event) { pick(repair, event.currentTarget); } }, h('b', {}, TITLES[repair.code] ?? repair.message),
    h('span', {}, repair.outcome === 'dropped' ? 'could not be saved' : repair.before !== null && repair.after !== null ? h('code', {}, h('del', {}, repair.before), ' ', h('ins', {}, repair.after)) : 'repaired')))));
  host.append(h('div', { class: 'above' }, h('h3', {}, repairs.length ? 'The repaired drawing, with every repair in red' : 'The drawing'), h('div', { class: 'picks' }, h('button', { type: 'button', onclick: () => zoom(1.6) }, 'Closer'), h('button', { type: 'button', onclick: home }, 'Whole drawing'))),
    h('div', { class: 'draft' }, h('div', { class: 'sheet' }, drawing), repairs.length > 0 && list), said);
}
