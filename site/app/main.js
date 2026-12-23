import { drawCase, JOBS, SHORT } from './case.js';
import { catalog, recording } from './engine.js';
import { calm, h } from './lib.js';
import { statement, verdictText } from './statement.js';

const page = document.documentElement, caseView = document.getElementById('case'), benchView = document.getElementById('bench'), article = document.getElementById('bench-body'), tray = document.getElementById('tray');
const known = (id) => catalog.plugins.some((item) => item.id === id);
let bench, scene, showing = null;

for (const { id } of catalog.plugins) tray.append(h('a', { href: `#${id}`, 'data-tool': id }, h('span', {}, h('img', { src: `art/tray-${id}.webp`, alt: '', loading: 'lazy', decoding: 'async' })), SHORT[id]));

async function show(id, waiting) {
  if (id === showing) return;
  const from = showing;
  showing = id;
  if (id) bench ??= await import('./bench.js');
  const change = async () => {
    caseView.hidden = Boolean(id);
    benchView.hidden = !id;
    document.title = id ? `${SHORT[id]}, Fieldwork` : 'Fieldwork, tools whose answers get checked';
    tray.querySelectorAll('a').forEach((link) => { if (link.dataset.tool === id) { link.setAttribute('aria-current', 'page'); link.scrollIntoView({ block: 'nearest', inline: 'center' }); } else link.removeAttribute('aria-current'); });
    if (id) await bench.openBench(article, id); else { bench?.closeBench(); article.replaceChildren(); scene?.wake(); hero.resume(); }
    scrollTo(0, 0);
  };
  if (id) hero.pause();
  const lifted = (tool, on) => { const body = scene?.pieces.get(tool)?.querySelector('.body'); if (body) body.style.viewTransitionName = on ? 'instrument' : ''; };
  if (document.startViewTransition && !calm.matches && !waiting && (id === null || from === null)) {
    if (id) lifted(id, true);
    const passing = document.startViewTransition(async () => { if (id) lifted(id, false); await change(); if (!id) lifted(from, true); });
    await passing.finished.catch(() => {});
    if (!id) lifted(from, false);
  } else await change();
  if (id && !waiting) article.querySelector('h2')?.focus({ preventScroll: true });
}
const route = (waiting = false) => { const id = decodeURIComponent(location.hash.slice(1)); return show(known(id) ? id : null, waiting); };
const open = (id) => { if (location.hash.slice(1) !== id) history.pushState(null, '', `#${id}`); return show(id); };
const back = () => { history.pushState(null, '', location.pathname + location.search); return show(null); };
addEventListener('hashchange', () => route());
addEventListener('popstate', () => route());
addEventListener('keydown', (event) => { if (event.key === 'Escape' && showing && !event.target.closest('input,textarea,select')) back(); });
document.querySelectorAll('[data-home]').forEach((link) => link.addEventListener('click', (event) => { if (event.metaKey || event.ctrlKey) return; event.preventDefault(); back(); }));

