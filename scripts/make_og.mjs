// Renders site/og.png from the built page: the case, open, with one line of text.
//   python scripts/build_site.py && python -m http.server 8931 -d .artifacts/site
//   node scripts/make_og.mjs http://127.0.0.1:8931
// Needs Playwright: npx playwright@1.64.1 install chromium
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: "reduce" });
await page.goto(process.argv[2], { waitUntil: "networkidle" });
await page.addStyleTag({ content: `
  .lid { display: grid !important; min-height: 105px !important; height: 105px; padding: 0 44px; }
  .lid > header, .proof, .pitch p { display: none !important; } .pitch { grid-column: 1 / -1; }
  .pitch h1 { font-size: 40px; white-space: nowrap; } .below, footer { display: none !important; }` });
await page.waitForTimeout(400);
await page.screenshot({ path: fileURLToPath(new URL("../site/og.png", import.meta.url)) });
await browser.close();
