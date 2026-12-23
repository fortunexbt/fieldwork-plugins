const TOOL = "shipproof";

// Fetches the URL itself. A difference is proved by pointing at it: the bytes before the
// stated offset must all be equal and the byte at it must not be.
const starts = (bytes, prefix) => prefix.every((byte, index) => bytes[index] === byte);
const equal = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);
const plain = (bytes) => text(bytes).replaceAll("\r\n", "\n").trimEnd();
const isPage = (bytes) => /^\s*<(?:!doctype html|html)/i.test(text(bytes.subarray(0, 512)));

function contains(whole, part) {
  // Look for the run by its first bytes, then compare the rest.
  outer: for (let from = whole.indexOf(part[0]); from >= 0 && from + part.length <= whole.length; from = whole.indexOf(part[0], from + 1)) {
    for (let index = 1; index < part.length; index += 1) if (whole[from + index] !== part[index]) continue outer;
    return true;
  }
  return false;
}
async function gunzip(bytes) {
  try { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()); } catch { return new Uint8Array(); }
}

const rules = {
  async verify(run) {
    const { resources } = run.data;
    for (const [index, resource] of resources.entries()) {
      const where = `resources[${index}]`, { comparison, diagnosis } = resource;
      const args = run.result.provenance.arguments, asset = resource.asset ?? args[args.indexOf("--asset") + 1];
      if (!comparison) throw new Unchecked("The tool compared no bytes, so there is nothing to test again.");
      const expected = await run.input(String(asset).split("/").at(-1));
      const urls = args.flatMap((value, position) => (value === "--url" ? [args[position + 1]] : []));
      if (urls.length === resources.length) run.same(`${where}.request_url`, urls[index], "The URL is the one that was asked for.", "Read it from the command.");
      let live;
      try { live = await run.world.get(urls[index] ?? resource.request_url); } catch (error) { throw new Unchecked(`${resource.request_url} could not be fetched (${error.message}).`); }
      const served = live.bytes, same = equal(expected, served);
      run.same(`${where}.status_code`, live.status, `The URL answers ${live.status}.`, "Asked for it again.");
      run.same(`${where}.comparison.expected_bytes`, expected.length, `The local file is ${expected.length.toLocaleString("en")} bytes.`, "Measured it.");
      run.same(`${where}.comparison.served_bytes`, served.length, `The URL serves ${served.length.toLocaleString("en")} bytes.`, "Fetched it and measured.");
      run.test(`${where}.result`, same ? resource.result === "match" || resource.checks.some((item) => item.result !== "match") : resource.result === "mismatch", same ? "The live file is the local file." : "The live file is not the local file.", "Compared them byte by byte.");
      if (same) {
        run.same(`${where}.comparison.first_difference`, null, "There is no difference to point at.", "Compared them byte by byte.");
        run.same(`${where}.comparison.shared_bytes`, expected.length, "Every byte is shared.", "Compared them byte by byte.");
        run.same(`${where}.comparison.regions`, expected.length ? [[0, expected.length, true]] : [], "The map is one matching piece.", "Compared them byte by byte.");
        run.same(`${where}.diagnosis`, null, "There is nothing to diagnose.", "The files are equal.");
      } else {
        const { offset } = comparison.first_difference;
        run.test(`${where}.comparison.first_difference.offset`, equal(expected.subarray(0, offset), served.subarray(0, offset)) && expected[offset] !== served[offset], `The files agree up to byte ${offset.toLocaleString("en")} and differ there.`, "Compared both sides of it.");
        run.same(`${where}.comparison.first_difference.line`, expected.subarray(0, offset).filter((byte) => byte === 10).length + 1, "It is on the stated line.", "Counted the line breaks before it.");
        const near = (bytes) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(Math.max(0, offset - 12), offset + 28));
        for (const [key, bytes] of [["expected", expected], ["served", served]]) {
          const quote = near(bytes);
          if (quote.includes("\ufffd")) continue; // A cut character has no single right spelling.
          run.same(`${where}.comparison.first_difference.${key}`, quote, `The ${key} text is quoted from the file.`, "Read the same bytes.");
        }
        let next = 0, found = true;
        for (const region of comparison.regions) {
          const [from, length, present] = region;
          if (from !== next || region.length !== 3 || typeof present !== "boolean") found = false;
          next = from + length;
          if (contains(served, expected.subarray(from, next)) !== present && (present || length < 48)) {
            // A piece marked as shared may be several shared cuts in a row, so test it cut by cut.
            for (let step = from; step < next; step += 48) if (present && !contains(served, expected.subarray(step, Math.min(next, step + 48)))) found = false;
          } else if (!present && contains(served, expected.subarray(from, next))) found = false;
        }
        run.test(`${where}.comparison.regions`, found && (comparison.regions.length >= 400 || next === expected.length), "Every piece marked as shared is in the live file, and every other piece is not.", "Searched for each one.");
        run.same(`${where}.comparison.shared_bytes`, comparison.regions.filter((item) => item[2]).reduce((sum, item) => sum + item[1], 0), "The shared bytes add up.", "Added the shared pieces.");
        const previous = args.flatMap((value, position) => (value === "--previous" ? [args[position + 1]] : [])).map((path) => String(path).split("/").at(-1));
        const old = [];
        for (const name of previous) { const bytes = await run.world.file(name); if (bytes) old.push([name, bytes]); }
        const stale = old.find(([, bytes]) => equal(bytes, served));
        const cause = stale ? "previous_release" : isPage(served) && !isPage(expected) ? "html_instead_of_asset"
          : starts(served, [31, 139]) && equal(await gunzip(served), expected) ? "undeclared_gzip"
            : equal(expected.subarray(0, served.length), served) ? "truncated" : plain(expected) === plain(served) ? "line_endings_or_bom"
              : equal(served.subarray(0, expected.length), expected) ? "content_appended" : "different_content";
        run.same(`${where}.diagnosis.cause`, cause, `The cause is ${cause.replaceAll("_", " ")}.`, "Tried each explanation on the two files.");
        run.sentence(`${where}.diagnosis.detail`, diagnosis.detail);
        if (stale) run.test(`${where}.diagnosis.detail`, diagnosis.detail.includes(stale[0]), "It names the right old build.", "Compared the live file with each one.");
      }
      if (live.url) run.same(`${where}.final_url`, live.url, "It ended at the stated address.", "Followed it again.");
      if (urls.length) run.same("resources.length", urls.length, "Every URL was looked at.", "Counted them in the command.");
      const age = resource.cache, header = resource.headers;
      if (age) run.same(`${where}.cache`, { max_age_seconds: Number(/(?:s-maxage|max-age)=(\d+)/.exec(header["cache-control"])?.[1]), age_seconds: header.age === undefined ? null : Number(header.age), may_stay_cached_seconds: Math.max(0, Number(/(?:s-maxage|max-age)=(\d+)/.exec(header["cache-control"])?.[1]) - Number(header.age ?? 0)) }, "The cache times follow from the headers it recorded.", "Subtracted the age from the limit.");
      const hashes = [await sha256(expected), await sha256(served)];
      const markers = args.flatMap((value, position) => (value === "--marker" ? [args[position + 1]] : [])), body = text(served);
      resource.checks.forEach((item, position) => {
        const path = `${where}.checks[${position}]`;
        const outcome = (ok) => run.same(`${path}.result`, ok ? "match" : "mismatch", `The ${item.check.replaceAll("_", " ")} check has the right outcome.`, "Did it again on the live file.");
        const values = (wanted) => run.same(path, { ...wanted, result: SKIP }, "It compared the right two things.", "Looked at both again.");
        if (item.check === "http_status") { outcome(live.status === item.expected); values({ check: item.check, expected: item.expected, actual: live.status }); }
        else if (item.check === "sha256") { outcome(same); values({ check: item.check, expected: hashes[0], actual: hashes[1] }); }
        else if (item.check === "marker") {
          outcome(body.includes(item.marker));
          const word = (ok) => (ok ? "match" : "mismatch");
          values({ check: item.check, marker: markers[position - resource.checks.findIndex((other) => other.check === "marker")] ?? item.marker, expected_asset: word(text(expected).includes(item.marker)), served_response: word(body.includes(item.marker)) });
        }
      });
      run.test(`${where}.checks.length`, (resource.checks.filter((item) => item.check === "marker").length === markers.length || !markers.length) && ["http_status", "sha256"].every((name) => resource.checks.filter((item) => item.check === name).length === 1)
        && resource.checks.every((item) => ["http_status", "sha256", "marker", "header", "manifest_sha256", "expected_asset", "response_body"].includes(item.check) || !args.includes("--marker")), "Every check was made once, and every marker was looked for.", "Counted them in the command.");
    }
  },
};
