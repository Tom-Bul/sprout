// A plant's chapters and what the buttons on the Garden page do.
const test = require("node:test");
const assert = require("node:assert");
const G = require("../extension/src/garden.js");
const C = require("../extension/src/chapters.js");
const { garden } = require("../extension/src/plantdraw.js");

const video = (n, more = {}) => ({ id: `v${n}`, title: `Boat ${n}`, channel: `C${n % 3}`, durationSec: 900, themes: [], ...more });
const videos = (n) => Array.from({ length: n }, (_, i) => video(i + 1));
const answer = "QUESTION: How do boats float?\nPART 1: Shape | 1, 2, 3\nPART 2: Water | 4, 5\nPART 3: Wind | 6, 7";
const sage = (chapter, helps = () => true) => async (q) => {
  const body = q.body("m");
  const text = body.messages.map((m) => m.content).join("\n");
  return q.read({ message: { content: /^Someone is learning/.test(text) ? chapter : helps(text) ? "yes" : "no" } });
};
const chapter = (id, n = 0) => ({ id, q: `Question ${id}?`, story: "", parts: [["One", 1, 2], ["Two", 3, 4], ["Three", 5, 6]].map(([name, a, b]) => ({ name, ids: [`v${a + n}`, `v${b + n}`] })), vids: Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`v${i + n}`, { title: "t", channel: "c", sec: 900 }])) });
const seed = () => ({ id: "s1", s: "s1", name: "Boats", t: 0, early: [], chapters: [], next: [chapter("a"), chapter("b", 6)] });
const planted = () => C.ACTS.plant(seed(), { now: 10, others: [] });

