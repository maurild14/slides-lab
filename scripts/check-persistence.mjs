// Run against a local server with disposable data. No calls to an AI engine.
import assert from "node:assert/strict";
import puppeteer from "puppeteer";

const origin = process.env.SLIDES_QA_ORIGIN ?? "http://127.0.0.1:3000";
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const created = [];
const frame = 'iframe[sandbox="allow-same-origin"]';
const html = (i) => `<div style="position:relative;width:1080px;height:1350px;background:#ab1122"><div id="text" style="position:absolute;left:100px;top:160px;width:800px;height:120px;font:64px Arial;color:black">ORIGINAL ${i}</div></div>`;

async function api(path, method = "GET", body) {
  const res = await fetch(origin + path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.ok(res.ok, `${method} ${path} HTTP ${res.status}`);
  return res.json();
}

const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewport({ width: 1600, height: 960 });
  const button = label => `button[aria-label="${label}"]`;
  const click = label => page.locator(button(label)).click();
  const ready = (text = "") => page.waitForFunction((selector, value) => {
    const doc = document.querySelector(selector)?.contentDocument;
    return doc?.getElementById("__oc_inspector_styles__") &&
      document.querySelector(selector).getBoundingClientRect().width > 180 &&
      doc.body.textContent.includes(value);
  }, {}, frame, text);
  const open = async (n = 2) => {
    const { id } = await api("/api/carousels", "POST", { name: "Persistence test" });
    const url = "/api/carousels/" + id;
    created.push(url);
    for (let i = 0; i < n; i++) await api(url + "/slides?audit=0", "POST", { html: html(i) });
    await page.goto(origin + "/carousel/" + id, { waitUntil: "domcontentloaded" });
    if (n) await ready("ORIGINAL 0");
    else await page.waitForSelector(button("Add a blank slide"));
    return { url, read: () => api(url) };
  };
  const removeText = async () => {
    const { x, y } = await page.$eval(frame, iframe => {
      const r = iframe.getBoundingClientRect();
      return { x: r.left + r.width * 0.28, y: r.top + r.height * 0.16 };
    });
    await page.mouse.click(x, y);
    await page.keyboard.press("Delete");
    await page.waitForFunction(selector =>
      !document.querySelector(selector)?.contentDocument?.getElementById("text"), {}, frame);
  };
  const saved = () => page.waitForResponse(res =>
    res.request().method() === "PUT" && res.url().includes("/slides/") && res.ok());

  const empty = await open(0);
  assert.ok(await page.$eval(button("Full-screen view"), el => el.disabled));
  await click("Elements");
  await click("Insert Square");
  await ready();
  assert.equal((await empty.read()).slides.length, 1);
  assert.equal(await page.$eval(frame, f => f.contentDocument.body.firstElementChild.children.length), 1);
  await page.setViewport({ width: 390, height: 844 });
  await page.waitForFunction(selector =>
    document.querySelector(selector)?.getBoundingClientRect().width > 180, {}, frame);
  await page.setViewport({ width: 1600, height: 960 });

  const deck = await open();
  await click("Next slide");
  await ready("ORIGINAL 1");
  await click("Previous slide");
  await ready("ORIGINAL 0");
  assert.deepEqual((await deck.read()).slides.map(s => s.previousVersions.length), [0, 0]);
  await click("Design");
  assert.equal(await page.$eval('input[aria-label="Background color"]', el => el.value), "#ab1122");
  await Promise.all([saved(), removeText()]);
  const thumb = '[aria-label="Go to slide 1"] iframe';
  assert.ok(await page.$eval(thumb, f => !f.srcdoc.includes("ORIGINAL 0")));
  await click("Full-screen view");
  await page.waitForSelector('[role="dialog"] iframe');
  assert.ok(await page.$eval('[role="dialog"] iframe', f => !f.srcdoc.includes("ORIGINAL 0")));
  await page.keyboard.press("Escape");
  await page.waitForSelector('[role="dialog"]', { hidden: true });
  await page.evaluate(() => document.querySelector('input[value="1:1"]').closest("label").click());
  await Promise.all([
    page.waitForResponse(res => res.url().endsWith("/reflow") && res.ok()),
    page.locator("::-p-text(Rescale the content)").click(),
  ]);
  const after = await deck.read();
  assert.equal(after.aspectRatio, "1:1");
  assert.doesNotMatch(after.slides[0].html, /ORIGINAL 0/);

  // The first version is byte-identical to the pinned iframe source. Merely
  // changing the React prop would leave the edited DOM behind.
  const restored = await open();
  await Promise.all([saved(), removeText()]);
  await click("Revert slide 1 to its previous version");
  await ready("ORIGINAL 0");
  await Promise.all([saved(), removeText()]);
  assert.doesNotMatch((await restored.read()).slides[0].html, /ORIGINAL 0/);

  const other = await open();
  const slide = (await other.read()).slides[0];
  await api(other.url + "/slides/" + slide.id, "PUT", { html: html("REMOTE") });
  await removeText();
  await click("Next slide");
  await page.waitForFunction(() => document.body.innerText.includes("Another edit was saved elsewhere"));
  assert.match((await other.read()).slides[0].html, /REMOTE/);
  assert.equal(await page.$eval(frame, f => f.contentDocument.body.textContent), "");


  const pending = await open();
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const saving = new Promise(resolve => { started = resolve; });
  await page.setRequestInterception(true);
  page.on("request", async request => {
    if (request.method() === "PUT" && request.url().includes(pending.url + "/slides/")) {
      started();
      await gate;
    }
    await request.continue();
  });
  await removeText();
  await Promise.race([
    saving,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error("Autosave did not start")), 8000).unref();
    }),
  ]);
  await click("Duplicate slide 1");
  assert.equal((await pending.read()).slides.length, 2);
  const copy = page.waitForResponse(res => res.url().endsWith("/duplicate") && res.ok());
  release();
  await copy;
  const result = (await pending.read()).slides;
  assert.equal(result.length, 3);
  assert.doesNotMatch(result[1].html, /ORIGINAL 0/);
  assert.deepEqual(errors, []);
  console.log("Editor persistence, conflict, preview, resizing and creation checks passed");
} finally {
  await browser.close();
  for (const url of created) await api(url, "DELETE");
}
