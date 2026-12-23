import { canvas, count, css, h } from '../lib.js';

export const accepts = 'A CSV file, up to 100 MB. It is read as text, so long IDs and leading zeros survive.';
export const types = '.csv,.tsv';
export function own(files) { const [name] = Object.keys(files); return { steps: [{ name: 'profile', argv: ['profile', name] }], files }; }

const OPS = { count: 'Count of rows', sum: 'Sum', avg: 'Average', median: 'Median', min: 'Smallest', max: 'Largest', count_distinct: 'Different values' };
const PAINT = ['--blue', '--orange-ink', '--green', '--plum', '--red', '--ink'];
const inRanges = (ranges, id) => ranges.some(([from, to]) => id >= from && id <= to);
const cut = (text) => (text.length > 26 ? `${text.slice(0, 24)}...` : text);
const decimal = (value) => { if (value === null) return 'no values'; const text = typeof value === 'object' ? value.decimal : String(value); const [whole, rest] = text.split('.'); return `${whole.length < 16 ? count(whole) : whole}${rest ? `.${rest.slice(0, 4)}` : ''}`; };

export async function mount(host, runs, api) {
  const profile = runs.get('profile').result.data, query = runs.get('query');
  const file = profile.source.filename, columns = profile.profile.columns, answer = query?.result.data;
  const spec = answer?.query ?? { where: [], group_by: [], aggregate: { op: 'count' } };
  const select = (label, options, value) => h('label', {}, label, h('select', {}, options.map(([id, name]) => h('option', { value: id, selected: id === value }, name))));
  const text = columns.filter((column) => column.distinct_count === undefined || column.distinct_count <= 60 || !column.numeric);
  const op = select('Work out the', Object.entries(OPS), spec.aggregate.op), of = select('of', columns.map((column) => [column.name, column.name]), spec.aggregate.column), by = select('for each', [['', 'nothing, all rows'], ...text.map((column) => [column.name, column.name])], spec.group_by?.[0] ?? '');
  const ask = h('form', { class: 'ask', onsubmit: (event) => { event.preventDefault(); go(); } }, op, of, by);
  const status = h('p', { class: 'readout', 'aria-live': 'polite' });
  const values = () => [op, of, by].map((item) => item.querySelector('select').value);
  const sync = () => { of.hidden = values()[0] === 'count'; };
  async function go() {
    sync();
    const [how, what, each] = values(), blocked = columns.find((column) => column.name === what)?.almost_numeric;
    const where = blocked && ['sum', 'avg', 'median', 'min', 'max'].includes(how) ? (blocked.tokens ?? [blocked.token ?? 'NA']).map((value) => ({ column: what, op: 'ne', value: String(value.value ?? value) })) : [];
    const next = { where, group_by: each ? [each] : [], aggregate: how === 'count' ? { op: 'count' } : { op: how, column: what } };
    status.textContent = 'Working it out';
    await api.rerun([{ name: 'query', argv: ['query', file, '--spec', 'question.json'] }], { [file]: await runs.get('profile').file(file), 'question.json': new TextEncoder().encode(JSON.stringify(next)) });
  }
  ask.addEventListener('change', go);
  sync();
  host.append(h('div', { class: 'above' }, h('h3', {}, 'Ask the table'), ask));
  if (!answer) { host.append(status, h('p', { class: 'note' }, `${count(profile.profile.row_count)} rows read. Pick a question to work it out exactly.`)); return; }

  const groups = answer.result_rows.slice(0, 24), rows = (await runs.get('profile').text(file)).split(/\r?\n/).filter((line, index) => index && line);
  const owner = new Int16Array(rows.length + 1).fill(-1);
  groups.forEach((group, index) => (group.source_row_coverage.ranges ?? []).forEach(([from, to]) => owner.fill(index, from, to + 1)));
  let lit = null;
  const measure = (group) => Math.abs(Number(typeof group.value === 'object' ? group.value?.decimal : group.value)) || 0, most = Math.max(...groups.map(measure), 1e-9);
  const colour = (index) => css(PAINT[index % PAINT.length]);
  // Every row of the file is a line on the left. A beam carries its group to the answer.
  const plot = canvas((draw, width, height) => {
    const strip = width > 620 ? 200 : 92, middle = width > 620 ? 330 : 138, gap = 10, tall = Math.min(92, (height - gap * (groups.length - 1)) / groups.length), start = (height - tall * groups.length - gap * (groups.length - 1)) / 2, each = height / rows.length;
    const slot = (index) => start + index * (tall + gap);
    groups.forEach((group, index) => {
      draw.fillStyle = colour(index);
      const total = (group.source_row_coverage.ranges ?? []).reduce((sum, [from, to]) => sum + to - from + 1, 0) || 1;
      let used = 0;
      for (const [from, to] of group.source_row_coverage.ranges ?? []) {
        const y1 = (from - 1) * each, y2 = to * each, a = slot(index) + tall * used / total, b = slot(index) + tall * (used += to - from + 1) / total, bend = (strip + middle) / 2;
        draw.globalAlpha = lit === null || lit === index ? 0.26 : 0.07;
        draw.beginPath(); draw.moveTo(strip, y1); draw.bezierCurveTo(bend, y1, bend, a, middle, a); draw.lineTo(middle, b); draw.bezierCurveTo(bend, b, bend, y2, strip, y2); draw.fill();
      }
    });
    rows.forEach((row, index) => {
      const mine = owner[index + 1];
      draw.globalAlpha = lit === null || lit === mine ? 1 : 0.3;
      draw.fillStyle = mine < 0 ? css('--line') : colour(mine);
      const long = 0.35 + 0.65 * Math.min(1, row.length / 60);
      draw.fillRect(strip * (1 - long), index * each, strip * long, Math.max(0.6, each - (each > 2.4 ? 1 : 0.25)));
    });
    groups.forEach((group, index) => {
      const top = slot(index), bar = (width - middle - 12) * measure(group) / most, name = Object.values(group.group).map((value) => value ?? 'empty').join(', ') || 'All rows', wide = (draw.font = `700 20px ${css('--sans')}`, Math.max(draw.measureText(decimal(group.value)).width, draw.measureText(cut(name)).width * 0.7)) + 26, inside = bar > 170 || bar + wide > width - middle;
      draw.globalAlpha = lit === null || lit === index ? 1 : 0.4;
      draw.fillStyle = colour(index);
      draw.beginPath(); draw.roundRect(middle, top, Math.max(3, bar), tall, [0, 6, 6, 0]); draw.fill();
      draw.fillStyle = inside ? '#fff' : css('--ink'); draw.textBaseline = 'middle'; draw.textAlign = 'left';
      const x = middle + (inside ? 14 : bar + 12);
      if (tall > 38) { draw.font = `500 14px ${css('--sans')}`; draw.fillText(cut(name), x, top + tall / 2 - 12); draw.font = `700 20px ${css('--sans')}`; draw.fillText(decimal(group.value), x, top + tall / 2 + 11); } else if (tall > 12) { draw.font = `600 12px ${css('--sans')}`; draw.fillText(`${cut(name)}  ${decimal(group.value)}`, x, top + tall / 2); }
    });
    draw.globalAlpha = 1;
  }, `${rows.length} rows of ${file} flowing into ${groups.length} answers.`);
  const look = (event) => {
    const box = plot.node.getBoundingClientRect(), row = Math.floor((event.clientY - box.top) / box.height * rows.length) + 1, left = event.clientX - box.left < (box.width > 620 ? 200 : 92);
    const each = (box.height) / groups.length, index = left ? owner[row] : Math.min(groups.length - 1, Math.floor((event.clientY - box.top) / each));
    lit = index < 0 ? null : index;
    status.textContent = left ? `Row ${row}: ${rows[row - 1]}` : explain(groups[index]);
    plot.redraw();
  };
  const explain = (group) => { const ranges = group.source_row_coverage.ranges ?? [], value = group.value; return `${Object.values(group.group).join(', ') || 'All rows'}: ${value && typeof value === 'object' ? `exactly ${value.exact}, ` : ''}from rows ${ranges.slice(0, 4).map(([from, to]) => (from === to ? from : `${from} to ${to}`)).join(', ')}${group.source_row_coverage.range_count > 4 ? ` and ${group.source_row_coverage.range_count - 4} more runs of rows` : ''}.`; };
  const rest = () => { lit = null; status.textContent = `${count(answer.matched_row_count)} of ${count(rows.length)} rows are in the answer.${answer.preview.total > groups.length ? ` The first ${groups.length} of ${count(answer.preview.total)} groups are drawn.` : ''}`; plot.redraw(); };
  plot.node.addEventListener('pointermove', look);
  plot.node.addEventListener('pointerdown', look);
  plot.node.addEventListener('pointerleave', rest);
  rest();
  host.append(h('div', { class: 'plot' }, plot.node), status, h('p', { class: 'note' }, 'Each line at the left is one row of the file, in file order. Point at a line to read it, or at a bar to see which rows it came from.'));
}