// The sentence in the lid. It shows a real answer, breaks it, and lets the checker say so.
const hero = (() => {
  const host = document.getElementById('claim'), ruling = document.getElementById('ruling'), who = document.getElementById('who'), stop = document.getElementById('stop'), first = JSON.parse(document.getElementById('hero').textContent);
  const wait = (time) => new Promise((resolve) => { setTimeout(resolve, time); });
  let turn = 0, held = calm.matches, away = false, index = 0, line = null;
  const rule = (report, edited) => { const { word, text } = verdictText(report, edited); ruling.dataset.verdict = report.verdict; ruling.querySelector('strong').textContent = word; ruling.querySelector('span').textContent = text; };
  async function put(position) {
    index = position % first.length;
    const { id, run: name, sentence, number } = first[index], runs = await recording(id);
    line = statement(id, runs.get(name), sentence, { only: number, big: true, onReport: rule });
    host.replaceChildren(line.node);
    who.textContent = SHORT[id];
    who.href = `#${id}`;
    scene?.pieces.forEach((piece, tool) => piece.classList.toggle('speaking', tool === id));
    line.node.addEventListener('focusin', hold);
    line.node.addEventListener('pointerdown', hold);
    await line.judge();
    document.getElementById('less').onclick = () => { hold(); line.fields[0].nudge(-1); };
    document.getElementById('more').onclick = () => { hold(); line.fields[0].nudge(1); };
  }
  async function loop() {
    const mine = turn += 1, live = () => mine === turn && !held && !away;
    while (live()) {
      await wait(3200); if (!live()) return;
      const [field] = line.fields, { steps } = first[index];
      for (let step = 0; step < Math.abs(steps) && live(); step += 1) { field.nudge(Math.sign(steps)); await wait(70); }
      if (!live()) return;
      await wait(3600); if (!live()) return;
      await line.reset(); await wait(1500); if (!live()) return;
      await put(index + 1);
    }
  }
  function hold() { held = true; stop.textContent = 'Next answer'; }
  stop.addEventListener('click', async () => { if (held) await put(index + 1); else hold(); });
  if (held) stop.textContent = 'Next answer';
  return { start: async () => { await put(0); loop(); }, pause() { away = true; turn += 1; }, resume() { away = false; if (!line) this.start(); else if (!held) loop(); } };
})();

// Drop a file anywhere. The kind of file picks the tool.
async function choose(files) {
  const names = files.map((file) => file.name.toLowerCase()), any = (pattern) => names.some((name) => pattern.test(name));
  if (any(/\.gl(b|tf)$/)) return 'asset-check';
  if (files.length > 2) return 'safe-tidy';
  if (any(/\.(dxf|dwg)$/)) return 'cad-rescue';
  if (any(/\.(mp4|mov|m4v|mkv|webm)$/) || files[0].type.startsWith('video/')) return 'fit-to-upload';
  if (any(/\.json$/)) return 'ci-spend-check';
  if (any(/\.(csv|tsv|txt|log)$/)) return /interval_ns|msbetweenpresents|frame_?time/i.test(await files[0].slice(0, 4000).text()) ? 'frame-lab' : 'tablebeam';
  return files.length > 1 ? 'safe-tidy' : 'shipproof';
}
let depth = 0;
addEventListener('dragenter', (event) => { if (event.dataTransfer?.types.includes('Files')) { depth += 1; page.classList.add('dropping'); } });
addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) page.classList.remove('dropping'); });
addEventListener('dragover', (event) => event.preventDefault());
addEventListener('drop', async (event) => {
  event.preventDefault(); depth = 0; page.classList.remove('dropping');
  const files = [...event.dataTransfer.files];
  if (files.length) { if (!showing) await open(await choose(files)); bench.take(files); }
});
const picker = document.getElementById('any-file');
picker.addEventListener('change', async () => { const files = [...picker.files]; if (files.length) { await open(await choose(files)); bench.take(files); picker.value = ''; } });

const scores = document.getElementById('scores');
async function drawScores() {
  const { plugins, bugs } = await (await fetch('recorded/scores.json')).json();
  scores.append(...catalog.plugins.map(({ id }) => {
    const { planted, caught, missed, declared } = plugins[id], bug = bugs[id], changed = bug.caught + bug.missed, bar = (share, name) => h('i', { class: name, style: { flex: share } });
    return h('li', {}, h('a', { href: `#${id}` }, SHORT[id]), h('div', { class: 'bar', role: 'img', 'aria-label': `${caught} of ${planted} caught, ${missed} missed, ${declared} in fields it says it cannot check` }, bar(caught, 'caught'), bar(missed, 'missed'), bar(declared, 'declared')), h('span', {}, `${caught} of ${planted}`), h('span', {}, `${bug.caught} of ${changed}`));
  }));
}

await route(true);
scene = await drawCase(document.getElementById('foam'), open);
if (!showing) hero.start();
drawScores();
export { JOBS };
