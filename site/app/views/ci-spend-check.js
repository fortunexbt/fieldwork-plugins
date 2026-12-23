import { canvas, count, css, h, plural } from '../lib.js';

export const accepts = 'The JSON of a repository\'s Actions runs, or the name of a public repository, which this page then asks GitHub for.';
export const types = '.json';
export const fields = [{ name: 'repo', label: 'Public repository', type: 'text', placeholder: 'owner/name' }];
export const optional = true;
export async function own(files, { repo }, say) {
  let [name] = Object.keys(files);
  if (!name) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { error: 'Give a repository as owner/name, or drop a file.' };
    say('Asking GitHub for the last 100 runs');
    const response = await fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=100`);
    if (!response.ok) return { error: response.status === 404 ? 'GitHub has no public repository by that name.' : `GitHub answered ${response.status}. Without an account it allows 60 requests an hour.` };
    const payload = await response.json();
    if (!payload.workflow_runs?.length) return { error: 'That repository has no Actions runs.' };
    // Jobs name the step that broke. Asking for them costs one request each, so only failures are looked up.
    const failed = payload.workflow_runs.filter((run) => run.conclusion === 'failure').slice(0, 25);
    await Promise.all(failed.map(async (run) => { try { const jobs = await fetch(run.jobs_url); if (jobs.ok) run.jobs = (await jobs.json()).jobs; } catch { /* The run still counts, without its step. */ } }));
    name = 'runs.json';
    files = { [name]: new TextEncoder().encode(JSON.stringify(payload)) };
  }
  return { steps: [{ name: 'analyze', argv: ['analyze', name] }], files };
}

const PAINT = ['--red', '--orange-ink', '--plum', '--blue', '--ink'];
export async function mount(host, runs) {
  const { data } = runs.get('analyze').result, line = data.timeline, places = data.failure_signatures, unit = Math.max(...line.map((run) => run.minutes ?? 0), 0.1), repeated = [];
  line.reduce((sum, run) => { const next = sum + (run.repeat ? run.minutes ?? 0 : 0); repeated.push(next); return next; }, 0);
  const total = repeated.at(-1) || 0;
  let lit = null, chosen = null;
  const colour = (run) => (run.signature === null ? css('--steel') : css(PAINT[run.signature % PAINT.length]));
  // One bar per run, in order. Failures hang below the line; the curve is the time spent on failures already seen.
  const plot = canvas((draw, width, height) => {
    const base = height * 0.42, step = width / line.length, bar = Math.max(1.5, step - Math.min(3, step * 0.25)), up = base - 22, down = height - base - 26;
    line.forEach((run, index) => {
      const tall = Math.max(3, Math.sqrt((run.minutes ?? 0) / unit)), failed = run.signature !== null;
      draw.globalAlpha = (lit !== null && lit !== index) || (chosen !== null && run.signature !== chosen) ? 0.28 : 1;
      draw.fillStyle = colour(run);
      const long = Math.max(4, Math.min(1, tall) * (failed ? down : up));
      draw.beginPath(); draw.roundRect(index * step, failed ? base + 2 : base - 2 - long, bar, long, failed ? [0, 0, 3, 3] : [3, 3, 0, 0]); draw.fill();
      if (failed && !run.repeat) { draw.fillStyle = css('--bench'); draw.beginPath(); draw.arc(index * step + bar / 2, base + 9, Math.min(3, bar / 3), 0, 7); draw.fill(); }
    });
    draw.globalAlpha = 1;
    draw.fillStyle = css('--ink'); draw.fillRect(0, base - 0.5, width, 1);
    if (total) {
      draw.beginPath();
      repeated.forEach((value, index) => { const x = index * step + bar / 2, y = height - 4 - (height - 30) * value / total; if (index) draw.lineTo(x, y); else draw.moveTo(x, y); });
      draw.strokeStyle = css('--ink'); draw.lineWidth = 2; draw.lineJoin = 'round'; draw.stroke();
    }
    draw.font = `600 13px ${css('--sans')}`; draw.fillStyle = css('--ink'); draw.textBaseline = 'top';
    draw.textAlign = 'right'; draw.fillText(`${total.toFixed(1)} min on failures already seen`, width - 4, 4);
  }, `${line.length} runs in order, ${data.failed_runs} of them failed.`);
  const said = h('p', { class: 'readout', 'aria-live': 'polite' });
  const rest = () => { lit = null; said.textContent = `${plural(data.failed_runs, 'failure')} of ${plural(data.runs_analyzed, 'run')}, in ${plural(places.length, 'place')}. A pale dot marks the first time a place broke.`; plot.redraw(); };
  const look = (event) => {
    const box = plot.node.getBoundingClientRect(), index = Math.floor((event.clientX - box.left) / box.width * line.length), run = line[index];
    if (!run) return;
    lit = index;
    const where = run.signature === null ? null : places[run.signature];
    said.textContent = `${new Date(run.started).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}, ${run.workflow}, ${run.minutes === null ? 'no length recorded' : `${run.minutes.toFixed(1)} min`}, ${where ? `${run.repeat ? 'broke again' : 'broke for the first time'} at ${[where.job, where.step].filter(Boolean).join(' / ') || 'an unnamed step'}` : run.conclusion ?? 'still running'}.`;
    plot.redraw();
  };
  plot.node.addEventListener('pointermove', look);
  plot.node.addEventListener('pointerdown', look);
  plot.node.addEventListener('pointerleave', rest);
  const list = h('ol', { class: 'places' }, places.slice(0, 6).map((place, index) => h('li', {}, h('button', { type: 'button', style: { '--mark': `var(${PAINT[index % PAINT.length]})` }, 'aria-pressed': 'false', onclick(event) { const on = chosen !== index; chosen = on ? index : null; list.querySelectorAll('button').forEach((button) => button.setAttribute('aria-pressed', String(on && button === event.currentTarget))); plot.redraw(); } },
    h('b', {}, [place.job, place.step].filter(Boolean).join(' / ') || place.workflow), h('span', {}, place.failures === 1 ? 'Once' : `${place.failures} times, ${(place.repeat_minutes ?? 0).toFixed(1)} min after the first`)))));
  rest();
  host.append(h('div', { class: 'above' }, h('h3', {}, 'Every run in order, failures below the line')), h('div', { class: 'plot' }, plot.node), said, list,
    h('p', { class: 'note' }, `Bar height is the square root of the run's minutes. Times come from timestamps, not from a bill.${data.sampled ? ` GitHub holds ${count(data.available_run_count)} runs; these are the latest.` : ''}`));
}
