// Run against a local dev or production server. All API traffic, including
// model discovery and chat, is intercepted before it leaves the browser.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import puppeteer from "puppeteer";

const origin = process.env.SLIDES_QA_ORIGIN ?? "http://127.0.0.1:3000";
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const id = "chat-fixture";
const path = `/api/carousels/${id}`;
const html = '<div style="position:relative;width:1080px;height:1350px"><div id="heading" style="position:absolute;left:100px;top:160px;width:800px;height:120px;font:64px Arial">Heading</div></div>';
const deck = {
  id, name: "Test", aspectRatio: "4:5", tags: [],
  slides: ["first", "second"].map((id, order) => ({ id, order, html, notes: "", previousVersions: [] })),
  referenceImages: [],
  chatMessages: [{ id: "original", role: "user", content: "Preserve this" }],
};
const engines = [
  { id: "claude", label: "Claude", available: false },
  { id: "codex", label: "Codex", available: true },
];
const requests = [];
const writes = [];
const errors = [];
let failSave = false;
let failClear = false;
let lastTemplate;
let reply = { type: "result", text: "OK" };
let release;
let hold = false;
let failExtraReads = false;

async function intercept(req) {
  const { pathname } = new URL(req.url());
  if (!pathname.startsWith("/api/")) return req.continue();
  const json = (payload, status = 200) => req.respond({
    status, contentType: "application/json", body: JSON.stringify(payload),
  });
  const method = req.method();
  if (pathname === "/api/chat/check") {
    failExtraReads = true;
    return json({ engines });
  }
  if (pathname === "/api/chat") {
    requests.push(JSON.parse(req.postData()));
    if (hold) await new Promise((resolve) => { release = resolve; });
    return req.respond({
      status: 200, contentType: "text/event-stream",
      body: [
        { sessionId: "aaaaaaaa-1234-1234-1234-123456789abc" },
        { type: "usage", tokens: 101 },
        reply,
      ].map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""),
    });
  }
  if (pathname === path) {
    if (method === "PUT") {
      const body = JSON.parse(req.postData());
      writes.push(body);
      if (failClear && body.chatMessages?.length === 0) return json({}, 500);
      Object.assign(deck, body);
    } else if (failExtraReads) {
      // A failed redundant history read must never erase the conversation.
      return json({}, 500);
    }
    return json(deck);
  }
  if (pathname.startsWith(path + "/slides/") && method === "PUT") {
    if (failSave) return json({}, 500);
    const slide = deck.slides.find((s) => pathname.endsWith("/" + s.id));
    slide.html = JSON.parse(req.postData()).html;
    return json(slide);
  }
  if (pathname === path + "/references") {
    deck.referenceImages = method === "POST" ? [{ id: "ref", ...JSON.parse(req.postData()) }] : [];
    return json(deck);
  }
  if (pathname === "/api/templates") {
    if (method === "POST") {
      lastTemplate = { ...deck, id: "template" };
      return json(lastTemplate);
    }
    return json({ templates: lastTemplate ? [lastTemplate] : [] });
  }
  if (pathname === "/api/upload") return json({ url: "/uploads/test.png" });
  return json({});
}

