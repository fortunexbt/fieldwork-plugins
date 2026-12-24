import { JOBS, SHORT } from './case.js';
import { catalog, check, differences, execute, plugin, recording } from './engine.js';
import { copy, count, h, plural, save, size } from './lib.js';
import { statement, verdictText } from './statement.js';

const VIEWS = { 'frame-lab': () => import('./views/frame-lab.js'), 'fit-to-upload': () => import('./views/fit-to-upload.js'), tablebeam: () => import('./views/tablebeam.js'), shipproof: () => import('./views/shipproof.js'), 'safe-tidy': () => import('./views/safe-tidy.js'), 'cad-rescue': () => import('./views/cad-rescue.js'), 'ci-spend-check': () => import('./views/ci-spend-check.js'), 'asset-check': () => import('./views/asset-check.js') };
const ran = new Map(); // The last runs of each tool, so coming back does not lose them.
let current = null, session = 0;

export function closeBench() { current?.close(); current = null; }

export async function openBench(host, id) {
  closeBench();
  const item = plugin(id), view = await VIEWS[id](), saved = await recording(id);
  let runs = ran.get(id) ?? saved, shown = [...runs.keys()][0], dispose = null, closed = false, busy = false;

  const visual = h('section', { class: 'visual', 'aria-label': 'Result' }), second = h('aside', { class: 'second', 'aria-label': 'Second opinion' }), state = h('p', { class: 'state', role: 'status' }), papers = h('section', { class: 'papers' });
  host.replaceChildren(
    h('header', { class: 'bench-head' }, h('img', { class: 'lifted', src: `art/tray-${id}.webp`, alt: '', width: 200, height: 125 }), h('div', {}, h('h2', { tabindex: -1 }, SHORT[id]), h('p', { class: 'job' }, `${JOBS[id]}.`), state)),
    h('div', { class: 'work' }, visual, second), ownFile(), papers);

  const api = {
    show(name) { if (name !== shown) { shown = name; if (!mounting) { opinion(); paper(); } } },
    rerun: (steps, files, options) => go(steps, files, { own: [...runs.values()].some((run) => run.own), keep: true, ...options }),
  };
  let mounting = false;
  async function mount() {
    dispose?.();
    dispose = null;
    mounting = true;
    const fresh = h('div', { class: 'view' });
    try { dispose = await view.mount(fresh, runs, api); } catch (error) { fresh.append(h('p', { class: 'readout' }, `The result could not be drawn: ${error.message}`)); console.error(error); }
    mounting = false;
    if (closed) { dispose?.(); return; }
    visual.replaceChildren(fresh);
    opinion();
    paper();
    describe();
  }

  function describe(text) {
    const run = runs.get(shown) ?? [...runs.values()][0];
    if (text) { state.textContent = text; state.dataset.busy = ''; return; }
    delete state.dataset.busy;
    if (run.own) state.textContent = `Your file, run in this page in ${run.seconds || 'under 0.01'} s. Nothing was uploaded.`;
    else if (run.live) state.textContent = `Run in this page in ${run.seconds || 'under 0.01'} s${agrees === null ? '' : agrees.length ? `. Against the recording, ${plural(agrees.length, 'field')} changed: ${agrees.slice(0, 3).join(', ')}${agrees.length > 3 ? ' and more' : ''}` : ', with the same answer as the recording'}.`;
    else state.textContent = `Recorded on ${new Date(run.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })} with ${run.using}.`;
  }
  let agrees = null;

  // The checker's side of the bench.
  let round = 0;
  async function opinion() {
    const run = runs.get(shown), mine = round += 1;
    if (!run?.result || run.result.status === 'error') { second.replaceChildren(h('h3', {}, 'Second opinion'), h('p', {}, run?.result?.summary ?? 'The tool did not give an answer.')); return; }
    const gauge = h('div', { class: 'gauge', 'aria-hidden': 'true' }, h('i', {}), h('b', {}), h('i', {})), word = h('strong', {}, 'Checking'), why = h('p', { class: 'why' }), restore = h('button', { type: 'button', class: 'plain-button', hidden: true, onclick: () => lines.forEach((line) => line.reset()) }, 'Put the real answer back');
    const verdict = h('div', { class: 'verdict', role: 'status' }, gauge, h('div', {}, word, why)), tests = h('div', { class: 'tests' });
    let truth = null;
    const report = (result, edited = []) => {
      if (mine !== round) return;
      const { word: name, text } = verdictText(result, edited);
      word.textContent = name; why.textContent = text;
      verdict.dataset.verdict = result.verdict;
      restore.hidden = !lines.some((line) => line.fields.some((field) => field.value !== field.original));
    };
    const reasons = run.result.explain ?? [], sentences = [{ claim: run.result.summary }, ...reasons], lines = [];
    const list = h('ol', { class: 'claims' }, sentences.map(({ claim, why: because }) => { const line = statement(id, run, claim, { onReport: (result, edited) => { const other = lines.find((item) => item !== line && item.node.dataset.verdict === 'broken' && item.fields.some((field) => field.value !== field.original)); if (edited.length || !other) report(result, edited); } }); lines.push(line); return h('li', {}, line.node, because && h('details', {}, h('summary', {}, 'Why'), h('p', {}, because))); }));
    const said = h('textarea', { rows: 2, placeholder: 'Paste what your agent told you about this file', 'aria-label': 'What your agent told you' }), found = h('p', { class: 'said', role: 'status' });
    let wait;
    said.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(async () => {
      if (!said.value.trim()) { found.replaceChildren(); return; }
      const { said: numbers = [] } = await check(id, run, { says: said.value });
      let last = 0;
      const text = said.value, parts = [];
      for (const number of numbers) { parts.push(text.slice(last, number.index), h('mark', { class: number.at === null ? 'bad' : 'good', title: number.at === null ? 'Not in the checked answer' : `From ${number.at}` }, number.text)); last = number.index + number.text.length; }
      const bad = numbers.filter((number) => number.at === null).length;
      found.replaceChildren(h('span', {}, ...parts, text.slice(last)), h('b', {}, numbers.length ? bad ? `${plural(bad, 'number')} of ${numbers.length} cannot be found in the answer.` : `All ${numbers.length} numbers are in the answer.` : 'There are no numbers in that.'));
    }, 250); });
    second.replaceChildren(h('h3', {}, 'Second opinion'), h('p', { class: 'lede' }, 'A separate program worked the answer out again from the file. Change any number below and it reads the whole answer again.'), verdict, restore, list, h('div', { class: 'agent' }, said, found), tests);
    try {
      truth = await check(id, run);
      if (mine !== round || closed) return;
      if (!lines.some((line) => line.fields.some((field) => field.value !== field.original))) report(truth);
      const shownFirst = truth.claims.slice(0, 200);
      tests.replaceChildren(...[h('details', {}, h('summary', {}, `${plural(truth.claims.length, 'test')} it made`), h('ul', {}, shownFirst.map((claim) => h('li', { class: claim.verdict }, h('span', {}, claim.says), h('small', {}, claim.how))))),
        truth.not_checked.length > 0 && h('details', {}, h('summary', {}, `${plural(truth.not_checked.length, 'field')} it cannot check`), h('p', {}, 'These are labels, or numbers it has no second way to work out. A wrong value here would get past it.'), h('p', { class: 'fields' }, truth.not_checked.map((field) => h('code', {}, field))))].filter(Boolean));
    } catch (error) { word.textContent = 'Not checked'; why.textContent = error.message; verdict.dataset.verdict = 'not_checked'; }
  }

  // The command, the whole answer and where it came from.
  function paper() {
    const run = runs.get(shown), { result } = run, command = `python ${item.entrypoint} ${run.argv.map((part) => (/[\s()]/.test(part) ? `"${part}"` : part)).join(' ')}`;
    const made = (result?.artifacts ?? []).map((file) => run.names().find((name) => file.path.endsWith(name))).filter(Boolean);
    const button = (label, text) => h('button', { type: 'button', class: 'plain-button', onclick: (event) => copy(text, event.currentTarget) }, label);
    papers.replaceChildren(
      h('div', { class: 'install' }, h('h3', {}, 'Give it to your agent'), h('p', {}, `${item.runtime} One Python file, ${id === 'cad-rescue' ? 'GPL-3.0' : 'MIT'} licensed.`),
        h('pre', {}, h('code', {}, `codex plugin marketplace add fortunexbt/fieldwork-plugins\ncodex plugin add ${id}@fieldwork`)), button('Copy the two commands', `codex plugin marketplace add fortunexbt/fieldwork-plugins\ncodex plugin add ${id}@fieldwork`),
        h('p', {}, 'Then ask for something like this:'), h('ul', { class: 'prompts' }, item.prompts.map((prompt) => h('li', {}, h('q', {}, prompt), button('Copy', prompt)))),
        h('p', { class: 'files' }, h('a', { href: `cli/${id}.py`, download: item.entrypoint }, 'The tool'), h('a', { href: `check/${id}.mjs`, download: 'check.mjs' }, 'Its checker'), h('a', { href: `${catalog.repository}/tree/main/plugins/${id}` }, 'Source'))),
      h('div', { class: 'raw' }, h('h3', {}, 'Run it yourself'), h('pre', {}, h('code', {}, `${command} --json > answer.json\nnode check.mjs answer.json`)), button('Copy both lines', `${command} --json > answer.json\nnode check.mjs answer.json`),
        h('p', {}, h('code', {}, `exit ${result?.exit_code ?? run.exit}`), ` ${{ 0: 'means it is fine', 3: 'means it finished and something needs a decision', 1: 'means it could not finish', 2: 'means the command was wrong' }[result?.exit_code ?? run.exit] ?? ''}. `, 'Every tool uses the same codes.'),
        result && h('details', { ontoggle(event) { const box = event.currentTarget.querySelector('pre'); if (!box.textContent) box.textContent = JSON.stringify(result, (key, value) => (Array.isArray(value) && value.length > 40 ? [...value.slice(0, 6), `${value.length - 6} more`] : value), 2); } }, h('summary', {}, 'The answer as JSON'), h('pre', { class: 'json' })),
        result && h('details', {}, h('summary', {}, 'Where it came from'), h('dl', { class: 'origin' }, h('div', {}, h('dt', {}, 'Tool'), h('dd', {}, `version ${result.provenance.tool_version}, SHA-256 ${result.provenance.tool_sha256.slice(0, 16)}`)), result.provenance.inputs.map((input) => h('div', {}, h('dt', {}, input.name), h('dd', {}, `${count(input.bytes)} bytes, SHA-256 ${input.sha256.slice(0, 16)}`))),
          !run.own && h('div', {}, h('dt', {}, 'Sample'), h('dd', {}, item.demo.input.about, ' ', h('a', { href: item.demo.input.url }, item.demo.input.credit))))),
        made.length > 0 && h('p', { class: 'files' }, made.map((name) => h('button', { type: 'button', class: 'plain-button', onclick: async () => save(name, await run.file(name)) }, `Save ${name}`))),
        run.stderr && !result && h('pre', { class: 'json' }, run.stderr.slice(-1500))));
  }

  async function go(steps, files, { own = false, keep = false } = {}) {
    if (busy) return;
    busy = true;
    second.toggleAttribute('data-busy', true);
    describe(own ? 'Reading your file' : 'Getting ready to run');
    try {
      const fresh = await execute(id, steps, files, { folder: `run${session += 1}`, own, onText: (text) => { if (!closed) describe(text); } });
      const failed = [...fresh.values()].find((run) => !run.result || run.result.status === 'error'), worked = [...fresh.entries()].filter(([, run]) => run.result && run.result.status !== 'error');
      if (!worked.length || (failed && !own)) { describe(failed?.result?.summary ?? 'The tool stopped without an answer.'); delete state.dataset.busy; return; }
      agrees = own || keep ? null : [...new Set(worked.flatMap(([name, run]) => differences(run.result.data, saved.get(name)?.result.data ?? null)))];
      runs = keep ? new Map([...runs, ...worked]) : new Map(worked);
      for (const [name, run] of runs) if (!Object.keys(run.pictures).length && saved.has(name) && !own) run.pictures = saved.get(name).pictures;
      ran.set(id, runs);
      if (closed) return;
      if (keep || !runs.has(shown)) shown = worked[0][0];
      if (agrees?.length === 0) { paper(); describe(); } else await mount();
    } catch (error) { if (!closed) { describe(`${error.message}. The recorded answer is still here.`); delete state.dataset.busy; } } finally { busy = false; second.removeAttribute('data-busy'); }
  }

  function ownFile() {
    if (view.offline) {
      current = { id, close() { closed = true; dispose?.(); }, take() { host.querySelector('.own').scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
      return h('section', { class: 'own', 'aria-label': 'Your own file' }, h('div', {}, h('h3', {}, 'Try it on your own file'), h('p', {}, view.offline.why)),
        h('div', { class: 'own-controls' }, h('button', { type: 'button', class: 'button', onclick: (event) => copy(view.offline.command, event.currentTarget) }, 'Copy the command')), h('pre', { class: 'own-note' }, h('code', {}, view.offline.command)));
    }
    const values = Object.fromEntries((view.fields ?? []).map((field) => [field.name, field.value ?? '']));
    const input = h('input', { type: 'file', multiple: true, accept: view.types || undefined, class: 'visually-hidden', id: 'own-file', onchange: () => take([...input.files]) }), note = h('p', { class: 'own-note', role: 'status' });
    const whole = view.folder && h('input', { type: 'file', webkitdirectory: true, class: 'visually-hidden', id: 'own-folder', onchange: () => take([...whole.files].filter((file) => file.webkitRelativePath.split('/').length < 3)) });
    async function take(list) {
      const files = {};
      if (list.reduce((sum, file) => sum + file.size, 0) > 350e6) { note.textContent = 'That is over 350 MB, more than this page can hold. The installed plugin has no such limit.'; return; }
      for (const file of list) files[file.name] = new Uint8Array(await file.arrayBuffer());
      const plan = await view.own(files, values, (text) => { note.textContent = text; });
      input.value = '';
      if (plan.error) { note.textContent = plan.error; return; }
      note.textContent = '';
      state.scrollIntoView({ block: 'center', behavior: 'smooth' });
      await go(plan.steps, plan.files, { own: true });
    }
    current = { id, close() { closed = true; dispose?.(); }, take };
    const drop = h('section', { class: 'own', 'aria-label': 'Your own file' }, h('div', {}, h('h3', {}, 'Try it on your own file'), h('p', {}, `${view.accepts} It is read in this page and never uploaded.`)),
      h('div', { class: 'own-controls' }, (view.fields ?? []).map((field) => h('label', {}, field.label, h('input', { ...field, value: field.value, oninput: (event) => { values[field.name] = event.currentTarget.value.trim(); } }))),
        view.optional && h('button', { type: 'button', class: 'button', onclick: () => take([]) }, 'Look it up'), h('label', { class: 'button', for: 'own-file' }, 'Choose a file'), input, whole && [h('label', { class: 'button', for: 'own-folder' }, 'Choose a folder'), whole]), note);
    return drop;
  }

  await mount();
  // The recording is on screen by now. Run the same commands here and take over from it.
  if (!view.offline && !ran.has(id) && !closed) {
    const files = {};
    const [first] = saved.values();
    await Promise.all(item.demo.inputs.map(async (input) => { files[input.path] = await first.file(input.path); }));
    if (!closed) go(item.demo.steps.map(({ name, argv }) => ({ name, argv })), files);
  }
}

export const take = (files) => current?.take(files);
