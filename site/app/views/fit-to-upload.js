import { clamp, count, drag, h, size } from '../lib.js';

export const accepts = 'An MP4 or MOV up to about 300 MB. FFmpeg itself, 32 MB of it, is loaded into the page the first time.';
export const types = 'video/*,.mkv';
export const fields = [{ name: 'limit', label: 'Upload limit in MB', type: 'number', placeholder: '10', value: '10', min: '0.1', step: '0.1' }];
export const heavy = true;
export function own(files, { limit }) {
  const [name] = Object.keys(files), cap = Math.round(Number(limit) * 1e6);
  if (!(cap > 20_000)) return { error: 'Give a limit of at least 0.1 MB.' };
  if (files[name].length <= cap) return { error: `${name} is ${size(files[name].length)}, already under that limit. Set a lower one to see the ladder.` };
  return { steps: [{ name: 'ladder', argv: ['ladder', '--input', name, '--max-bytes', String(cap), '--sample-seconds', '2', '--frames-dir', 'frames'], folders: ['frames'] }], files };
}

export async function mount(host, runs, api) {
  const ladders = [...runs.values()].filter((run) => run.result?.command === 'ladder' && run.result.data.rungs).sort((a, b) => a.result.data.max_bytes - b.result.data.max_bytes);
  let at = Math.max(0, ladders.findIndex((run) => run.name === 'ladder-400000')), height = null, wipe = 0.5;
  const links = new Map(), address = async (run, name) => {
    if (run.pictures[name]) return run.pictures[name];
    const key = `${run.key}${name}`;
    if (!links.has(key)) links.set(key, URL.createObjectURL(new Blob([await run.file(`frames/${name}.png`)], { type: 'image/png' })));
    return links.get(key);
  };
  const before = h('img', { alt: 'The source frame', draggable: 'false' }), after = h('img', { alt: 'The same frame, encoded', draggable: 'false' }), tags = [h('span', { class: 'tag left' }, 'Encoded'), h('span', { class: 'tag right' }, 'Source')];
  const handle = h('button', { class: 'wipe', type: 'button', role: 'slider', 'aria-label': 'Compare the encode with the source', 'aria-valuemin': 0, 'aria-valuemax': 100 });
  const frame = h('div', { class: 'frame' }, before, h('div', { class: 'over' }, after), handle, tags);
  const set = (value) => { wipe = clamp(value, 0, 1); frame.style.setProperty('--wipe', `${wipe * 100}%`); handle.setAttribute('aria-valuenow', Math.round(wipe * 100)); };
  drag(frame, ({ x, box }) => set(x / box.width));
  handle.addEventListener('keydown', (event) => { const step = { ArrowLeft: -0.04, ArrowRight: 0.04 }[event.key]; if (step) { event.preventDefault(); set(wipe + step); } });
  const rungs = h('div', { class: 'ladder', role: 'group', 'aria-label': 'Sizes that were encoded' }), said = h('p', { class: 'readout', 'aria-live': 'polite' }), cap = h('output', {});
  const slider = h('input', { type: 'range', min: 0, max: ladders.length - 1, step: 1, value: at, 'aria-label': 'Upload limit', oninput() { at = Number(slider.value); height = null; draw(); } });
  let latest = 0;
  async function draw() {
    const run = ladders[at], { data } = run.result, mine = latest += 1, tall = height ?? data.chosen_height, rung = data.rungs.find((item) => item.height === tall), best = data.rungs.find((item) => item.height === data.chosen_height);
    api.show(run.name);
    cap.textContent = size(data.max_bytes);
    const low = Math.min(...data.rungs.map((item) => item.ssim)) - 0.02, high = Math.max(...data.rungs.map((item) => item.ssim));
    rungs.replaceChildren(...data.rungs.map((item) => h('button', { type: 'button', class: item.height === data.chosen_height ? 'best' : '', 'aria-pressed': String(item.height === tall), style: { '--score': (item.ssim - low) / (high - low) }, onclick() { height = item.height; draw(); } }, h('i', {}), h('b', {}, `${item.width} × ${item.height}`), h('span', {}, item.ssim.toFixed(3)))));
    said.textContent = rung === best ? `${best.width} × ${best.height} keeps the most of the picture under ${size(data.max_bytes)}. ${best.height < data.rungs[0].height ? 'A smaller picture gives each pixel more bits.' : 'There are enough bits for the full size.'}` : `${rung.width} × ${rung.height} scores ${rung.ssim.toFixed(3)}; ${best.width} × ${best.height} scores ${best.ssim.toFixed(3)} with the same ${count(data.budget.video_bytes)} bytes.`;
    const [source, encoded] = await Promise.all([address(run, 'source'), address(run, `rung-${tall}`)]);
    if (mine !== latest) return;
    before.src = source; after.src = encoded;
  }
  host.append(h('div', { class: 'above' }, h('h3', {}, 'One frame at every size, all under the same limit')), frame, rungs, ladders.length > 1 && h('label', { class: 'wide-range' }, h('span', {}, 'Upload limit'), slider, cap), said,
    h('p', { class: 'note' }, 'The frame is the one where the chosen size looks worst. Scores are SSIM, measured by FFmpeg on every sampled frame; 1 is identical. The checker does not measure SSIM again, so those scores are listed as not checked.'));
  set(0.5);
  await draw();
  return () => links.forEach((link) => URL.revokeObjectURL(link));
}
