// Drives the built site: the front, every bench, a wrong number, and a visitor's own file.
//   python scripts/build_site.py && node tests/browser.mjs [chromium|webkit] [desktop|phone]
// Needs Playwright. Screenshots go to .artifacts/screens.
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";

const [engine = "chromium", size = "desktop"] = process.argv.slice(2);
const ROOT = fileURLToPath(new URL("..", import.meta.url)), SITE = join(ROOT, ".artifacts/site"), OUT = join(ROOT, ".artifacts/screens");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".woff2": "font/woff2", ".wasm": "application/wasm" };
mkdirSync(OUT, { recursive: true });
const server = createServer((request, response) => {
  const path = join(SITE, normalize(decodeURIComponent(new URL(request.url, "http://x").pathname))), file = path.endsWith("/") ? `${path}index.html` : path;
  if (!file.startsWith(SITE) || !existsSync(file)) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((ready) => { server.listen(0, "127.0.0.1", ready); });
const home = `http://127.0.0.1:${server.address().port}/`;

const browser = await playwright[engine].launch(), problems = [], errors = [];
const page = await browser.newPage(size === "phone" ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
const shot = (name, fullPage = false) => page.screenshot({ path: join(OUT, `${engine}-${size}-${name}.png`), fullPage });
const expect = (ok, text) => { console.log(ok ? "ok  " : "FAIL", text); if (!ok) problems.push(text); };
const settled = (selector, value, timeout = 60_000) => page.waitForFunction(([where, wanted]) => document.querySelector(where)?.dataset.verdict === wanted, [selector, value], { timeout }).then(() => true, () => false);
const fits = async (where) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${where} does not scroll sideways`);
async function reaches(where) {
  const small = await page.evaluate(() => [...document.querySelectorAll("button, a.button, label.button, .own input, select, nav a")].filter((node) => node.offsetParent && node.type !== "file").map((node) => [node.getBoundingClientRect().height, node.textContent.trim() || node.ariaLabel]).filter(([height]) => height < 43.5));
  expect(!small.length, `${where} has touch targets of 44 pixels${small.length ? `, except ${JSON.stringify(small.slice(0, 4))}` : ""}`);
}

await page.goto(home, { waitUntil: "load" });
expect(await settled("#ruling", "holds"), "the first answer holds");
await page.waitForTimeout(600);
await shot("case");
await page.locator("#claim .number").fill("71.4");
expect(await settled("#ruling", "broken", 15_000), "a wrong number in the first sentence is caught");
await shot("caught");
await shot("case-full", true);
await fits("the case");
if (size === "phone") await reaches("the case");

for (const { id } of JSON.parse(await page.locator("#catalog").textContent()).plugins) {
  await page.evaluate((next) => { location.hash = next; }, id);
  await page.waitForFunction((next) => document.querySelector(`#bench:not([hidden]) .lifted[src*="${next}"]`), id);
  const live = id === "fit-to-upload" || await page.waitForFunction(() => /^Run in this page/.test(document.querySelector(".state").textContent), null, { timeout: 90_000 }).then(() => true, () => false);
  expect(live, `${id} runs in the page: ${await page.locator(".state").textContent()}`);
  expect(await settled(".verdict", "holds"), `${id} holds: ${await page.locator(".why").textContent()}`);
  await page.waitForTimeout(500);
  await shot(id);
  await shot(`${id}-full`, true);
  await fits(id);
  if (size === "phone") await reaches(id);
}

// Someone's own file, with a value only that file has.
await page.evaluate(() => { location.hash = "tablebeam"; });
await page.waitForSelector('.lifted[src*="tablebeam"]');
await page.waitForTimeout(500);
await page.locator("#own-file").setInputFiles({ name: "tips.csv", mimeType: "text/csv", buffer: Buffer.from("day,tip\nMon,0.10\nMon,0.20\nTue,4.05\n") });
expect(await page.waitForFunction(() => /^Your file/.test(document.querySelector(".state").textContent), null, { timeout: 60_000 }).then(() => true, () => false), "a visitor's own table runs");
expect(await settled(".verdict", "holds"), "and its answer holds");
await shot("own-file");

if (engine === "chromium" && size === "desktop") {
  await page.evaluate(() => { location.hash = "fit-to-upload"; });
  await page.getByRole("button", { name: "Run the sample here" }).click();
  await page.waitForSelector(".state[data-busy]");
  await page.waitForSelector(".state:not([data-busy])", { timeout: 300_000 }).catch(() => {});
  expect(/^Run in this page/.test(await page.locator(".state").textContent()), `FFmpeg runs in the page: ${await page.locator(".state").textContent()}`);
  expect(await settled(".verdict", "holds"), "and its answer holds");
  await shot("ffmpeg");
}
expect(!errors.length, `no console errors${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
await browser.close();
server.close();
process.exit(problems.length ? 1 : 0);
