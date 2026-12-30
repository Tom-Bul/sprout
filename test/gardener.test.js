// The garden's sorting inside the real background script, with a pretend Ollama.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("../extension/src/garden.js");
const F = require("../extension/src/filter.js");

const SRC = path.join(__dirname, "../extension/src");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const area = (s) => ({
  get: async (q) => structuredClone(q === null ? { ...s } : Array.isArray(q) ? Object.fromEntries(q.filter((k) => k in s).map((k) => [k, s[k]])) : Object.fromEntries(Object.entries(q).map(([k, d]) => [k, k in s ? s[k] : d]))),
  set: async (o) => void Object.assign(s, structuredClone(o)),
  remove: async (keys) => [].concat(keys).forEach((k) => delete s[k]),
});

const KINDS = ["Boat", "Bread"];
function library(counts) {
  const local = {};
  counts.forEach((n, k) => {
    for (let i = 0; i < n; i++) {
      const id = `${KINDS[k]}${i}`;
      local[`lib:${id}`] = { id, title: `${KINDS[k]} number ${i}`, channel: "C", durationText: "10:00", firstSeen: 1, lastSeen: Date.now(), lastShown: Date.now(), seenCount: 1, where: { home: 1 } };
      local[`s6:${id}`] = { score: 7, kind: "learn", model: F.DEFAULT_MODEL, refined: F.DEFAULT_REVIEW_MODEL, deep: true, pv: F.PROMPT_VERSION, goals: ["history"], themes: ["x"], t: Date.now() };
    }
  });
  return local;
}
function start(local, { small = true, says = {}, playing = false, embedMs = 0 } = {}) {
  const asked = []; // "embed", "name", "pick", "scout", "sage", in order
  const loaded = new Set();
  const most = { together: 0 };
  let listener;
  const fetch = async (url, init = {}) => {
    url = String(url);
    const json = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o) });
    if (url.includes("/api/tags")) return json({ models: [{ name: F.DEFAULT_MODEL }, { name: F.DEFAULT_REVIEW_MODEL }, ...(small ? [{ name: G.MODEL }] : [])] });
    const body = init.body ? JSON.parse(init.body) : {};
    if (url.includes("/api/generate")) return loaded.delete(body.model), json({});
    if (body.model) {
      loaded.add(body.model);
      most.together = Math.max(most.together, loaded.size);
    }
    if (url.includes("/api/embed")) {
      asked.push("embed");
      await sleep(embedMs);
      if (init.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      if (body.keep_alive === 0) loaded.delete(body.model);
      return json({ embeddings: body.input.map((t) => Array.from({ length: 16 }, (_, d) => (KINDS.findIndex((k) => t.includes(`title: ${k}`)) === d ? 1 : 0) + ((t.length * (d + 3)) % 7) / 40)) });
    }
    if (url.includes("/api/chat")) {
      const text = body.messages[0].content;
      const user = body.messages[body.messages.length - 1].content;
      const say = (kind, content) => (asked.push(kind), json({ message: { content: says[kind] ? says[kind](text, user) : content } }));
      if (/^These videos belong together/.test(text)) return say("name", `${text.match(/- (\w+)/)[1]}s | All about it.`);
      if (/^Subject: .*\nVideos:/.test(text)) return say("pick", text.split("\n").filter((l) => /^\d/.test(l) && l.includes(text.match(/^Subject: (\w+)s\./)[1])).map((l) => parseInt(l, 10)).join(", "));
      if (/^Put a YouTube video into one subject/.test(text)) return say("scout", (text.match(new RegExp(`^([a-z]) = ${user.match(/"(\w+)/)[1]}s:`, "m")) || [0, "x"])[1]);
      if (/^Subject: /.test(text)) return say("sage", "yes");
      asked.push("other");
      const n = (user.match(/^v\d+:/gm) || []).length;
      return json({ message: { content: Array.from({ length: n }, (_, i) => `v${i} learn:mid history`).join("\n") } });
    }
    return json({ videos: [] });
  };
  const context = vm.createContext({
    BYT_REVIEW_TIMING: { idle: 0, rest: 0, quiet: playing ? 60000 : 0 },
    console: { ...console, warn: () => {} }, clearTimeout, AbortController, AbortSignal, btoa, atob, fetch, URL, Blob,
    setTimeout: (f, ms) => (ms > 5000 ? setTimeout(f, ms).unref() : setTimeout(f, ms)),
    browser: {
      storage: { local: area(local), sync: area({}) },
      runtime: { getURL: (p) => p, getManifest: () => ({ version: "test" }), onMessage: { addListener: (f) => (listener = f) } },
      tabs: { sendMessage: async () => {} },
    },
  });
  for (const f of ["account", "filter", "library", "quick", "musickind", "deeper", "other", "describe", "garden", "background", "gardener", "backup"]) {
    vm.runInContext(fs.readFileSync(path.join(SRC, `${f}.js`), "utf8"), context);
  }
  vm.runInContext("pump()", context);
  return { asked, most, local, send: (m) => listener(m, { tab: { id: 1 } }) };
}
async function until(check, tries = 600) {
  for (let i = 0; i < tries && !check(); i++) await sleep(5);
  assert.ok(check(), "timed out waiting");
}
async function settled(app) {
  for (let last = -1, same = 0; same < 20; await sleep(10)) {
    same = app.asked.length === last ? same + 1 : 0;
    last = app.asked.length;
  }
}
const subjects = (local) => Object.keys(local).filter((k) => k.startsWith("gs:")).map((k) => local[k]);
const placed = (local) => Object.keys(local).filter((k) => k.startsWith("gp:") && local[k].s);

