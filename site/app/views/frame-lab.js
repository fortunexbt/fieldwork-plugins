import { canvas, clamp, count, css, drag, h } from '../lib.js';

export const accepts = 'A frame log: PresentMon, CapFrameX, MangoHud, or one frame time per line. Add a second to compare.';
export const types = '.csv,.txt,.log';
export function own(files) {
  const names = Object.keys(files);
  return { steps: [{ name: 'measure', argv: ['measure', '--frames', names[0], ...(names[1] ? ['--against', names[1]] : []), '--trace', '600'] }], files };
}

const NAMES = { interval_ns: 1e-6, msbetweenpresents: 1, frametime: 1, frametime_ms: 1, frame_time_ms: 1, ms: 1 };
function frameTimes(text) {
  const rows = text.split(/\r?\n/).filter(Boolean).map((line) => line.split(','));
  const head = rows.findIndex((row) => row.some((cell) => cell.trim().toLowerCase() in NAMES)), column = head < 0 ? 0 : rows[head].findIndex((cell) => cell.trim().toLowerCase() in NAMES);
  const list = rows.slice(head + 1).map((row) => Number(row[column]) * (head < 0 ? 1 : NAMES[rows[head][column].trim().toLowerCase()])).filter((value) => value > 0);
  return Float64Array.from(list).sort();
}

