import { check, trace } from './engine.js';
import { at, h, put } from './lib.js';

const NUMBER = /(?<![\w.(]|[a-z]-)\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\w)|(?<![\w.(]|[a-z]-)\d+(?:\.\d+)?(?![\w)]|\.\w)/g;
const fixed = (text, match) => /(?:slowest|"|version|run) $|"$/i.test(text.slice(0, match.index)) && /^%/.test(text.slice(match.index + match[0].length));

// A sentence from an answer in which every number can be changed. A changed number goes
// back into the answer where it came from, and the checker reads the whole answer again.
export function statement(id, run, sentence, { onReport, only, big = false } = {}) {
  const matches = [...sentence.matchAll(NUMBER)].filter((match) => !fixed(sentence, match) && (only === undefined || match[0] === only));
  const fields = [];
  const node = h('p', { class: big ? 'statement big' : 'statement' });
  let last = 0;
  for (const match of matches) {
    const field = numberField(match[0], () => judge());
    field.index = match.index;
    fields.push(field);
    const minus = Number(sentence[match.index - 1] === '-');
    node.append(sentence.slice(last, match.index - minus), minus ? h('span', { class: 'signed' }, '-', field.node) : field.node);
    last = match.index + match[0].length;
  }
  node.append(sentence.slice(last));

  let origins, turn = 0;
  async function judge() {
    const mine = turn += 1;
    origins ??= trace(id, run.result, sentence);
    const edited = fields.filter((field) => field.value !== field.original);
    const result = edited.length ? structuredClone(run.result) : run.result;
    let says;
    const from = edited.length ? await origins : [];
    for (const field of edited) {
      const path = from.find((item) => item.index === field.index)?.at, before = path && at(run.result.data, path);
      const typed = field.value.replace(/,/g, '');
      if (typeof before === 'number') {
        const share = Math.abs(before * 100 - Number(field.original.replace(/,/g, ''))) < 1 && /^\s?%/.test(sentence.slice(field.index + field.original.length));
        put(result.data, path, share ? Number(typed) / 100 : Math.sign(before || 1) * Number(typed));
      } else if (typeof before === 'string' && Number.isFinite(Number(before))) put(result.data, path, typed);
      else says = text();
    }
    const report = await check(id, run, { result, says });
    if (mine !== turn) return;
    node.dataset.verdict = report.verdict;
    onReport?.(report, edited);
  }
  const text = () => { let out = sentence, shift = 0; for (const field of fields) { const from = field.index + shift; out = out.slice(0, from) + field.value + out.slice(from + field.original.length); shift += field.value.length - field.original.length; } return out; };
  return { node, fields, judge, reset() { fields.forEach((field) => field.set(field.original)); return judge(); } };
}

export function numberField(original, onChange) {
  const digits = (original.split('.')[1] ?? '').length, commas = original.includes(',');
  const step = digits ? 10 ** -digits : 1;
  const show = (value) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: commas || value >= 10_000 });
  const input = h('input', { class: 'number', inputmode: 'decimal', value: original, 'aria-label': `Number in the answer, ${original}. Change it to test the checker.`, autocomplete: 'off', spellcheck: 'false', size: 1 });
  const field = {
    node: input, original, get value() { return input.value; },
    set(value) { input.value = value; fit(); },
    nudge(amount) { const now = Number(input.value.replace(/,/g, '')); field.set(show(Math.max(0, (Number.isFinite(now) ? now : 0) + amount * step))); onChange(); },
  };
  const fit = () => { input.style.width = `${0.2 + [...input.value || '0'].reduce((sum, mark) => sum + (/[.,]/.test(mark) ? 0.42 : mark === '1' ? 0.75 : mark === '0' ? 1.02 : 0.95), 0)}ch`; input.classList.toggle('changed', input.value !== original); };
  input.addEventListener('input', () => { input.value = input.value.replace(/[^\d.,]/g, ''); fit(); onChange(); });
  input.addEventListener('blur', () => { if (!/\d/.test(input.value)) { field.set(original); onChange(); } });
  input.addEventListener('keydown', (event) => {
    const amount = { ArrowUp: 1, ArrowDown: -1 }[event.key];
    if (amount) { event.preventDefault(); field.nudge(amount * (event.shiftKey ? 10 : 1)); }
    if (event.key === 'Escape') { event.stopPropagation(); field.set(original); onChange(); input.blur(); }
  });
  // Dragging sideways turns the number like a dial.
  let from = null;
  input.addEventListener('pointerdown', (event) => { from = { x: event.clientX, moved: 0 }; });
  input.addEventListener('pointermove', (event) => {
    if (!from || !event.buttons) return;
    const steps = Math.trunc((event.clientX - from.x) / 6);
    if (steps === from.moved) return;
    if (!from.moved) input.setPointerCapture(event.pointerId);
    field.nudge(steps - from.moved);
    from.moved = steps;
  });
  input.addEventListener('pointerup', () => { if (from?.moved) input.blur(); from = null; });
  fit();
  return field;
}

const short = (value) => { const text = value === null || value === undefined ? 'nothing like it' : typeof value === 'string' ? value : JSON.stringify(value); return text.length > 60 ? `${text.slice(0, 57)}...` : text; };
// The one sentence that explains a verdict.
export function verdictText(report, edited = []) {
  if (report.verdict === 'holds') return { word: 'Holds', text: `The checker worked out ${report.values_checked.toLocaleString('en-GB')} of ${report.values.toLocaleString('en-GB')} values again from the file.` };
  if (report.verdict === 'not_checked') return { word: 'Not checked', text: report.note ?? 'There was nothing it could test.' };
  const claim = report.claims.filter((item) => item.verdict === 'broken').sort((a, b) => (edited.length ? near(b, edited) - near(a, edited) : 0))[0];
  const missing = report.said?.filter((item) => item.at === null) ?? [];
  if (!claim && missing.length) return { word: 'Broken', text: `${missing[0].text} is not a number in the checked answer.` };
  const wrong = claim.wrong[0];
  if (!wrong || wrong.found === null || typeof wrong.found === 'object') return { word: 'Broken', text: `That does not fit the file. ${claim.how}` };
  return { word: 'Broken', text: `The answer says ${short(wrong.answer)}. The file says ${short(wrong.found)}.` };
}
const near = (claim, edited) => claim.wrong.some((item) => edited.some((field) => String(item.answer) === field.value.replace(/,/g, '')) && item.found !== null) ? 1 : 0;
