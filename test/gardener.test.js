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
      if (/^Someone wants to grow in this subject/.test(text)) return say("chapters", ["One", "Two", "Three", "Four", "Five"].map((w) => `Question ${w}? | kind ${w}`).join("\n"));
      if (/has these chapters:/.test(text)) return say(body.model === F.DEFAULT_MODEL ? "scout-chapter" : "sage-chapter", "abcde"[user.match(/number (\d+)/)[1] % 5]);
      if (/^Someone is exploring/.test(text)) return say("bud", "Oars | Oars of all kinds.");
      if (/^A computer grouped these/.test(text)) return say("name", `${text.match(/- (\w+)/)[1]}s | All about it.`);
      if (/^Subject: .*\nVideos:/.test(text)) return say("pick", text.split("\n").filter((l) => /^\d/.test(l) && l.includes(text.match(/^Subject: (\w+)s\./)[1])).map((l) => parseInt(l, 10)).join(", "));
      if (/^Put a YouTube video into one subject/.test(text)) return say("scout", (text.match(new RegExp(`^([a-z]) = ${user.match(/"(\w+)/)[1]}s:`, "m")) || [0, "x"])[1]);
      if (/^Subject: /.test(text)) return say("sage", "yes");
      if (/^Someone is learning about/.test(text)) return say("path", `QUESTION: ${/just finished/.test(text) ? "What comes after?" : "How is it made?"}\nSTORY: You know the start.\nPART 1: Start | 1, 2\nPART 2: Middle | 3, 4\nPART 3: End | 5, 6`);
      if (/^Someone wants to find out/.test(text)) return say("helps", "yes");
      if (/^What kind of YouTube video/.test(text)) return say("kind", "a");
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
  for (const f of ["account", "filter", "library", "quick", "musickind", "deeper", "other", "describe", "garden", "chapters", "background", "gardener", "plants", "backup"]) {
    vm.runInContext(fs.readFileSync(path.join(SRC, `${f}.js`), "utf8"), context);
  }
  vm.runInContext("pump()", context);
  const run = (js) => vm.runInContext(js, context);
  const set = async (o) => (Object.assign(local, structuredClone(o)), run("libCache.live = false")); // read afresh
  return { asked, most, local, run, set, send: (m) => listener(m, { tab: { id: 1 } }) };
}
const inChapters = (local) => Object.keys(local).filter((k) => k.startsWith("gp:") && local[k].ch);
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
  const app = start(local, { says: { sage: () => "no" } });
  await until(() => ((local.garden || {}).refused || []).length);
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
  await app.send({ type: "gardenCheck", id: "Boat1", answer: "wrong" });
  await app.send({ type: "gardenCheck", id: "Boat2", answer: "right" });
  // Not sure: it stays where it is, counts for nothing and isn't asked again.
  await app.send({ type: "gardenCheck", id: "Boat3", answer: "unsure" });
  assert.ok(local["gp:Boat3"].s);
  assert.ok(!(await app.send({ type: "gardenList" })).check.some((v) => v.id === "Boat3"));
  const n = app.asked.length;
  await app.send({ type: "classify", videos: [{ id: "Bread2", title: "Bread number 2", channel: "C" }] });
  await settled(app);
  assert.strictEqual(app.asked.length, n);
  assert.strictEqual(local["gp:Boat1"].s, null);
  const { garden } = await app.send({ type: "getLog" });
  assert.deepStrictEqual([garden.placed, garden.right, garden.checked, garden.unsure], [17, 1, 2, 1]);
  assert.ok(!/Boat/.test(JSON.stringify(garden))); // the log file may be passed on
});