export async function mount(host, runs) {
  const run = runs.get('measure'), { data } = run.result, logs = [data, data.against].filter(Boolean);
  const sorted = await Promise.all(logs.map(async (log) => frameTimes(await run.text(log.source.file))));
  let shown = 0, budget = 1000 / 60, hover = null;
  const top = Math.max(...logs.map((log) => log.slowest_ms)) * 1.15, low = Math.min(...logs.map((log) => log.histogram[0].from_ms));
  const scale = Math.log(top / low), gutter = { left: 46, bottom: 26 };
  const y = (ms, height) => (height - gutter.bottom) * (1 - Math.log(ms / low) / scale), ms = (at, height) => low * Math.exp((1 - at / (height - gutter.bottom)) * scale);
  const over = (list) => { let from = 0, to = list.length; while (from < to) { const middle = (from + to) >> 1; if (list[middle] > budget) to = middle; else from = middle + 1; } return list.length - from; };
  const line = h('p', { class: 'readout', 'aria-live': 'polite' });
  const say = () => {
    const parts = logs.map((log, index) => { const slow = over(sorted[index]); return `${count(slow)} of ${count(log.frame_intervals)} frames${logs.length > 1 ? ` in ${log.source.file}` : ''}`; });
    line.textContent = `Over ${budget.toFixed(1)} ms, a ${Math.round(1000 / budget)} Hz budget: ${parts.join(', ')}.`;
  };

  const plot = canvas((draw, width, height) => {
    const wide = width > 620, side = wide ? 150 : 74, right = width - side - 14, log = logs[shown], colour = [css('--ink'), css('--plum')][shown];
    draw.font = `500 12px ${css('--sans')}`;
    draw.textBaseline = 'middle';
    for (const tick of [1, 2, 4, 8, 16, 32, 64, 128, 256]) if (tick > low && tick < top) {
      draw.fillStyle = css('--line'); draw.fillRect(gutter.left, Math.round(y(tick, height)), width - gutter.left, 1);
      draw.fillStyle = css('--soft'); draw.textAlign = 'right'; draw.fillText(`${tick} ms`, gutter.left - 8, y(tick, height));
    }
    const seconds = log.seconds, x = (time) => gutter.left + (right - gutter.left) * time / seconds;
    draw.textAlign = 'center';
    for (let time = 0; time <= seconds; time += Math.max(1, Math.round(seconds / 5))) draw.fillText(`${time} s`, clamp(x(time), gutter.left + 10, right - 10), height - 10);
    // Each slice of time: a dot for its middle frame and a line up to its slowest.
    draw.lineWidth = Math.max(1, (right - gutter.left) / log.trace.length - 0.4);
    for (const [time, middle, slowest] of log.trace) {
      draw.strokeStyle = slowest > budget ? css('--red') : colour;
      draw.globalAlpha = slowest > budget ? 1 : 0.55;
      draw.beginPath(); draw.moveTo(x(time), y(middle, height) + 1); draw.lineTo(x(time), y(slowest, height)); draw.stroke();
    }
    draw.globalAlpha = 1;
    const most = Math.max(...logs.flatMap((item) => item.histogram.map((bin) => Math.sqrt(bin.frames)))), left = right + 14;
    logs.forEach((item, index) => {
      draw.beginPath();
      draw.moveTo(left, y(item.histogram[0].from_ms, height));
      for (const bin of item.histogram) { const reach = left + (side - 4) * Math.sqrt(bin.frames) / most; draw.lineTo(reach, y(bin.from_ms, height)); draw.lineTo(reach, y(bin.to_ms, height)); }
      draw.lineTo(left, y(item.histogram.at(-1).to_ms, height));
      if (index === shown) { draw.globalAlpha = 0.85; draw.fillStyle = colour; draw.fill(); draw.globalAlpha = 1; } else { draw.strokeStyle = [css('--ink'), css('--plum')][index]; draw.lineWidth = 1.5; draw.stroke(); }
    });
    const at = Math.round(y(budget, height));
    draw.fillStyle = css('--red'); draw.fillRect(gutter.left, at - 1, width - gutter.left, 2);
    draw.beginPath(); draw.roundRect(gutter.left - 44, at - 12, 48, 24, 5); draw.fill();
    draw.fillStyle = '#fff'; draw.textAlign = 'center'; draw.font = `700 12px ${css('--sans')}`; draw.fillText(budget.toFixed(1), gutter.left - 20, at + 0.5);
    if (hover) { draw.fillStyle = css('--ink'); draw.font = `600 13px ${css('--sans')}`; draw.textAlign = hover.x > right / 2 ? 'right' : 'left'; draw.fillText(hover.text, hover.x + (hover.x > right / 2 ? -8 : 8), 12); draw.fillRect(hover.x, 0, 1, height - gutter.bottom); }
  }, `Frame times over ${logs[0].seconds.toFixed(0)} seconds, with the time budget as a red line you can drag.`);
  const move = (at) => { budget = clamp(at, low * 1.1, top * 0.98); say(); plot.redraw(); };
  plot.node.tabIndex = 0;
  drag(plot.node, ({ y: at, box }) => move(ms(clamp(at, 0, box.height - gutter.bottom - 1), box.height)));
  plot.node.addEventListener('keydown', (event) => { const step = { ArrowUp: 1.04, ArrowDown: 1 / 1.04 }[event.key]; if (step) { event.preventDefault(); move(budget * step); } });
  plot.node.addEventListener('pointermove', (event) => {
    if (event.buttons || event.pointerType === 'touch') return;
    const box = plot.node.getBoundingClientRect(), side = box.width > 620 ? 164 : 88, share = (event.clientX - box.left - gutter.left) / (box.width - side - gutter.left), { trace } = logs[shown];
    const slice = trace[Math.floor(share * trace.length)];
    hover = slice ? { x: event.clientX - box.left, text: `${slice[0].toFixed(2)} s: typical ${slice[1].toFixed(1)} ms, slowest ${slice[2].toFixed(1)} ms` } : null;
    plot.redraw();
  });
  plot.node.addEventListener('pointerleave', () => { hover = null; plot.redraw(); });
  const picks = logs.length > 1 && h('div', { class: 'picks', role: 'group', 'aria-label': 'Which log to draw' }, logs.map((log, index) => h('button', { type: 'button', 'aria-pressed': String(index === shown), onclick(event) { shown = index; picks.querySelectorAll('button').forEach((button) => button.setAttribute('aria-pressed', String(button === event.currentTarget))); plot.redraw(); } }, log.source.file)));
  say();
  host.append(h('div', { class: 'above' }, h('h3', {}, 'Every frame, and the tail at its real width'), picks), h('div', { class: 'plot' }, plot.node), line,
    h('p', { class: 'note' }, 'Drag the red line to set a budget. The shape at the right counts frames at each speed, on a square-root scale so the slow ones stay visible.'));
}
