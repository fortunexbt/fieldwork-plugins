import { count, h, plural, size } from '../lib.js';

export const accepts = 'A handful of files, or a whole folder. They are copied into this page and sorted there; your own folder is not touched.';
export const types = '';
export const folder = true;
export function own(files) {
  const inside = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [`inbox/${name}`, bytes]));
  return { files: inside, steps: [['inventory', '--root', 'inbox'], ['plan', '--root', 'inbox', '--output', 'plan.json'], ['apply', '--root', 'inbox', '--plan', 'plan.json', '--receipt', 'receipt.json'], ['undo', '--root', 'inbox', '--receipt', 'receipt.json']].map((argv) => ({ name: argv[0], argv })) };
}

const STAGES = [['inventory', 'Found'], ['plan', 'Planned'], ['apply', 'Moved'], ['undo', 'Put back']];
const ROW = 40;
export async function mount(host, runs, api) {
  const inventory = runs.get('inventory').result.data, moves = runs.get('plan')?.result.data.moves ?? [], stages = STAGES.filter(([name]) => runs.has(name) && runs.get(name).result.status !== 'error');
  // Files with the same contents sit together, so a line joins each group once.
  const order = [...inventory.files].sort((a, b) => (a.path.replace(/( copy| ?\(\d+\)| \d)(?=\.)/, '') < b.path.replace(/( copy| ?\(\d+\)| \d)(?=\.)/, '') ? -1 : 1) || a.sha256.localeCompare(b.sha256)).slice(0, 60);
  const twins = new Map(inventory.duplicate_groups.flatMap((group) => group.paths.map((path) => [path, group]))), alike = new Map(inventory.copy_families.flatMap((family) => family.versions.flatMap((version) => version.paths.map((path) => [path, family]))));
  const folders = [...new Set(moves.map((move) => move.destination.split('/')[0]))].sort(), target = new Map(moves.map((move) => [move.source, move.destination]));
  const sorted = [...order].sort((a, b) => ((target.get(a.path) ?? 'zz') < (target.get(b.path) ?? 'zz') ? -1 : 1));
  const heads = new Map();
  let line = 0;
  const place = new Map();
  for (const file of sorted) { const name = (target.get(file.path) ?? '').split('/')[0]; if (!heads.has(name)) { heads.set(name, line); line += 0.9; } place.set(file.path, line); line += 0.9; }
  const tall = Math.max(order.length, line) * ROW + 8;
  const board = h('div', { class: 'tidy', style: { height: `${tall}px` } });
  const wires = h('svg:svg', { class: 'wires', 'aria-hidden': 'true' });
  board.append(wires);
  for (const [name, at] of heads) board.append(h('div', { class: 'folder', style: { top: `${at * ROW}px` } }, name ? `${name}/` : 'Stays'));
  const chips = order.map((file, index) => {
    const twin = twins.get(file.path), family = alike.get(file.path);
    const chip = h('div', { class: `file${twin ? ' twin' : ''}${family ? ' alike' : ''}`, title: `SHA-256 ${file.sha256}` }, h('span', {}, file.path), h('small', {}, twin ? (twin.suggested_keep === file.path ? 'keep this one' : 'same bytes') : family ? 'differs from its twin' : size(file.size_bytes)));
    chip.style.setProperty('--from', `${index * ROW}px`);
    chip.style.setProperty('--to', `${place.get(file.path) * ROW}px`);
    board.append(chip);
    return chip;
  });
  const colours = ['var(--green)', 'var(--blue)', 'var(--plum)', 'var(--orange-ink)'];
  const group = (paths, colour, dashed) => {
    const rows = paths.map((path) => order.findIndex((file) => file.path === path)).filter((index) => index >= 0).sort((a, b) => a - b), middle = (index) => index * ROW + ROW / 2 - 3;
    for (let index = 1; index < rows.length; index += 1) wires.append(h('svg:path', { d: `M4 ${middle(rows[index - 1])} C 34 ${middle(rows[index - 1])} 34 ${middle(rows[index])} 4 ${middle(rows[index])}`, stroke: colour, 'stroke-dasharray': dashed ? '4 5' : undefined }));
  };
  inventory.duplicate_groups.forEach((item, index) => group(item.paths, colours[index % colours.length]));
  inventory.copy_families.forEach((item) => group(item.versions.map((version) => version.paths[0]), 'var(--red)', true));

  const line2 = h('p', { class: 'readout', 'aria-live': 'polite' });
  const texts = {
    inventory: `${plural(inventory.duplicate_groups.length, 'group')} of files hold the same bytes and take ${size(inventory.reclaimable_bytes)} twice. ${inventory.copy_families.length ? `${inventory.copy_families.map((family) => family.name).slice(0, 2).join(' and ')} only looks like a copy: its versions differ.` : ''}`,
    plan: `${plural(moves.length, 'move')} into ${plural(folders.length, 'folder')}. The plan is sealed with a hash, and nothing has moved.`,
    apply: `${plural(runs.get('apply')?.result.data.moves_applied ?? 0, 'file')} moved. The receipt was written first.`,
    undo: `${plural(runs.get('undo')?.result.data.files_restored ?? 0, 'file')} back where they started, with the same bytes.`,
  };
  const slider = h('input', { type: 'range', min: 0, max: stages.length - 1, step: 1, value: 0, 'aria-label': 'Step through the plan', oninput: () => go(Number(slider.value)) });
  const steps = h('div', { class: 'steps' }, stages.map(([, label], index) => h('button', { type: 'button', onclick: () => { slider.value = index; go(index); } }, label)));
  function go(index) {
    const [name] = stages[index];
    board.dataset.stage = name;
    chips.forEach((chip, number) => { chip.style.transitionDelay = `${number * 28}ms`; });
    steps.querySelectorAll('button').forEach((button, number) => button.setAttribute('aria-pressed', String(number === index)));
    line2.textContent = texts[name];
    api.show(name);
  }
  host.append(h('div', { class: 'above' }, h('h3', {}, 'One inbox, before and after')), h('div', { class: 'scrub' }, steps, slider), h('div', { class: 'scroller' }, board), line2,
    h('p', { class: 'note' }, `Solid lines join files with the same SHA-256. A dashed line joins names that look like copies but hold different bytes.${inventory.files.length > 60 ? ` The first 60 of ${count(inventory.files.length)} files are drawn.` : ''}`));
  go(0);
}