test("videos go into a chapter when Scout and Sage agree, the rest wait on the plant", async () => {
  const local = library([18, 4]);
  const app = start(local, { says: { "sage-chapter": (text, user) => (/number 7"/.test(user) ? "a" : "abcde"[user.match(/number (\d+)/)[1] % 5]) } });
  await until(() => inChapters(local).length === 17);
  await settled(app);
  assert.strictEqual(subjects(local)[0].chapters.length, 5);
  assert.deepStrictEqual([local["gp:Boat7"].ch, local["gp:Boat8"].ch], [null, "c4"]);
  assert.strictEqual(app.asked.filter((a) => a === "chapters").length, 1);
  assert.strictEqual(app.most.together, 1);
  await app.send({ type: "gardenCheck", id: "Boat8", answer: "wrong" });
  assert.strictEqual(local["gp:Boat8"].ch, undefined);
});

test("a video is read again once a full check has named its themes", async () => {
  const local = library([20, 0]);
  for (const k of Object.keys(local)) if (k.startsWith("s6:")) local[k].themes = [];
  const app = start(local);
  await until(() => inChapters(local).length === 20);
  await settled(app);
  assert.strictEqual(app.asked.filter((a) => a === "embed").length, 1);
  assert.ok(!local["gv:Boat1"].themes);
});

test("the garden's videos are what Sage checks first, except for a plant with plenty", async () => {
  const local = library([18, 16]);
  const app = start(local);
  await until(() => inChapters(local).length === 34);
  await settled(app);
  const wants = () => app.run("BYT_GARDEN_WANTS()");
  assert.strictEqual((await wants()).size, 0); // all are checked
  // Three without a check. The boats have three to choose from, the breads don't.
  for (const id of ["Boat1", "Bread1", "Bread2"]) app.run("memory").set(id, { ...local[`s6:${id}`], refined: undefined, score: id === "Bread2" ? 6 : 7 });
  for (const id of ["Boat1", "Bread1", "Bread2"]) await app.set({ [`s6:${id}`]: { ...local[`s6:${id}`], refined: undefined, score: id === "Bread2" ? 6 : 7 } });
  const bread = subjects(local).find((s) => s.name === "Breads");
  for (const k of placed(local)) if (local[k].s === bread.id && local[k].ch === "c1") await app.set({ [k]: { ...local[k], ch: "c2" } });
  assert.deepStrictEqual([...(await wants()).keys()].sort(), ["Bread1", "Bread2"]);
  assert.strictEqual((await app.run("nextReview()")).video.id, "Bread1");
  // While they wait, other videos get 30 of the day's 150 pages.
  app.run("pageBudget = { day: new Date().toISOString().slice(0, 10), n: 30, others: 30 }");
  assert.deepStrictEqual([await app.run('pagesLeft("Boat1")'), await app.run('pagesLeft("Bread1")')], [0, 120]);
  app.run("pageBudget.others = 29");
  assert.strictEqual(await app.run('pagesLeft("Boat1")'), 120);
});

test("a video that starts playing ends the piece of work", async () => {
  const local = library([80, 60]);
  const app = start(local, { embedMs: 60 });
  await until(() => app.asked.length === 2);
  app.send({ type: "watch", report: { id: "Boat1", played: 10 } });
  await until(() => Object.keys(local).filter((k) => k.startsWith("gv:")).length === 140);
  // Five batches of 32, and the third one again: it was cut off (the pause is 0 here).
  assert.strictEqual(app.asked.filter((a) => a === "embed").length, 6);
});

test("damaged records don't stop the sorting or the log page", async () => {
  const local = library([18, 16]);
  const app = start(local);
  await until(() => inChapters(local).length === 34);
  await settled(app);
  const key = Object.keys(local).find((k) => k.startsWith("gs:"));
  for (const broken of [{ core: 5 }, { chapters: "x" }, { buds: {} }, { budsRefused: 3 }, { chapters: [null, 4] }, { buds: [null, { id: "b", name: "n" }] }]) {
    await app.set({ [key]: { ...local[key], ...broken } });
    assert.strictEqual((await app.run("BYT_GARDEN_LOG.totals()")).subjects, 2);
    assert.strictEqual((await app.run("BYT_GARDEN_LOG.list()")).subjects.length, 2);
    await app.run("BYT_GARDEN_WANTS()");
  }
  await app.set({ "gp:Boat1": "word", "gv:Boat2": 7, garden: { refused: 5 } });
  assert.strictEqual((await app.run("BYT_GARDEN_LOG.totals()")).placed, 33);
});

test("a video no check will take doesn't hold the pages back", async () => {
  const local = library([18, 16]);
  const app = start(local);
  await until(() => inChapters(local).length === 34);
  await settled(app);
  for (const k of placed(local)) await app.set({ [k]: { ...local[k], ch: "c2" } }); // so no plant has plenty
  const open = { ...local["s6:Boat1"], refined: undefined, deep: undefined };
  const put = async (v) => (app.run("memory").set("Boat1", v), await app.set({ "s6:Boat1": v }), [...(await app.run("BYT_GARDEN_WANTS()")).keys()]);
  assert.deepStrictEqual(await put(open), ["Boat1"]);
  assert.deepStrictEqual(await put({ ...open, rule: "x" }), []);
  assert.deepStrictEqual(await put(open), ["Boat1"]);
  app.run('reviewSkip.add("Boat1")'); // it failed
  assert.deepStrictEqual([...(await app.run("BYT_GARDEN_WANTS()")).keys()], []);
});

test("a restored subject that's here already hands its videos and your answers over", async () => {
  const local = library([18, 16]);
  const app = start(local);
  await until(() => inChapters(local).length === 34);
  await settled(app);
  const boats = subjects(local).find((s) => s.name === "Boats");
  await app.send({ type: "gardenCheck", id: "Boat4", answer: "right" });
  await app.send({ type: "gardenCheck", id: "Boat5", answer: "unsure" });
  await app.send({ type: "gardenCheck", id: "Boat6", answer: "wrong" });
  // The older one comes from the backup, and all videos are in the newer one.
  await app.set({ "gs:twin": { ...boats, id: "twin", name: "boats", chapters: undefined, t: boats.t - 1 } });
  const n = app.asked.length;
  assert.deepStrictEqual(((g) => [g.subjects, g.placed, g.right, g.unsure, g.checked])(await app.run("BYT_GARDEN_LOG.totals()")), [2, 33, 1, 1, 2]);
  app.run("pump()");
  await until(() => inChapters(local).length === 33);
  await settled(app);
  assert.deepStrictEqual(app.asked.slice(n).filter((a) => ["scout", "sage", "embed", "name"].includes(a)), []); // only the chapters
  assert.deepStrictEqual([local["gp:Boat4"].s, local["gp:Boat4"].right, local["gp:Boat5"].unsure, local["gp:Boat6"].wrong], ["twin", true, true, "twin"]);
  assert.ok(!placed(local).some((k) => local[k].s === boats.id));
});

test("a subject with an old name gets a new one, and your answers aren't lost", async () => {
  const local = library([18, 16]);
  const app = start(local);
  await until(() => inChapters(local).length === 34);
  await settled(app);
  const boats = subjects(local).find((s) => s.name === "Boats");
  const bread = subjects(local).find((s) => s.name === "Breads");
  await app.send({ type: "gardenCheck", id: "Boat4", answer: "right" });
  await app.send({ type: "gardenCheck", id: "Boat5", answer: "unsure" });
  await app.send({ type: "gardenCheck", id: "Boat6", answer: "wrong" });
  await app.send({ type: "gardenCheck", id: "Bread6", answer: "wrong" });
  // As 0.42 left them: no v. The boats' name was a vague one, the breads' is the same as now.
  await app.set({ [`gs:${boats.id}`]: { ...boats, name: "Old floating things", v: undefined }, [`gs:${bread.id}`]: { ...bread, v: undefined } });
  app.run("pump()");
  await until(() => inChapters(local).length === 33 && subjects(local).every((s) => s.v === G.NAMING));
  await settled(app);
  assert.deepStrictEqual(subjects(local).map((s) => [s.id, s.name]), [[boats.id, "Boats"], [bread.id, "Breads"]]);
  assert.deepStrictEqual([local["gp:Boat4"].right, local["gp:Boat4"].was, local["gp:Boat5"].unsure, local["gp:Boat6"].s], [true, undefined, undefined, boats.id]);
  assert.strictEqual(local["gp:Bread6"].wrong, bread.id); // the same name, so still wrong
  const { garden } = await app.send({ type: "getLog" });
  assert.deepStrictEqual([garden.before, garden.right, garden.checked], [{ right: 1, checked: 2 }, 1, 2]);
});

test("two subjects that turn out to be the same become one", async () => {
  const local = library([18, 16]);
  const app = start(local, { says: { name: () => "History", scout: (text, user) => (/^a = History/m.test(text) ? "a" : "x") } });
  await until(() => inChapters(local).length === 34);
  await settled(app);
  assert.deepStrictEqual(subjects(local).map((s) => [s.name, s.core.length]), [["History", 34]]);
});

test("what isn't about the subject of its group drops out, and is a group of its own", async () => {
  const local = library([48, 0]);
  // They look alike to the small model, but every third one is a boat race.
  const race = (text) => Number(text.match(/number (\d+)/)[1]) % 3 === 0;
  const app = start(local, { says: {
    name: (text) => (text.split("\n").some((l) => /^- Boat/.test(l) && !race(l)) ? "Boats | Building them." : "Races | Boat races."),
    scout: (text, user) => { const m = text.match(race(user) ? /^([a-z]) = Races/m : /^([a-z]) = Boats/m); return m ? m[1] : "x"; },
    sage: (text, user) => (/^Subject: Races/.test(text) === race(user) ? "yes" : "no"),
  } });
  await until(() => placed(local).length === 48);
  await settled(app);
  const races = subjects(local).find((s) => s.name === "Races");
  assert.strictEqual(subjects(local).length, 2);
  assert.ok(placed(local).every((k) => (local[k].s === races.id) === race(local[`lib:${k.slice(3)}`].title)));
});

test("a video between two subjects isn't asked about for ever", async () => {
  const local = library([18, 16]);
  // Boat 3: the boats were named after it, Scout agrees, Sage says no. The
  // videos most like it are about bread, and there Scout says boats.
  const app = start(local, { says: { sage: (text, user) => (/Boat number 3"/.test(user) ? "no" : "yes") } });
  await until(() => placed(local).length === 33);
  await settled(app);
  const n = app.asked.length;
  delete local["gp:Boat3"];
  await app.set({ "gv:Boat3": { ...local["gv:Boat3"], near: ["Bread1", "Bread2", "Bread4", "Bread5", "Bread6"].map((id) => [id, 0.9]) } });
  app.run("pump()");
  await settled(app);
  assert.deepStrictEqual(local["gp:Boat3"].not.length, 2);
  assert.ok(app.asked.length - n < 6, String(app.asked.length - n));
});

test("a backup from before the new name doesn't put videos under it", async () => {
  const local = library([18, 16]);
  const app = start(local);
  await until(() => inChapters(local).length === 34);
  await settled(app);
  const boats = subjects(local).find((s) => s.name === "Boats");
  const before = structuredClone(local["gp:Boat3"]);
  await app.set({ [`gs:${boats.id}`]: { ...boats, name: "Old floating things", v: undefined } });
  app.run("pump()");
  await until(() => inChapters(local).length === 34 && subjects(local).every((s) => s.v === G.NAMING));
  await settled(app);
  // Boat 3 has no place now, and bread 3 stands under the boats in the backup.
  await app.set({ "gp:Boat3": before, "gp:Bread3": { ...before }, "gs:gone": { id: "gone", name: "What's left", about: "x", core: ["Boat1"], t: 1 } });
  assert.strictEqual((await app.run("BYT_GARDEN_LOG.totals()")).placed, 32);
  const names = app.asked.filter((a) => a === "name").length;
  app.run("pump()");
  await until(() => inChapters(local).length === 34);
  await settled(app);
  const bread = subjects(local).find((s) => s.name === "Breads");
  assert.deepStrictEqual([local["gp:Boat3"].s, local["gp:Bread3"].s, subjects(local).length], [boats.id, bread.id, 2]);
  assert.strictEqual(app.asked.filter((a) => a === "name").length, names); // one video is no subject
});

test("a subject that's half one thing and half another splits, and doesn't disappear", async () => {
  const local = library([60, 0]);
  // They look alike to the small model: 18 about history, 18 about theology, 24 about neither.
  const kind = (text) => ((n) => (n < 18 ? "History" : n < 36 ? "Theology" : "x"))(Number(text.match(/number (\d+)/)[1]));
  const app = start(local, { says: {
    // Sage names what most of the first ones are about, and the other one when that's refused.
    name: (text) => { const n = (k) => text.split("\nWhich ONE")[0].split("\n").filter((l) => /^- /.test(l) && kind(l) === k && new RegExp(`^${k} \\|`, "m").test(text)).length; return `${n("History") >= n("Theology") ? "History" : "Theology"} | x.`; },
    scout: (text, user) => (text.match(new RegExp(`^([a-z]) = ${kind(user)}:`, "m")) || [0, "x"])[1],
    sage: (text, user) => (text.startsWith(`Subject: ${kind(user)}.`) ? "yes" : "no"),
  } });
  const ids = Object.keys(local).filter((k) => k.startsWith("lib:")).map((k) => k.slice(4));
  await app.set({ "gs:old": { id: "old", name: "Ancient cultures and texts", about: "x", core: ids, t: 1 }, ...Object.fromEntries(ids.map((id) => [`gp:${id}`, { with: "old", near: "old", scout: "old", sage: "old", s: "old", t: 1 }])) });
  app.run("pump()");
  await until(() => placed(local).length === 36 && subjects(local).every((s) => s.v === G.NAMING));
  await settled(app);
  assert.deepStrictEqual(subjects(local).map((s) => s.name).sort(), ["History", "Theology"]);
  for (const k of placed(local)) assert.strictEqual(local[`gs:${local[k].s}`].name, kind(local[`lib:${k.slice(3)}`].title));
});

test("only videos of at least 10 minutes are in the garden, and your answers about short ones still count", async () => {
  const local = library([20, 4]);
  local["lib:Boat19"].durationText = "9:59";
  local["lib:Boat18"].durationText = undefined; // not known yet
  const app = start(local);
  await until(() => inChapters(local).length === 18);
  await settled(app);
  assert.ok(!["gv:Boat18", "gv:Boat19", "gp:Boat18", "gp:Boat19"].some((k) => k in local));
  // Two that were put there before this rule.
  await app.send({ type: "gardenCheck", id: "Boat4", answer: "right" });
  await app.send({ type: "gardenCheck", id: "Boat5", answer: "wrong" });
  for (const id of ["Boat4", "Boat5"]) await app.set({ [`lib:${id}`]: { ...local[`lib:${id}`], durationText: "1:30" } });
  // The rest isn't sorted again, and what you judged doesn't come back.
  await app.send({ type: "gardenCheck", id: "Boat6", answer: "right" });
  await app.send({ type: "gardenCheck", id: "Boat7", answer: "unsure" });
  await app.send({ type: "gardenCheck", id: "Boat8", answer: "wrong" });
  const n = app.asked.length;
  const before = JSON.stringify([subjects(local), placed(local).map((k) => local[k])]);
  app.run("pump()");
  await settled(app);
  assert.deepStrictEqual(app.asked.slice(n), []);
  assert.strictEqual(JSON.stringify([subjects(local), placed(local).map((k) => local[k])]), before);
  assert.ok(!(await app.send({ type: "gardenList" })).check.some((v) => /^Boat[678]$/.test(v.id)));
  const { garden } = await app.send({ type: "getLog" });
  assert.deepStrictEqual([garden.good, garden.placed, garden.right, garden.checked], [20, 15, 2, 4]);
  assert.ok(!(await app.send({ type: "gardenList" })).check.some((v) => /^Boat[45]$/.test(v.id)));
  assert.strictEqual(local["gp:Boat4"].right, true);
});

test("a trailer doesn't get on a plant, also when Sage says it's about the subject", async () => {
  const local = library([20, 4]);
  const app = start(local, { says: { kind: (text, user) => (/number 3"/.test(user) ? "c" : "a") } });
  await until(() => inChapters(local).length === 19);
  await settled(app);
  assert.deepStrictEqual([local["gp:Boat3"].s, local["gp:Boat3"].kind], [null, "c"]);
  const n = app.asked.length;
  app.run("pump()");
  await settled(app);
  assert.strictEqual(app.asked.length, n); // not asked again
});

test("videos placed before the kind was asked get a second look, except the ones you said Right about", async () => {
  const local = library([20, 4]);
  let strict = false;
  const app = start(local, { says: { kind: (text, user) => (strict && /number [345]"/.test(user) ? "c" : "a") } });
  await until(() => inChapters(local).length === 20);
  await settled(app);
  await app.send({ type: "gardenCheck", id: "Boat4", answer: "right" });
  await app.send({ type: "gardenCheck", id: "Boat6", answer: "wrong" });
  const { ch } = local["gp:Boat7"];
  for (const k of Object.keys(local).filter((k) => k.startsWith("gp:"))) await app.set({ [k]: { ...local[k], kind: undefined } });
  assert.strictEqual((await app.send({ type: "gardenList" })).check.length, 0); // not before the second look
  strict = true;
  const n = app.asked.length;
  app.run("pump()");
  await until(() => !local["gp:Boat3"].s && !local["gp:Boat5"].s);
  await settled(app);
  assert.deepStrictEqual([local["gp:Boat4"].right, !!local["gp:Boat4"].s, local["gp:Boat4"].kind, local["gp:Boat6"].s], [true, true, undefined, null]);
  assert.deepStrictEqual([placed(local).length, local["gp:Boat7"].ch, local["gp:Boat7"].kind], [17, ch, "a"]);
  assert.deepStrictEqual([...new Set(app.asked.slice(n))].sort(), ["kind", "sage"]);
  assert.strictEqual(app.asked.slice(n).filter((a) => a === "kind").length, 18);
});

test("subjects about stories become one, and your answers stay", async () => {
  const local = library([18, 16]);
  const app = start(local);
  await until(() => inChapters(local).length === 34);
  await settled(app);
  const [a, b] = subjects(local).sort((x, y) => x.t - y.t || (x.id < y.id ? -1 : 1));
  const of = (s) => placed(local).filter((k) => local[k].s === s.id).map((k) => k.slice(3));
  const [a1, a2] = of(a);
  const [b1, b2, b3] = of(b);
  for (const [id, answer] of [[a1, "right"], [a2, "wrong"], [b1, "right"], [b2, "wrong"], [b3, "skip"]]) await app.send({ type: "gardenCheck", id, answer });
  // Still under the older name, and asked about when another one had an older name.
  await app.set({ [`gs:${a.id}`]: { ...a, name: "Literature", t: 1, renamed: 1 }, [`gs:${b.id}`]: { ...b, name: "Science Fiction", t: 2 }, [`gp:${b1}`]: { ...local[`gp:${b1}`], with: `${a.id},${b.id}` } });
  // Wrong in one of them and then right in the other, or not judged there.
  const [, a3, a4] = of(a);
  for (const id of [a3, a4]) await app.set({ [`gp:${id}`]: { ...local[`gp:${id}`], wrong: b.id, ...(id === a3 ? { right: true } : {}) } });
  for (const id of of(a)) await app.set({ [`gp:${id}`]: { ...local[`gp:${id}`], with: `${a.id}~1` } });
  app.run("pump()");
  await until(() => subjects(local).length === 1 && inChapters(local).length === 30);
  await settled(app);
  const [s] = subjects(local);
  assert.deepStrictEqual([s.id, s.name, s.core.length, s.chapters.length], [a.id, "Stories", a.core.length + b.core.length, 5]);
  assert.ok(placed(local).every((k) => local[k].s === a.id));
  assert.deepStrictEqual([local[`gp:${a1}`].right, local[`gp:${b1}`].right, local[`gp:${a2}`].wrong, local[`gp:${b2}`].wrong, local[`gp:${b3}`].skip], [true, true, a.id, a.id, a.id]);
  assert.deepStrictEqual([a1, a3, a4].map((id) => [local[`gp:${id}`].s, local[`gp:${id}`].wrong].map(Boolean).join()), ["true,false", "true,false", "false,true"]);
  const { garden } = await app.send({ type: "getLog" });
  assert.deepStrictEqual([garden.placed, garden.right, garden.checked], [30, 3, 6]);
});

test("Not for me takes a video off for good, and isn't a mistake of the sorting", async () => {
  const local = library([20, 4]);
  const app = start(local);
  await until(() => inChapters(local).length === 20);
  await settled(app);
  await app.send({ type: "gardenCheck", id: "Boat4", answer: "skip" });
  const n = app.asked.length;
  app.run("pump()");
  await settled(app);
  assert.strictEqual(app.asked.length, n);
  assert.ok(!local["gp:Boat4"].s);
  const { garden } = await app.send({ type: "getLog" });
  assert.deepStrictEqual([garden.placed, garden.waiting, garden.right, garden.checked, garden.since.checked], [19, 0, 0, 0, 0]);
  assert.ok(!(await app.send({ type: "gardenList" })).check.some((v) => v.id === "Boat4"));
});

test("ten answers are enough, more only when asked for", async () => {
  const local = library([20, 4]);
  const app = start(local);
  await until(() => inChapters(local).length === 20);
  await settled(app);
  const list = (more) => app.send({ type: "gardenList", more });
  for (const v of (await list(0)).check.slice(0, 7)) await app.send({ type: "gardenCheck", id: v.id, answer: "right" });
  assert.deepStrictEqual([(await list(0)).check.length, (await list(0)).enough], [3, false]);
  for (const v of (await list(0)).check) await app.send({ type: "gardenCheck", id: v.id, answer: "wrong" });
  assert.deepStrictEqual([(await list(0)).check.length, (await list(0)).enough, (await list(1)).check.length], [0, true, 10]);
});

test("a series is one thing: its first part is placed, and lone later parts stay off", async () => {
  const local = library([20, 4]);
  const name = (id, title) => (local[`lib:${id}`].title = title);
  name("Boat1", "Boat number 1, Part 1");
  name("Boat2", "Boat number 1, Part 2");
  name("Boat3", "Boat number 3, Part 4");
  const app = start(local);
  await until(() => inChapters(local).length === 18);
  await settled(app);
  assert.ok(local["gp:Boat1"].s && !["gv:Boat2", "gp:Boat2", "gp:Boat3"].some((k) => k in local));
  const parts = async () => (await app.send({ type: "gardenList" })).check.find((v) => v.id === "Boat1").parts;
  assert.strictEqual(await parts(), 2);
  // Without a first part that can be on a plant the second one has no start.
  await app.set({ "lib:Boat1": { ...local["lib:Boat1"], durationText: "1:30" } });
  const { garden } = await app.send({ type: "getLog" });
  assert.deepStrictEqual([garden.good, garden.placed], [21, 17]);
});

const plantOf = (local) => Object.keys(local).filter((k) => k.startsWith("pl:")).map((k) => local[k]).find((p) => p.t > 0);
function channels(local, n = 3) {
  Object.keys(local).filter((k) => k.startsWith("lib:")).forEach((k, i) => (local[k].channel = `C${i % n}`));
  return local;
}
const watch = (id) => ({ [`watch:${id}`]: { id, opens: 1, played: 500, maxPos: 600, durationSec: 600, lastOpened: Date.now() } });

test("from seeds to a ring: a plant grows from what was really watched", async () => {
  const local = channels(library([24, 16]));
  const app = start(local);
  assert.strictEqual((await app.send({ type: "garden", brief: true })).any, false);
  await until(() => Object.keys(local).filter((k) => k.startsWith("pl:") && local[k].next.length).length === 2);
  await settled(app);
  assert.strictEqual((await app.send({ type: "garden", brief: true })).any, true);
  let g = await app.send({ type: "garden" });
  assert.strictEqual(g.plants.length, 0);
  assert.strictEqual(g.seeds.filter((s) => s.ready && s.q === "How is it made?").length, 2);
  const id = g.seeds[0].id;
  g = await app.send({ type: "gardenDo", do: "plant", id });
  assert.ok(g.done);
  const ch = () => g.plants[0].chapters.find((c) => c.state === "growing");
  const first = ch().next;
  assert.strictEqual(g.plants[0].chapters[0].leaves, 0);
  await app.set({ [`watch:${first}`]: { ...watch(first)[`watch:${first}`], played: 20 } }); // skipped to the end
  g = await app.send({ type: "garden" });
  assert.strictEqual(ch().leaves, 0);
  await app.set(watch(first));
  g = await app.send({ type: "garden" });
  assert.strictEqual(ch().leaves, 1);
  assert.notStrictEqual(ch().next, first);
  // Meanwhile a next chapter is written, with other videos.
  await until(() => plantOf(local).next.length >= 1, 2000);
  await settled(app);
  const own = Object.keys(plantOf(local).chapters[0].vids);
  for (const n of plantOf(local).next) assert.ok(!Object.keys(n.vids).some((v) => own.includes(v)));
  g = await app.send({ type: "gardenDo", do: "finish", id, ch: ch().id });
  assert.strictEqual(g.plants[0].chapters[0].rings, 1);
  g = await app.send({ type: "gardenDo", do: "pick", id, ch: g.plants[0].next[0].id });
  assert.ok(g.done);
  assert.strictEqual(ch().from, g.plants[0].chapters[0].id);
  assert.strictEqual(ch().story, "You know the start.");
  // Clicked twice, or in another tab: nothing happens.
  assert.strictEqual((await app.send({ type: "gardenDo", do: "finish", id, ch: "gone" })).done, false);
  assert.strictEqual((await app.send({ type: "gardenDo", do: "constructor", id })).ok, false);
});
test("Not for me takes a video out of the garden, and Undo brings it back", async () => {
  const local = channels(library([18]));
  const app = start(local);
  await until(() => Object.keys(local).some((k) => k.startsWith("pl:") && local[k].next.length));
  await settled(app);
  let g = await app.send({ type: "garden" });
  const id = g.seeds[0].id;
  g = await app.send({ type: "gardenDo", do: "plant", id });
  const ch = g.plants[0].chapters[0];
  const video = ch.next;
  g = await app.send({ type: "gardenDo", do: "skipVideo", id, ch: ch.id, video });
  assert.ok(!g.plants[0].chapters[0].parts.some((p) => p.videos.some((v) => v.id === video)));
  assert.strictEqual(local[`gp:${video}`].s, null);
  assert.ok(local[`gp:${video}`].skip);
  g = await app.send({ type: "gardenDo", do: "unskipVideo", id, ch: ch.id, video });
  assert.strictEqual(g.plants[0].chapters[0].next, video);
  assert.strictEqual(local[`gp:${video}`].s, id);
  assert.ok(!local[`gp:${video}`].skip);
});
test("a question that waits gets the new videos that help, and only those", async () => {
  const local = channels(library([16]));
  const app = start(local, { says: { helps: (_, user) => (/number (16|18|20)/.test(user) || /number \d"/.test(user) || /number 1[0-5]/.test(user) ? "yes" : "no") } });
  await until(() => Object.keys(local).some((k) => k.startsWith("pl:") && local[k].next.length));
  await settled(app);
  let g = await app.send({ type: "garden" });
  const id = g.seeds[0].id;
  g = await app.send({ type: "gardenDo", do: "plant", id });
  g = await app.send({ type: "gardenDo", do: "wait", id, ch: g.plants[0].chapters[0].id });
  await settled(app);
  const more = Object.fromEntries(Object.entries(channels(library([40]))).filter(([k]) => +k.match(/\d+$/)[0] >= 16));
  await app.set(more);
  app.run("scheduleReview(0)");
  await until(() => plantOf(local).chapters[0].found && plantOf(local).chapters[0].found.length > 0);
  await settled(app);
  g = await app.send({ type: "garden" });
  const waiting = g.plants[0].chapters.find((c) => c.state === "waiting");
  assert.ok(waiting.found.length <= 3 && waiting.found.every((v) => /Boat(16|18|20)$/.test(v.id)));
  g = await app.send({ type: "gardenDo", do: "resume", id, ch: waiting.id });
  assert.strictEqual(g.plants[0].chapters.find((c) => c.id === waiting.id).state, "growing");
});
test("plants are in the backup, and come back without losing the ones here", async () => {
  const local = channels(library([18]));
  const app = start(local);
  await until(() => Object.keys(local).some((k) => k.startsWith("pl:") && local[k].next.length));
  await settled(app);
  const g = await app.send({ type: "garden" });
  await app.send({ type: "gardenDo", do: "plant", id: g.seeds[0].id });
  const data = structuredClone(Object.fromEntries(Object.entries(local).filter(([k]) => app.run("keepInBackup")(k))));
  assert.ok(Object.keys(data).some((k) => k.startsWith("pl:")));
  const fresh = {};
  const other = start(fresh);
  await other.run("importBackupData")(data);
  assert.strictEqual(plantOf(fresh).chapters.length, 1);
  assert.strictEqual((await other.send({ type: "garden", brief: true })).any, true);
  // Only a seed here: the plant from the backup takes its place.
  const key = Object.keys(data).find((k) => k.startsWith("pl:"));
  const seeded = { [key]: { ...data[key], t: 0, chapters: [] } };
  await start(seeded).run("importBackupData")(data);
  assert.strictEqual(plantOf(seeded).chapters.length, 1);
});
// A plant with one finished round and the next chapter begun, and two backups:
// from right after planting and from now.
async function grown(local) {
  const app = start(local);
  const backup = () => structuredClone(Object.fromEntries(Object.entries(local).filter(([k]) => app.run("keepInBackup")(k))));
  await until(() => Object.keys(local).some((k) => k.startsWith("pl:") && local[k].next.length));
  await settled(app);
  let g = await app.send({ type: "garden" });
  const id = g.seeds.find((s) => s.ready).id;
  g = await app.send({ type: "gardenDo", do: "plant", id });
  const early = backup();
  const [first] = g.plants[0].chapters;
  for (const p of first.parts) await app.set(watch(p.videos[0].id));
  await app.send({ type: "gardenDo", do: "finish", id, ch: first.id });
  await until(() => local[`pl:${id}`].next.length, 2000);
  await settled(app);
  g = await app.send({ type: "gardenDo", do: "pick", id, ch: local[`pl:${id}`].next[0].id });
  assert.ok(g.done);
  return { app, id, early, late: backup() };
}
const states = (p) => p.chapters.map((c) => [c.state, c.rounds.length]);
test("an older backup first, then the newer one: the ring comes back", async () => {
  const { id, early, late } = await grown(channels(library([40])));
  const fresh = {};
  const app = start(fresh);
  await app.run("importBackupData")(early);
  await app.run("importBackupData")(late);
  assert.deepStrictEqual(states(fresh[`pl:${id}`]), [["done", 1], ["growing", 0]]);
});
test("a backup into a library with its own plant of the same subject: one plant, every chapter", async () => {
  const { late } = await grown(channels(library([40])));
  const local = channels(library([40]));
  const app = start(local);
  await until(() => Object.keys(local).some((k) => k.startsWith("pl:") && local[k].next.length));
  await settled(app);
  await app.send({ type: "gardenDo", do: "plant", id: (await app.send({ type: "garden" })).seeds[0].id });
  await app.run("importBackupData")(late);
  app.run("scheduleReview(0)");
  const plants = () => Object.keys(local).filter((k) => k.startsWith("pl:") && local[k].t > 0);
  await until(() => plants().length === 1);
  await settled(app);
  assert.strictEqual(plants().length, 1);
  assert.deepStrictEqual(states(local[plants()[0]]).sort(), [["done", 1], ["growing", 0], ["waiting", 0]]);
});
