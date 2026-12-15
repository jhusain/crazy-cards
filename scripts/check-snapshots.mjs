// Run with Playwright available and a localhost server serving dist/.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const base = process.argv[2] ?? "http://127.0.0.1:8173/";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const errors = [];
async function session(reducedMotion = "reduce") {
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"],
    viewport: { width: 390, height: 844 }, reducedMotion });
  page.on("pageerror", e => errors.push(e.message));
  page.on("websocket", socket => errors.push(socket.url()));
  page.setDefaultTimeout(15000);
  return page;
}
async function copy(page) {
  await page.bringToFront();
  await page.click("#copy-state-link");
  await page.waitForFunction(() => document.querySelector("#debug-toast").textContent === "State link copied");
  const url = await page.evaluate(() => navigator.clipboard.readText());
  assert(url.startsWith(base + "#state="));
  return url;
}
const state = url => JSON.parse(Buffer.from(url.split("#state=")[1], "base64url"));
const revision = page => page.getAttribute("#table", "data-revision");
const waitFor = (page, n) => page.waitForSelector(`#table[data-revision="${n}"]`);
try {
  const a = await session();
  await a.goto(base + "?debug=true");
  await a.waitForSelector("#copy-state-link:enabled");
  await a.click("#menu-toggle");
  await a.click("#open-settings");
  await a.click("#test-losing-round:enabled");
  await a.waitForSelector('#table[data-turn="1"]');
  const start = Number(await revision(a));
  await waitFor(a, start + 1);
  const after = await copy(a);
  await a.click("#undo");
  await waitFor(a, start);
  const url = await copy(a);
  assert.equal(state(url).match.turn, 1);
  const b = await session("no-preference");
  await b.addInitScript(() => {
    const token = "12345678-1234-4123-a123-123456789012";
    sessionStorage.setItem("crazy-eights.hosted-match", JSON.stringify({ room: token, password: token, credential: token }));
  });
  await b.goto(url);
  await b.waitForSelector("#resume");
  const hand = await b.locator("#opponent-hand").boundingBox();
  const controls = await b.locator("#snapshot-controls").boundingBox();
  for (const [axis, size] of [["x", "width"], ["y", "height"]]) {
    assert(Math.abs(hand[axis] + hand[size] / 2 - controls[axis] - controls[size] / 2) < 1);
  }
  await b.reload();
  await b.waitForSelector("#resume");
  await b.waitForTimeout(2000);
  assert.equal(await revision(b), String(start));
  assert(await b.isDisabled("#undo"));
  assert(await b.isDisabled("#stock-pile"));
  assert.deepEqual(state(await copy(b)), state(url));
  await b.click("#resume");
  await waitFor(b, start + 1);
  assert.deepEqual(state(await copy(b)), state(after));
  await b.click("#stock-pile");
  await waitFor(b, start + 2);
  await b.click("#undo");
  await waitFor(b, start + 1);
  await b.click("#undo");
  await waitFor(b, start);
  assert(await b.isDisabled("#undo"));
  await b.click("#resume");
  await waitFor(b, start + 1);
  await b.click("#undo");
  assert(await b.isDisabled("#undo"));
  // Interrupt a scheduled AI action, then resume a human turn without an automatic move.
  await a.click("#resume");
  await a.click("#undo");
  await a.waitForSelector("#resume");
  const paused = await revision(a);
  await a.waitForTimeout(2000);
  assert.equal(await revision(a), paused);
  await b.click("#resume");
  await waitFor(b, start + 1);
  await b.click("#stock-pile");
  await waitFor(b, start + 2);
  await b.click("#undo");
  await b.click("#resume");
  await b.waitForTimeout(1800);
  assert.equal(await revision(b), String(start + 1));
  assert(await b.isEnabled("#stock-pile"));
  const c = await session();
  await c.goto(base + "#state=bad");
  await c.waitForSelector("#table[data-revision]");
  assert(await c.isHidden("#snapshot-controls"));
  assert(await c.isHidden("#network-dialog"));
  assert.deepEqual(errors, []);
  console.log("Snapshot browser checks passed", url.length, after.length);
} finally {
  await browser.close();
}
