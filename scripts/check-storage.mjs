// Run on a disposable installation. Creates a test upload and temporarily
// changes the brand to exercise concurrent partial saves.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";

const origin = process.argv[2];
assert.match(origin ?? "", /^http:\/\/127\.0\.0\.1:\d+$/, "Pass the isolated test server URL");
const cleanup = [];
async function call(path, method = "GET", data, expected = 200) {
  const form = data instanceof FormData;
  const res = await fetch(origin + "/api/" + path, {
    method,
    headers: form ? {} : { "Content-Type": "application/json" },
    body: form ? data : JSON.stringify(data),
  });
  if (res.status !== expected) {
    assert.fail(`${method} ${path} returned ${res.status}, expected ${expected}. ${await res.text()}`);
  }
  return res.json();
}

async function create(path, body) {
  const obj = await call(path, "POST", body, 201);
  cleanup.push(path + "/" + obj.id);
  return obj;
}

// Exercise the real file lock. Overlapping reads can make rename fail with
// EPERM on Windows even if there is only one writer.
async function checkReadWriteLock() {
  const original = process.cwd();
  const dir = await mkdtemp(path.join(tmpdir(), "slides-lock-"));
  try {
    process.chdir(dir);
    const { readData, mutateData } = await import("../src/lib/data.ts");
    const save = () => mutateData("probe.json", { count: 0, text: "a".repeat(100_000) },
      state => ++state.count);
    await save();
    const tasks = Array.from({ length: 4 }, async (_, i) => {
      for (let n = 0; n < 60; n++) {
        if (i === 0) await save();
        else await readData("probe.json");
      }
    });
    const results = await Promise.allSettled(tasks);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    assert.equal((await readData("probe.json")).count, 61);
  } finally {
    process.chdir(original);
    assert.equal(path.dirname(dir), path.resolve(tmpdir()));
    await rm(dir, { recursive: true });
  }
}

async function checkCarousel() {
  const { id } = await create("carousels", { name: "Storage test" });
  const url = "carousels/" + id;
  const slides = url + "/slides";
  const a = await call(slides + "?audit=0", "POST", { html: "A", notes: "one" }, 201);
  const b = await call(slides + "?audit=0", "POST", { html: "B" }, 201);
  for (const slideIds of [[], [a.id], [a.id, a.id], [a.id, "missing"], Array(21).fill(a.id)]) {
    await call(slides, "PUT", { slideIds }, 400);
  }
  assert.deepEqual((await call(url)).slides.map(s => s.id), [a.id, b.id]);
  await call(slides, "PUT", { slideIds: [b.id, a.id] });
  const changes = [b, a].map(s => ({ id: s.id, expectedHtml: s.html, html: s.html + "!" }));
  const reflow = { from: "4:5", aspectRatio: "1:1", slides: changes };
  const before = await call(url);
  for (const patch of [
    { from: "9:16" }, { slides: changes.slice(1) }, { slides: changes.toReversed() },
    { slides: [changes[0], { ...changes[1], expectedHtml: "stale" }] },
  ]) {
    await call(url + "/reflow", "PUT", { ...reflow, ...patch }, 409);
    assert.deepEqual(await call(url), before, "conflict must not partially reflow");
  }
  await call(url + "/reflow", "PUT", { ...reflow, slides: [null] }, 400);
  const updated = await call(url + "/reflow", "PUT", reflow);
  assert.equal(updated.aspectRatio, "1:1");
  assert.deepEqual(updated.slides.map(s => [s.html, s.previousVersions]), [["B!", ["B"]], ["A!", ["A"]]]);
  const unchanged = updated.slides.map(s => ({ id: s.id, expectedHtml: s.html, html: s.html }));
  const same = await call(url + "/reflow", "PUT", { ...reflow, from: "1:1", slides: unchanged });
  assert.deepEqual(same.slides, updated.slides);
  const editUrl = slides + "/" + a.id;
  await call(editUrl, "PUT", { expectedHtml: "A", html: "lost update" }, 409);
  const edit = await call(editUrl, "PUT", { expectedHtml: "A!", html: "new" });
  assert.equal("expectedHtml" in edit, false);
  assert.deepEqual(edit.previousVersions, ["A", "A!"]);
  assert.deepEqual((await call(url)).slides[1], edit);
  await call(slides + "?audit=0", "POST", { html: "C", notes: {} }, 400);
  const caption = url + "/caption";
  await call(caption, "PUT", { caption: "Hello", hashtags: ["one"] });
  await call(caption, "PUT", { caption: "World" });
  assert.deepEqual(await call(caption), { caption: "World", hashtags: ["one"] });
  await call(caption, "PUT", { hashtags: ["two"] });
  for (const patch of [{ caption: 12 }, { hashtags: "tag" }, { hashtags: [null] }]) {
    await call(caption, "PUT", patch, 400);
  }
  assert.deepEqual(await call(caption), { caption: "World", hashtags: ["two"] });
  await call(url, "PUT", { name: "    " }, 400);
  const message = { id: "1", content: "valid", role: "assistant" };
  await call(url, "PUT", { chatMessages: [message] });
  for (const invalid of [{ content: {} }, { role: "unknown" }, { attachments: [null] }]) {
    await call(url, "PUT", { chatMessages: [{ ...message, ...invalid }] }, 400);
  }
  assert.deepEqual((await call(url)).chatMessages, [message]);
  for (const key of ["refId", "imageId"]) {
    const ref = await call(url + "/references", "POST", { url: "/uploads/demo.png" }, 201);
    await call(url + "/references?" + key + "=" + ref.id, "DELETE");
    assert.deepEqual((await call(url)).referenceImages, []);
  }
  return id;
}