const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 960 });
  await page.setRequestInterception(true);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (req) => intercept(req).catch((e) => errors.push(e.message)));
  const input = 'textarea[aria-label="Message for the AI"]';
  const field = '[aria-label="AI engine"]';
  const click = async (name) => {
    const button = await page.waitForFunction((name) =>
      [...document.querySelectorAll("button")].find((b) => b.offsetWidth && !b.disabled &&
        (b.ariaLabel === name || b.innerText.trim() === name)), {}, name);
    await button.click();
    await button.dispose();
  };
  const waitText = (s) => page.waitForFunction((s) => document.body.innerText.includes(s), {}, s);
  const idle = () => page.waitForSelector(input + ":enabled", { visible: true });
  const upload = (selector, name) => page.$eval(selector, (input, name) => {
    const data = new DataTransfer();
    data.items.add(new File(["image bytes"], name, { type: "" }));
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, name);
  const send = async (message) => {
    await idle();
    await page.type(input, message);
    await click("Send the message");
  };
  const clear = async () => {
    await click("Clear the conversation");
    await click("Clear");
  };

  await page.goto(origin + "/carousel/" + id, { waitUntil: "domcontentloaded" });
  await idle();
  page.setDefaultTimeout(10000);
  await waitText("Preserve this");
  await sleep(750);
  assert.equal(writes.length, 0, "opening a carousel writes no history");
  assert.equal(deck.chatMessages[0].content, "Preserve this");
  failExtraReads = false;
  assert.equal(await page.$eval(field, (e) => e.value), "codex");
  await send("Hello");
  await waitText("OK");
  await idle();
  assert.equal(requests.at(-1).engine, "codex");
  assert.equal(deck.chatMessages.at(-1).content, "OK");
  console.log("PASS initial history, read-only open and engine fallback");

  failClear = true;
  await clear();
  await waitText("Couldn't clear the conversation.");
  await waitText("Preserve this");
  await page.evaluate((id) => {
    localStorage.setItem(`chat-session-${id}-claude`, "another-session");
    localStorage.setItem(`chat-usage-${id}-claude`, '{"tokens":99}');
  }, id);
  failClear = false;
  await clear();
  await page.reload({ waitUntil: "domcontentloaded" });
  await idle();
  failExtraReads = false;
  await waitText("No messages yet");
  assert.deepEqual(deck.chatMessages, []);
  const stale = await page.evaluate(() => Object.keys(localStorage).filter((key) =>
    key.startsWith("chat-session-") || key.startsWith("chat-usage-")));
  assert.deepEqual(stale, []);
  console.log("PASS failed clear, immediate reload, both engines reset");

  reply = { error: "Mock stream failure" };
  await send("Fail");
  await waitText(reply.error);
  await idle();
  assert.equal(requests.at(-1).sessionId, null);
  assert.deepEqual(deck.chatMessages.map((m) => m.role), ["user"]);
  console.log("PASS empty assistant removed on SSE error");

  await click("Next slide");
  await sleep(250);
  const frame = 'iframe[sandbox="allow-same-origin"]';
  const { x, y } = await page.$eval(frame, (f) => {
    const target = f.contentDocument.querySelector("#heading").getBoundingClientRect();
    const rect = f.getBoundingClientRect();
    const scale = rect.width / 1080;
    return { x: rect.left + (target.left + 50) * scale, y: rect.top + (target.top + 30) * scale };
  });
  await page.mouse.click(x, y);
  failSave = true;
  await click("Bold");
  const count = requests.length;
  await upload('input[type=file][multiple]:not([hidden])', "draft.png");
  await send("Keep this draft");
  await waitText("Your message wasn't sent.");
  assert.equal(requests.length, count);
  assert.equal(await page.$eval(input, (e) => e.value), "Keep this draft");
  assert.ok(await page.$('[aria-label="Remove draft.png"]'));
  failSave = false;
  reply = { type: "result", text: "Saved" };
  await click("Send the message");
  await waitText("Saved");
  await idle();
  assert.match(requests.at(-1).message, /slide second/);
  assert.equal(requests.at(-1).attachments[0].name, "draft.png");
  assert.match(requests.at(-1).message, /font(?:-weight)?:\s*(700|bold)/);
  assert.doesNotMatch(requests.at(-1).message, /data-oc-selected/);
  console.log("PASS save rejection, draft retention, current slide and selection");

  hold = true;
  await send("Run");
  await page.waitForSelector('[aria-label="Stop generating"]');
  deck.slides[1].html = html.replace("Heading", "Changed");
  await waitText("The AI is writing this slide");
  await upload('input[type=file][accept*="image/png"]:not([multiple])', "ref.png");
  await page.waitForSelector('[aria-label="Remove ref.png"]');
  assert.ok(await page.evaluate(() => document.body.innerText.includes("The AI is writing this slide")));
  await click("Remove ref.png");
  await page.waitForSelector('[aria-label="Remove ref.png"]', { hidden: true });
  assert.ok(await page.evaluate(() => document.body.innerText.includes("The AI is writing this slide")));
  release();
  await idle();
  console.log("PASS adding and removing a reference keeps generation locked");

  await click("Design");
  await click("Save as template");
  await page.waitForSelector('button[title="Test — slide 1"]');
  await click("Images");
  await page.waitForSelector('input[type=file][multiple][hidden]');
  await upload('input[type=file][multiple][hidden]', "example.png");
  await page.waitForSelector('[aria-label="Insert example.png"]');
  assert.deepEqual(errors, []);
  console.log("PASS template refresh, image with missing MIME type");
} finally {
  release?.();
  await browser.close();
}
