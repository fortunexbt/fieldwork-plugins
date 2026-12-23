import { count, h } from '../lib.js';

export const accepts = 'The file you built, plus the address it should be served from. The site must allow other pages to read it, or the browser will refuse.';
export const types = '';
export const fields = [{ name: 'url', label: 'Live address', type: 'url', placeholder: 'https://example.com/app.js' }];
export function own(files, { url }) {
  if (!/^https:\/\//.test(url)) return { error: 'Give the https address the file is served from.' };
  const [name, ...older] = Object.keys(files);
  return { steps: [{ name: 'match', argv: ['verify', '--url', url, '--asset', name, ...older.flatMap((file) => ['--previous', file])] }], files };
}

const NAMES = { stale: 'Version 314.0.6 is live', match: 'Version 314.0.7 is live', older: 'Version 314.0.0 is live' };
export async function mount(host, runs, api) {
  const names = [...runs.keys()];
  const picks = names.length > 1 && h('div', { class: 'picks', role: 'group', 'aria-label': 'What the address serves' }, names.map((name) => h('button', { type: 'button', 'data-run': name, onclick: () => draw(name) }, NAMES[name] ?? name)));
  const stage = h('div', { class: 'bytes' });
  host.append(h('div', { class: 'above' }, h('h3', {}, 'Your file, piece by piece'), picks), stage);

  async function draw(name) {
    api.show(name);
    picks && picks.querySelectorAll('button').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.run === name)));
    const run = runs.get(name), [resource] = run.result.data.resources, { comparison, diagnosis, cache } = resource;
    if (!comparison) { stage.replaceChildren(h('p', { class: 'readout' }, run.result.summary), h('ul', { class: 'plain' }, (resource.reasons ?? []).map((reason) => h('li', {}, reason)))); return; }
    const args = run.argv, expected = await run.file(args[args.indexOf('--asset') + 1]), cells = 640, step = expected.length / cells;
    const lost = new Uint8Array(cells);
    for (const [from, length, present] of comparison.regions) if (!present) lost.fill(1, Math.floor(from / step), Math.max(Math.floor(from / step) + 1, Math.ceil((from + length) / step)));
    const first = comparison.first_difference, peek = h('pre', { class: 'peek' });
    const map = h('div', { class: 'map', role: 'img', 'aria-label': `${count(comparison.shared_bytes)} of ${count(comparison.expected_bytes)} bytes are in the live file.` }, Array.from(lost, (bad, index) => h('i', { class: bad ? 'lost' : '', style: { '--turn': index } })));
    const show = (index) => {
      const from = Math.max(0, Math.floor(index * step)), piece = new TextDecoder().decode(expected.subarray(from, from + 160));
      peek.replaceChildren(h('b', {}, `Byte ${count(from)}, ${lost[index] ? 'not in the live file' : 'also in the live file'}`), '\n', piece.replace(/\s+/g, ' '));
      map.querySelector('.here')?.classList.remove('here');
      map.children[index].classList.add('here');
    };
    const pick = (event) => { const index = [...map.children].indexOf(document.elementFromPoint(event.clientX, event.clientY)); if (index >= 0) show(index); };
    map.addEventListener('pointermove', pick);
    map.addEventListener('pointerdown', pick);
    stage.replaceChildren(map, h('p', { class: 'readout' }, diagnosis ? diagnosis.detail : 'Every byte is live.', diagnosis && h('span', {}, ` ${diagnosis.next_step}`)),
      first && h('dl', { class: 'versus' }, h('div', {}, h('dt', {}, `Yours, at byte ${count(first.offset)}`), h('dd', {}, first.expected)), h('div', {}, h('dt', {}, 'Live, at the same byte'), h('dd', {}, first.served))),
      h('div', { class: 'split' }, peek, cache && h('p', { class: 'note' }, `Its cache rule lets this copy live another ${count(Math.round(cache.may_stay_cached_seconds / 86400))} days, so publishing again under the same address may not show.`)));
    show(first ? Math.min(cells - 1, Math.floor(first.offset / step)) : 0);
  }
  await draw(names[0]);
}
