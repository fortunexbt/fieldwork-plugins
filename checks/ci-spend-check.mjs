const TOOL = "ci-spend-check";

// Counts from the raw run records with its own grouping. Times are whole seconds, so the
// totals here are integers until the last division.
const BAD = ["failure", "timed_out", "startup_failure", "action_required"];
const seconds = (from, to) => { const [a, b] = [Date.parse(from), Date.parse(to)]; return Number.isFinite(a) && Number.isFinite(b) && b >= a ? (b - a) / 1000 : null; };
const known = (list) => list.filter((value) => value !== null);
const added = (list) => list.reduce((sum, value) => sum + value, 0);
const inMinutes = (list) => (known(list).length ? added(known(list)) / 60 : null);

function readRuns(payload) {
  const rows = Array.isArray(payload) ? payload : payload.workflow_runs ?? [], runs = new Map();
  let repeats = 0, blind = 0;
  for (const row of rows) {
    const id = `${row.id}/${row.run_attempt ?? 1}`;
    if (runs.has(id)) { repeats += 1; continue; }
    const done = row.status === "completed", failed = done && BAD.includes(row.conclusion), jobs = Array.isArray(row.jobs) ? row.jobs : row.jobs?.jobs ?? [];
    const unique = [...new Map(jobs.map((job, index) => [job.id ?? `#${index}`, job])).values()];
    const spans = unique.map((job) => (job.status === "completed" && job.conclusion !== "skipped" ? seconds(job.started_at, job.completed_at) : null));
    blind += spans.filter((span) => span === null).length;
    const broke = failed ? unique.find((job) => BAD.includes(job.conclusion)) : null;
    const whole = done ? seconds(row.run_started_at, row.updated_at) : null;
    runs.set(id, { row, done, failed, whole, spans: known(spans), spent: known(spans).length ? added(known(spans)) : whole, workflow: String(row.workflow_id ?? row.path ?? row.name ?? "unknown"),
      name: String(row.name ?? "Unnamed workflow").replace(/ - Update #\d+$/, ""), job: broke ? broke.name || "unnamed job" : null, step: broke?.steps?.find?.((step) => BAD.includes(step.conclusion))?.name ?? null });
  }
  const order = (run) => [run.row.run_started_at ?? "", String(run.row.id), String(run.row.run_attempt ?? 1)].join("\u0000");
  return { runs: [...runs.values()].sort((a, b) => (order(a) < order(b) ? -1 : 1)), repeats, blind, total: Array.isArray(payload) ? null : payload.total_count ?? null };
}
const groupBy = (list, key) => { const out = new Map(); for (const item of list) { const id = key(item); if (!out.has(id)) out.set(id, []); out.get(id).push(item); } return out; };
const title = (members) => { const names = new Set(members.map((run) => run.name)), { path } = members[0].row; return names.size === 1 || !path ? members[0].name : path.split("/").at(-1).replace(/\.[^.]+$/, ""); };
const point = (run) => ({ run_id: run.row.id, started: run.row.run_started_at ?? null, url: run.row.html_url ?? null });

async function analyze(run) {
  const payload = JSON.parse(text(await run.input())), { runs, repeats, blind, total } = readRuns(payload), usable = runs.filter((item) => item.row.id !== undefined && item.row.id !== null), failed = usable.filter((item) => item.failed);
  run.same("runs_analyzed", usable.length, `The file holds ${usable.length} run attempts.`, "Counted them by ID.");
  run.same("available_run_count", total, "GitHub's own count is quoted.", "Read it from the file.");
  run.same("sampled", total !== null && total > new Set(usable.map((item) => String(item.row.id))).size, "It says whether runs are missing.", "Compared the two counts.");
  run.same("duplicate_records_ignored", repeats, "Repeated records are counted once.", "Looked for repeated IDs.");
  run.same("unknown_run_durations", usable.filter((item) => item.whole === null).length, "Runs without a length are not counted as zero.", "Looked for missing times.");
  run.same("unknown_job_durations", blind, "Jobs without a length are not counted as zero.", "Looked for missing times.");
  run.same("failed_runs", failed.length, `${failed.length} runs failed.`, "Read each conclusion.");
  run.same("measured_minutes", added(known(usable.map((item) => item.spent))) / 60, "The measured time is right.", "Added the seconds between timestamps.", { digits: 3 });
  const places = [...groupBy(failed, (item) => JSON.stringify([item.workflow, item.job, item.step])).values()], stated = run.data.failure_signatures, order = [], wasted = [];
  run.same("failure_signatures.length", places.length, `They broke in ${places.length} different places.`, "Grouped them by workflow, job and first failed step.");
  stated.forEach((item, index) => {
    const at = `failure_signatures[${index}]`, members = places.find((list) => list[0].workflow === item.workflow_id && list[0].job === item.job && list[0].step === item.step && !order.includes(list));
    if (!members) { run.test(at, false, `Place ${index + 1} is real.`, "Looked for a failure there."); return; }
    order.push(members);
    const last = members.at(-1), later = usable.find((other) => other.workflow === last.workflow && other.row.conclusion === "success" && other.row.run_started_at > last.row.run_started_at), again = known(members.slice(1).map((member) => member.spent));
    wasted.push(Math.round(added(again) / 60 * 1000) / 1000);
    run.same(at, {
      workflow: title(members), workflow_id: last.workflow, job: last.job, step: last.step, failures: members.length, repeats: members.length - 1, minutes: SKIP, repeat_minutes: SKIP,
      commits: new Set(members.map((member) => member.row.head_sha).filter(Boolean)).size, branches: [...new Set(members.map((member) => member.row.head_branch).filter(Boolean))].sort((a, b) => (a < b ? -1 : 1)),
      first_failure: point(members[0]), last_failure: point(last), next_success: later ? point(later) : null, run_ids: members.map((member) => member.row.id),
    }, `${members.length} runs broke at ${[title(members), last.job, last.step].filter(Boolean).join(" / ")}.`, "Listed the runs that failed there.");
    run.same(`${at}.minutes`, inMinutes(members.map((member) => member.spent)), "The time they took is right.", "Added the seconds between timestamps.", { digits: 3 });
    run.same(`${at}.repeat_minutes`, again.length || members.length === 1 ? added(again) / 60 : null, "The time after the first failure is right.", "Left out the first and added the rest.", { digits: 3 });
  });
  run.test("failure_signatures.length", stated.every((item, index) => !index || item.failures <= stated[index - 1].failures), "The worst place comes first.", "Compared the counts.");
  run.same("repeat_minutes", added(wasted), "The repeated time adds up.", "Added the places.", { digits: 3 });
  const commits = [...groupBy(usable.filter((item) => item.row.head_sha && item.done), (item) => JSON.stringify([item.workflow, item.name, item.row.head_sha])).values()], entry = (list) => ({ workflow: list[0].name, commit: list[0].row.head_sha, run_ids: list.map((item) => item.row.id) });
  run.same("mixed_result_commits", commits.filter((list) => list.some((item) => item.failed) && list.some((item) => item.row.conclusion === "success")).map(entry), "Commits that both passed and failed are listed.", "Compared the runs of each commit.");
  run.same("double_triggered_commits", commits.filter((list) => ["push", "pull_request"].every((event) => list.some((item) => item.row.event === event))).map(entry), "Commits that were checked twice are listed.", "Compared what started the runs of each commit.");
  run.same("billed_cost", null, "No bill is claimed.", "The records hold times, not prices.");
  run.test("workflows.length", run.data.workflows.every((flow, index) => !index || (flow.failed_runs ?? 0) <= run.data.workflows[index - 1].failed_runs), "The workflow that failed most comes first.", "Compared the counts.");
  const flows = groupBy(usable, (item) => item.workflow);
  run.same("workflows.length", flows.size, `There are ${flows.size} workflows.`, "Counted them by ID.");
  run.data.workflows.forEach((flow, index) => {
    const at = `workflows[${index}]`, members = flows.get(flow.workflow_id) ?? [], bad = members.filter((item) => item.failed), done = members.filter((item) => item.done), jobs = members.flatMap((item) => item.spans);
    if (!members.length) { run.test(at, false, "The workflow is in the file.", "Looked for its ID."); return; }
    run.same(at, {
      workflow_id: members[0].workflow, name: title(members), runs: members.length, completed_runs: done.length, failed_runs: bad.length, cancelled_runs: done.filter((item) => item.row.conclusion === "cancelled").length, successful_runs: done.filter((item) => item.row.conclusion === "success").length,
      failure_rate: SKIP, run_elapsed_minutes: SKIP, failed_elapsed_minutes: SKIP, measured_job_minutes: SKIP, rounded_job_minutes: jobs.length ? added(jobs.map((value) => Math.max(1, Math.ceil(value / 60)))) : null, recommendations: SKIP, evidence: SKIP,
    }, `${title(members)} ran ${members.length} times and failed ${bad.length}.`, "Counted its runs.");
    run.same(`${at}.failure_rate`, done.length ? bad.length / done.length : null, "Its failure rate is right.", "Divided the two counts.", { digits: 4 });
    const advice = [[bad.length > 1, /failure logs/], [members.some((item) => item.done && item.row.conclusion === "cancelled"), /cancellation/], [known(members.map((item) => item.whole)).some(Boolean) && !jobs.length, /job timestamps/]].filter(([due]) => due);
    run.test(`${at}.recommendations`, flow.recommendations.length === advice.length && advice.every(([, words], place) => words.test(flow.recommendations[place])), "Its advice follows from its counts.", "Applied the three rules again.");
    for (const [key, value] of [["run_elapsed_minutes", inMinutes(members.map((item) => item.whole))], ["failed_elapsed_minutes", inMinutes(bad.map((item) => item.whole))], ["measured_job_minutes", jobs.length ? added(jobs) / 60 : null]]) run.same(`${at}.${key}`, value, `Its ${key.replaceAll("_", " ")} are right.`, "Added the seconds between timestamps.", { digits: 3 });
    run.same(`${at}.evidence`, members.map((item) => ({ run_id: item.row.id, attempt: item.row.run_attempt ?? 1, status: item.row.status ?? null, conclusion: item.row.conclusion ?? null, url: item.row.html_url ?? null, elapsed_minutes: item.whole === null ? null : item.whole / 60 })), "The runs listed for it are its runs.", "Compared each one with the file.", { digits: 3 });
  });
  run.same("timeline", usable.map((item) => {
    const place = order.findIndex((list) => list.includes(item));
    return { run_id: item.row.id, attempt: item.row.run_attempt ?? 1, workflow: item.name, event: item.row.event ?? null, branch: item.row.head_branch ?? null, commit: item.row.head_sha?.slice(0, 7) ?? null, started: item.row.run_started_at ?? null,
      minutes: item.spent === null ? null : item.spent / 60, conclusion: item.row.conclusion ?? null, signature: place < 0 ? null : place, repeat: place >= 0 && order[place][0] !== item, url: item.row.html_url ?? null };
  }), "The timeline has every run once, in order.", "Rebuilt it from the file.", { digits: 3 });
}
const rules = { analyze };