async function checkConcurrentWrites(carouselId) {
  for (const path of ["templates", "style-presets"]) {
    const objects = await Promise.all(Array.from({ length: 5 }, (_, i) =>
      create(path, { carouselId, name: "Storage test " + i, designRules: "bold" })
    ));
    for (const obj of objects) assert.deepEqual(await call(path + "/" + obj.id), obj);
    if (path === "templates") {
      const copy = await call("templates/" + objects[0].id + "/use", "POST", {}, 201);
      cleanup.push("carousels/" + copy.id);
      assert.deepEqual(copy, await call("carousels/" + copy.id));
      assert.deepEqual(copy.slides.map(s => s.html), ["B!", "new"]);
      assert.notEqual(copy.slides[0].id, objects[0].slides[0].id);
    }
  }
  const brand = await call("brand");
  try {
    await Promise.all([
      call("brand", "PUT", { name: "Test brand" }),
      call("brand", "PUT", { styleKeywords: ["minimal"] }),
      call("brand", "PUT", { colors: { primary: "#112233" } }),
      call("brand", "PUT", { colors: { secondary: "#445566" } }),
    ]);
    const saved = await call("brand");
    assert.equal(saved.name, "Test brand");
    assert.deepEqual(saved.styleKeywords, ["minimal"]);
    assert.equal(saved.colors.primary, "#112233");
    assert.equal(saved.colors.secondary, "#445566");
  } finally {
    await call("brand", "PUT", brand);
  }
}

async function checkConcurrentEdits(carouselId) {
  const path = "carousels/" + carouselId;
  const before = await call(path);
  const [first, second] = before.slides;
  const change = {
    from: before.aspectRatio,
    aspectRatio: "9:16",
    slides: before.slides.map(s => ({ id: s.id, expectedHtml: s.html, html: "bulk " + s.html })),
  };
  const put = (route, body) => fetch(origin + "/api/" + path + route, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const [single, bulk] = await Promise.all([
    put("/slides/" + first.id, { expectedHtml: first.html, html: "single" }),
    put("/reflow", change),
  ]);
  assert.deepEqual([single.status, bulk.status].sort(), [200, 409]);
  const after = await call(path);
  if (single.ok) {
    assert.equal(after.aspectRatio, before.aspectRatio);
    assert.equal(after.slides[0].html, "single");
    assert.deepEqual(after.slides[1], second);
  } else {
    assert.equal(after.aspectRatio, change.aspectRatio);
    assert.deepEqual(after.slides.map(s => s.html), change.slides.map(s => s.html));
  }
  const restored = await call(path + "/slides/" + first.id + "/undo", "POST");
  assert.deepEqual(restored, first);
}

async function checkImage() {
  const jpg = await sharp({ create: { width: 300, height: 900, channels: 3, background: "red" } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const form = new FormData();
  form.append("file", new Blob([jpg], { type: "image/jpeg" }), "Montaña.jpg");
  const upload = await call("upload", "POST", form);
  const image = await fetch(origin + upload.url);
  const { width, height } = await sharp(Buffer.from(await image.arrayBuffer())).metadata();
  assert.deepEqual([width, height], [900, 300]);
  const gallery = await call("images");
  assert.equal(gallery.images.find(item => item.url === upload.url)?.name, "Montaña.jpg");
}

try {
  await checkReadWriteLock();
  const id = await checkCarousel();
  await checkConcurrentWrites(id);
  await checkConcurrentEdits(id);
  await checkImage();
  console.log("storage: slide conflicts, atomic reflow, validation, concurrent writes and uploads pass");
} finally {
  for (const path of cleanup.reverse()) await call(path, "DELETE");
}