test("subjects are found and named, and videos put where all three agree", async () => {
  const local = library([18, 16]);
  const app = start(local);
  await until(() => placed(local).length === 34);
  await settled(app);
  assert.deepStrictEqual(subjects(local).map((s) => s.name).sort(), ["Boats", "Breads"]);
  for (const k of placed(local)) assert.strictEqual(`${k.slice(3).replace(/\d+/, "")}s`, local[`gs:${local[k].s}`].name);
  assert.strictEqual(app.most.together, 1); // never two models in memory
  assert.strictEqual(app.asked.filter((a) => a === "embed").length, 2); // 32 at a time
  const n = app.asked.length;
  await app.send({ type: "lookup", videos: [] });
  await settled(app);
  assert.strictEqual(app.asked.length, n); // nothing is asked twice
  const { garden } = await app.send({ type: "getLog" });
  assert.deepStrictEqual([garden.good, garden.read, garden.placed, garden.waiting, garden.subjects], [34, 34, 34, 0, 2]);
});

test("without the small model nothing is asked or saved", async () => {
  const local = library([18, 16]);
  const app = start(local, { small: false });
  await settled(app);
  assert.deepStrictEqual(app.asked, []);
  assert.ok(!Object.keys(local).some((k) => /^g[vsp]:|^garden$/.test(k)));
});

test("while a video plays the sorting waits", async () => {
  const app = start(library([18, 16]), { playing: true });
  await settled(app);
  assert.deepStrictEqual(app.asked, []);
});

test("a video Sage isn't sure about waits without a subject", async () => {
  const local = library([18, 4]);
  const app = start(local, { says: { sage: (text, user) => (/number 3"/.test(user) ? "no" : "yes") } });
  await until(() => placed(local).length === 17);
  await settled(app);
  assert.strictEqual(local["gp:Boat3"].s, null);
  assert.strictEqual(subjects(local).length, 1); // four are not enough for one
});

test("a group Sage can't name isn't asked about again until it has grown", async () => {
  const local = library([18, 4]);
  const app = start(local, { says: { pick: () => "none" } });
  await until(() => (local.garden || {}).refused);
  await settled(app);
  assert.strictEqual(app.asked.filter((a) => a === "name").length, 2);
  assert.strictEqual(subjects(local).length, 0);
});

test("videos on the screen come first, and the reading starts over", async () => {
  const local = library([18, 16]);
  const app = start(local, { embedMs: 150 });
  await until(() => app.asked.includes("embed"));
  const at = Date.now();
  const { verdicts } = await app.send({ type: "classify", videos: [{ id: "new", title: "Something new", channel: "D" }] });
  assert.ok(verdicts.new && Date.now() - at < 1000);
  await until(() => placed(local).length === 34);
});

test("your word counts: a wrong place is undone and not taken again", async () => {
  const local = library([18, 4]);
  const app = start(local);
  await until(() => placed(local).length === 18);
  await settled(app);
  const { check, subjects: shown } = await app.send({ type: "gardenList" });
  assert.deepStrictEqual([check.length, shown[0].videos, check[0].subject], [10, 18, "Boats"]);
  await app.send({ type: "gardenCheck", id: "Boat1", right: false });
  await app.send({ type: "gardenCheck", id: "Boat2", right: true });
  const n = app.asked.length;
  await app.send({ type: "classify", videos: [{ id: "Bread2", title: "Bread number 2", channel: "C" }] });
  await settled(app);
  assert.strictEqual(app.asked.length, n);
  assert.strictEqual(local["gp:Boat1"].s, null);
  const { garden } = await app.send({ type: "getLog" });
  assert.deepStrictEqual([garden.placed, garden.right, garden.checked], [17, 1, 2]);
  assert.ok(!/Boat/.test(JSON.stringify(garden))); // the log file may be passed on
});
