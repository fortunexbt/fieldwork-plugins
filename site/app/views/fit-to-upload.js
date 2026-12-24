import { clamp, count, drag, h, size } from '../lib.js';

export const offline = { why: 'Encoding needs FFmpeg, which this page does not have. Download the tool and its checker below, then run this next to your video.', command: 'python fit_to_upload.py ladder --input clip.mp4 --max-bytes 10000000' };

export async function mount(host, runs, api) {
  const ladders = [...runs.values()].filter((run) => run.result?.command === 'ladder' && run.result.data.rungs).sort((a, b) => a.result.data.max_bytes - b.result.data.max_bytes);
  let at = Math.max(0, ladders.findIndex((run) => run.name === 'ladder-400000')), height = null, wipe = 0.5;
  const before = h('img', { alt: 'The source frame', draggable: 'false' }), after = h('img', { alt: 'The same frame, encoded', draggable: 'false' }), tags = [h('span', { class: 'tag left' }, 'Encoded'), h('span', { class: 'tag right' }, 'Source')];
  const handle = h('button', { class: 'wipe', type: 'button', role: 'slider', 'aria-label': 'Compare the encode with the source', 'aria-valuemin': 0, 'aria-valuemax': 100 });
  const frame = h('div', { class: 'frame' }, before, h('div', { class: 'over' }, after), handle, tags);
  const set = (value) => { wipe = clamp(value, 0, 1); frame.style.setProperty('--wipe', `${wipe * 100}%`); handle.setAttribute('aria-valuenow', Math.round(wipe * 100)); };
  drag(frame, ({ x, box }) => set(x / box.width));
  handle.addEventListener('keydown', (event) => { const step = { ArrowLeft: -0.04, ArrowRight: 0.04 }[event.key]; if (step) { event.preventDefault(); set(wipe + step); } });
  const rungs = h('div', { class: 'ladder', role: 'group', 'aria-label': 'Sizes that were encoded' }), said = h('p', { class: 'readout', 'aria-live': 'polite' }), cap = h('output', {});
  const slider = h('input', { type: 'range', min: 0, max: ladders.length - 1, step: 1, value: at, 'aria-label': 'Upload limit', oninput() { at = Number(slider.value); height = null; draw(); } });
  function draw() {
    const run = ladders[at], { data } = run.result, tall = height ?? data.chosen_height, rung = data.rungs.find((item) => item.height === tall), best = data.rungs.find((item) => item.height === data.chosen_height);
    api.show(run.name);
    cap.textContent = size(data.max_bytes);
    const low = Math.min(...data.rungs.map((item) => item.ssim)) - 0.02, high = Math.max(...data.rungs.map((item) => item.ssim));
    rungs.replaceChildren(...data.rungs.map((item) => h('button', { type: 'button', class: item.height === data.chosen_height ? 'best' : '', 'aria-pressed': String(item.height === tall), style: { '--score': (item.ssim - low) / (high - low) }, onclick() { height = item.height; draw(); } }, h('i', {}), h('b', {}, `${item.width} × ${item.height}`), h('span', {}, item.ssim.toFixed(3)))));
    said.textContent = rung === best ? `${best.width} × ${best.height} keeps the most of the picture under ${size(data.max_bytes)}. ${best.height < data.rungs[0].height ? 'A smaller picture gives each pixel more bits.' : 'There are enough bits for the full size.'}` : `${rung.width} × ${rung.height} scores ${rung.ssim.toFixed(3)}; ${best.width} × ${best.height} scores ${best.ssim.toFixed(3)} with the same ${count(data.budget.video_bytes)} bytes.`;
    before.src = run.pictures.source; after.src = run.pictures[`rung-${tall}`];
  }
  host.append(h('div', { class: 'above' }, h('h3', {}, 'One frame at every size, all under the same limit')), frame, rungs, ladders.length > 1 && h('label', { class: 'wide-range' }, h('span', {}, 'Upload limit'), slider, cap), said,
    h('p', { class: 'note' }, 'The frame is the one where the chosen size looks worst. Scores are SSIM, measured by FFmpeg on every sampled frame; 1 is identical. The checker does not measure SSIM again, so those scores are listed as not checked.'));
  set(0.5);
  draw();
}
