// Real browser regressions against one running server: node scripts/check-editor.mjs
import assert from "node:assert/strict";
import puppeteer from "puppeteer";

const base = process.env.SLIDES_QA_ORIGIN ?? "http://127.0.0.1:3000";
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const html = (labels) => `<div style="position:relative;width:1080px;height:1350px;background:white">${labels.map((text, i) => `<div id="text-${i}" style="position:absolute;left:150px;top:${180 + i * 200}px;width:700px;height:100px;font:64px Arial;color:black">${text}</div>`).join("")}</div>`;

async function json(path, method = "GET", body) {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(res.ok, `${method} ${path}: ${res.status} ${await res.clone().text()}`);
  return res.json();
}

const carousel = await json("/api/carousels", "POST", { name: "Editor regression fixture" });
let browser;
try {
  // A stylesheet before the slide container must never become the layer root.
  const slide = await json(`/api/carousels/${carousel.id}/slides?audit=0`, "POST", {
    html: "<style>.fixture { color: black }</style>" + html(["First text", "Second text"]),
  });
  browser = await puppeteer.launch({ headless: true, args: ["--disable-gpu"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setRequestInterception(true);
  let receiveChat;
  const chatRequested = new Promise((resolve) => { receiveChat = resolve; });
  page.on("request", (request) => {
    // The test needs neither a local CLI nor credentials. Hold the stream
    // open while writes use the real API and generation poll.
    if (request.url() === base + "/api/chat/check") {
      return request.respond({
        status: 200, contentType: "application/json",
        body: JSON.stringify({ engines: [{ id: "codex", label: "Codex", available: true }] }),
      });
    }
    if (request.url() === base + "/api/chat" && request.method() === "POST") receiveChat(request);
    else request.continue();
  });
  const ready = async () => {
    await page.waitForFunction(() => document.querySelector('iframe[sandbox="allow-same-origin"]')?.contentDocument?.getElementById("__oc_inspector_styles__"));
    await page.waitForFunction(() => document.querySelectorAll('aside[aria-label="Layers and properties"] li').length === 2);
  };
  const state = () => page.evaluate(() => {
    const iframe = document.querySelector('iframe[sandbox="allow-same-origin"]');
    const frame = iframe.getBoundingClientRect();
    const el = iframe.contentDocument.getElementById("text-0");
    const rect = el.getBoundingClientRect();
    const scale = frame.width / 1080;
    return {
      x: frame.left + (rect.left + 100) * scale,
      y: frame.top + (rect.top + 45) * scale,
      centerX: frame.left + (rect.left + rect.width / 2) * scale,
      centerY: frame.top + (rect.top + rect.height / 2) * scale,
      left: el.offsetLeft, width: el.offsetWidth, transform: el.style.transform,
      editing: el.isContentEditable, text: el.textContent,
    };
  });
  const drag = async (point, dx, dy) => {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + dx, point.y + dy, { steps: 5 });
    await page.mouse.up();
    await pause(100);
  };
  const control = async (key) => {
    await page.keyboard.down("Control");
    await page.keyboard.press(key);
    await page.keyboard.up("Control");
  };
  const button = (label) => `button[aria-label="${label}"]`;
  const layers = () => page.$$eval('aside[aria-label="Layers and properties"] li button[title*="double-click to rename"]', (nodes) => nodes.map((n) => n.textContent.trim()).sort());

  for (const selected of [false, true]) {
    await page.goto(`${base}/carousel/${carousel.id}`, { waitUntil: "networkidle0" });
    await ready();
    const point = await state();
    if (selected) { await page.mouse.click(point.x, point.y); await pause(500); }
    await page.mouse.click(point.x, point.y);
    await pause(80); // Let the selection overlay intercept the second press.
    await page.mouse.click(point.x, point.y);
    assert.equal((await state()).editing, true, `double click (${selected ? "selected" : "unselected"}) enters editing`);
    await page.keyboard.type("X");
    assert.ok((await state()).text.includes("X"), "typing reaches the selected text");
    await page.keyboard.press("Escape");
    assert.equal((await state()).editing, false);
    await pause(500);
  }

  const before = await state();
  await drag(before, 40, 0);
  assert.ok((await state()).left > before.left + 10, "overlay still moves text");
  const moved = await state();
  await drag(moved, 30, 0);
  assert.ok((await state()).left > moved.left + 10, "consecutive drags do not enter text editing");
  const size = await state();
  const handle = await page.$('[data-oc-handle="se"]');
  const box = await handle.boundingBox();
  await drag({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, 35, 15);
  assert.ok((await state()).width > size.width, "resize handle still resizes text");
  const rotate = await page.$('button[aria-label="Rotate"]');
  const rotationBox = await rotate.boundingBox();
  await drag({ x: rotationBox.x + 14, y: rotationBox.y + 14 }, 70, -20);
  assert.match((await state()).transform, /rotate\(/, "rotation handle still rotates text");

  await page.goto(`${base}/carousel/${carousel.id}`, { waitUntil: "networkidle0" });
  await ready();
  const first = await state();
  await page.mouse.click(first.centerX, first.centerY);
  await pause(80);
  await page.mouse.click(first.centerX, first.centerY);
  assert.equal((await state()).editing, true);
  await control("a");
  const literal = "Copy contenteditable and data-oc-selected literally";
  await page.keyboard.sendCharacter(literal);
  assert.equal((await state()).text, literal);
  const saved = page.waitForResponse((res) => res.request().method() === "PUT" && res.url().endsWith(`/slides/${slide.id}`));
  await page.click(button("Images"));
  assert.equal((await state()).editing, false, "clicking the rail finishes text editing");
  assert.ok((await saved).ok());
  assert.ok((await json(`/api/carousels/${carousel.id}`)).slides[0].html.includes(literal));
  await control("z");
  assert.equal((await state()).text, first.text, "the entire text gesture undoes in one step");

  await page.focus(button("Text"));
  await page.keyboard.press("Space");
  await page.waitForSelector(button("Insert Title"));
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.ariaLabel), "Images", "panel navigation owns Tab");
  await page.click(button("Lock Second text"));
  assert.ok(await page.$eval('button[title^="Second text"]', (el) => el.disabled), "locked rows cannot select a layer");
  await page.click(button("Unlock Second text"));
  await page.click(button("Hide Second text"));
  await control("a");
  await page.keyboard.press("Delete");
  assert.deepEqual(await layers(), ["Second text"], "Select all skips hidden layers");
  await control("z");
  await page.click(button("Show Second text"));
  await control("a");
  await page.click(button("Full-screen view"));
  await page.waitForSelector('[role="dialog"]');
  await page.keyboard.press("Delete");
  await page.keyboard.press("Escape");
  await page.waitForSelector('[role="dialog"]', { hidden: true });
  assert.equal((await layers()).length, 2, "Delete in the viewer leaves the canvas intact");

  await page.click(button("Elements"));
  const tile = await page.waitForSelector(button("Insert Square"));
  const tileBox = await tile.boundingBox();
  await drag({ x: tileBox.x + 20, y: tileBox.y + 20 }, 1, 0);
  assert.equal((await layers()).length, 3, "a one-pixel movement still counts as a click");
  await control("z");
  assert.equal((await layers()).length, 2);

  await page.click(button("AI"));
  await page.waitForSelector('textarea[aria-label="Message for the AI"]', { visible: true });
  await page.type('textarea[aria-label="Message for the AI"]', "Update the current slide");
  await page.locator(button("Send the message")).click();
  const request = await Promise.race([
    chatRequested,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Chat stream did not start")), 10000).unref()),
  ]);
  const labels = ["Agent heading", "Agent body", "Agent footer"];
  await json(`/api/carousels/${carousel.id}/slides/${slide.id}`, "PUT", { html: html(labels) });
  await pause(1600);
  await page.click(button("Elements"));
  await page.click(button("Insert Square"));
  await pause(100);
  const during = await layers();
  await request.respond({ status: 200, contentType: "text/event-stream", body: 'data: {"type":"result","text":"Done"}\n\n' });
  await pause(1200);
  assert.deepEqual(during, [...labels].sort(), "Layers updates while the agent writes");
  assert.deepEqual(await layers(), [...labels].sort(), "Layers keeps the new document after generation");
  assert.equal((await json(`/api/carousels/${carousel.id}`)).slides[0].html, html(labels), "stale autosave never overwrites the agent's HTML");
  assert.deepEqual(errors, [], "no browser exceptions");
  console.log("editor: text editing, gestures, layer locks, keyboard and generation pass");
} finally {
  if (browser) await browser.close();
  await json(`/api/carousels/${carousel.id}`, "DELETE");
}