test("a chapter is read from Sage's answer, each video once", async () => {
  const ch = await C.write({ name: "Boats" }, videos(8), sage(answer));
  assert.strictEqual(ch.q, "How do boats float?");
  assert.deepStrictEqual(ch.parts.map((p) => p.ids), [["v1", "v2", "v3"], ["v4", "v5"], ["v6", "v7"]]);
  assert.strictEqual(ch.story, ""); // nothing came before
  const again = await C.write({ name: "Boats" }, videos(8), sage(answer.replace("4, 5", "3, 4, 99")));
  assert.deepStrictEqual(again.parts[1].ids, ["v4"]);
});
test("a chapter whose videos mostly don't help isn't made", async () => {
  assert.strictEqual(await C.write({ name: "Boats" }, videos(8), sage(answer, () => false)), null);
  assert.strictEqual(await C.write({ name: "Boats" }, videos(8), sage(answer, (t) => /Boat [123]"/.test(t))), null);
  // One that doesn't help goes when enough is left.
  const ch = await C.write({ name: "Boats" }, videos(8), sage(answer, (t) => !/Boat 1"/.test(t)));
  assert.deepStrictEqual(C.idsOf(ch), ["v2", "v3", "v4", "v5", "v6", "v7"]);
});
test("no chapter from too few videos, one channel, or a question it had before", async () => {
  assert.strictEqual(await C.write({ name: "Boats" }, videos(8), sage("QUESTION: x?\nPART 1: a | 1, 2\nPART 2: b | 3, 4")), null);
  assert.strictEqual(await C.write({ name: "Boats" }, videos(8).map((v) => ({ ...v, channel: "C" })), sage(answer)), null);
  assert.strictEqual(await C.write({ name: "Boats" }, videos(8).map((v, i) => ({ ...v, channel: i % 2 ? "@theboats" : "The Boats" })), sage(answer)), null);
  assert.strictEqual(await C.write({ name: "Boats" }, videos(8), sage(answer), "Old?", ["how do boats float"]), null);
  assert.strictEqual(await C.write({ name: "Boats" }, videos(8), sage("I can't do that.")), null);
});
test("a pool holds videos that are alike, from two channels, none too long", async () => {
  const vec = (k, i) => Float32Array.from({ length: 16 }, (_, d) => (d === k ? 1 : 0) + ((i * (d + 3)) % 7) / 40);
  const near = videos(8).map((v, i) => ({ ...v, vec: vec(1, i) }));
  const far = Array.from({ length: 4 }, (_, i) => ({ ...video(20 + i), vec: vec(5 + i, i) }));
  const [ids] = await C.pools([...near, ...far]);
  assert.deepStrictEqual([...ids].sort(), near.map((v) => v.id).sort());
  assert.strictEqual((await C.pools(near.map((v) => ({ ...v, channel: "C" })))).length, 0);
  // Most from one channel: five of those at most.
  assert.strictEqual((await C.pools(near.map((v, i) => ({ ...v, channel: i ? "C" : "D" }))))[0].length, 6);
  assert.strictEqual((await C.pools(near.map((v) => ({ ...v, durationSec: 3 * 3600 })))).length, 0);
});
test("planting takes the first chapter, and three plants grow at a time", () => {
  const p = planted();
  assert.strictEqual(C.growing(p).id, "a");
  assert.deepStrictEqual(p.next.map((c) => c.id), ["b"]);
  assert.strictEqual(C.ACTS.pick(p, { ch: "b", now: 11 }), null); // one chapter at a time
  const others = ["x", "y", "z"].map((id) => ({ ...planted(), id }));
  assert.strictEqual(C.ACTS.plant(seed(), { now: 1, others }), null);
  assert.notStrictEqual(C.ACTS.plant(seed(), { now: 1, others: [others[0], others[1], { ...others[2], asleep: true }] }), null);
  assert.notStrictEqual(C.ACTS.plant(seed(), { now: 1, others: [others[0]] }).colour, others[0].colour);
  assert.strictEqual(C.ACTS.plant({ ...seed(), next: [] }, { now: 1, others: [] }), null);
});
test("one next video, and the round can end once every part has a leaf", () => {
  let p = planted();
  const saw = (...ids) => (id) => ids.includes(id);
  const ch = () => C.growing(p);
  assert.strictEqual(C.nextVideo(ch(), saw()), "v1");
  assert.strictEqual(C.nextVideo(ch(), saw("v1")), "v3"); // a part without a leaf first
  assert.strictEqual(C.ripe(ch(), saw("v1", "v3")), false);
  assert.strictEqual(C.ripe(ch(), saw("v1", "v3", "v5")), true);
  assert.strictEqual(C.nextVideo(ch(), saw("v1", "v3", "v5")), "v2");
  p = C.ACTS.skipPart(p, { ch: "a", part: 2 });
  assert.strictEqual(C.ripe(ch(), saw("v1", "v3")), true);
  p = C.ACTS.skipVideo(p, { ch: "a", video: "v1" });
  assert.strictEqual(C.nextVideo(ch(), saw()), "v2");
  p = C.ACTS.unskipVideo(p, { ch: "a", video: "v1" });
  assert.strictEqual(C.nextVideo(ch(), saw()), "v1");
  assert.strictEqual(C.nextVideo(ch(), () => true), null);
});
test("a finished round leaves a ring, and the next chapter grows from it", () => {
  let p = planted();
  assert.strictEqual(C.ACTS.finish(p, { ch: "a", now: 20, saw: () => false }), null); // nothing watched
  p = C.ACTS.finish(p, { ch: "a", now: 20, saw: (id) => id === "v1" });
  assert.deepStrictEqual(p.chapters[0].rounds, [{ t: 20, ids: ["v1"] }]);
  p = C.ACTS.pick(p, { ch: "b", now: 21 });
  assert.strictEqual(C.growing(p).from, "a");
});
test("a question that waits comes back with what was found", () => {
  let p = C.ACTS.wait(planted(), { ch: "a", now: 20 });
  assert.strictEqual(C.growing(p), null);
  p.chapters[0].found = ["v9"];
  p.chapters[0].vids.v9 = { title: "t" };
  p = C.ACTS.resume(p, { ch: "a", now: 30 });
  assert.deepStrictEqual(C.growing(p).parts[3].ids, ["v9"]);
  assert.strictEqual(C.ACTS.resume(p, { ch: "a", now: 31 }), null);
});
test("asleep, removed and planted again: everything on it stays", () => {
  let p = planted();
  p = C.ACTS.remove(C.ACTS.sleep(p), { now: 50 });
  assert.strictEqual(C.isPlant(p), false);
  p = C.ACTS.plant(p, { now: 60, others: [] });
  assert.strictEqual(C.isAwake(p), true);
  assert.strictEqual(p.t, 10);
  assert.strictEqual(C.growing(p).id, "a");
  assert.strictEqual(C.ACTS.colour(p, { colour: "red" }), null);
});
test("a backup's plant and yours become one, and nothing watched is lost", () => {
  const theirs = C.ACTS.pick(C.ACTS.finish(planted(), { ch: "a", now: 20, saw: () => true }), { ch: "b", now: 21 });
  assert.strictEqual(C.joined(seed(), theirs), theirs);
  const mine = C.ACTS.plant({ ...seed(), next: [chapter("c", 20)] }, { now: 99, others: [] });
  assert.strictEqual(C.joined(mine, seed()), mine);
  const both = C.joined(mine, theirs);
  assert.deepStrictEqual(both.chapters.map((c) => [c.id, c.state]), [["a", "done"], ["b", "waiting"], ["c", "growing"]]);
  assert.strictEqual(both.t, 10);
});
test("a broken record never breaks the page", () => {
  assert.strictEqual(C.whole(null), null);
  assert.strictEqual(C.whole({ id: 3 }), null);
  assert.strictEqual(C.whole({ id: "a", name: "A", chapters: "x", next: [null, { id: "c", q: "?" }] }).next.length, 0);
});
test("plants are drawn apart, and what's there stays as it was", () => {
  const view = (id, leaves, extra = []) => ({ id, name: id, early: 2, next: [{ id: "n" }], chapters: [{ id: "a", from: null, state: extra.length ? "done" : "growing", leaves, rings: extra.length }, ...extra] });
  const plants = garden([view("one", 5), view("two", 2), view("three", 0)]);
  for (const a of plants) for (const b of plants) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r);
  const [before] = garden([view("one", 5)]);
  const [after] = garden([view("one", 5, [{ id: "b", from: "a", state: "growing", leaves: 1, rings: 0 }])]);
  assert.deepStrictEqual(after.stems[1], before.stems[1]);
  assert.strictEqual(after.tips.filter((t) => t.kind === "ring").length, 1);
  assert.ok(G.PLACE);
});
test("plants from a backup: three grow at most, each with its own colour", () => {
  const plant = (id, t, more) => ({ id, name: id, t, colour: C.COLOURS[0], early: [], chapters: [], next: [], ...more });
  const back = C.settled([plant("d", 9), plant("c", 8), plant("gone", 1, { removed: 5 })], [plant("a", 1), plant("b", 2, { colour: C.COLOURS[1] })]);
  assert.deepStrictEqual(back.map((p) => [p.id, !!p.asleep]), [["gone", false], ["c", false], ["d", true]]);
  assert.deepStrictEqual(back.slice(1).map((p) => p.colour), [C.COLOURS[2], C.COLOURS[3]]);
});
test("half a chapter never breaks the page", () => {
  const ch = { id: "c", q: "Q?", vids: { a: null, b: { title: "B", parts: "x" } }, parts: [{ name: "P", ids: ["a", "b"] }], rounds: [null, { t: 1 }, { t: 2, ids: ["b"] }], out: 5, found: {} };
  const [c] = C.whole({ id: "p", name: "P", chapters: [ch] }).chapters;
  assert.deepStrictEqual([c.parts[0].ids, c.rounds.length, c.out, c.found, c.vids.b.parts], [["b"], 1, [], [], undefined]);
});
