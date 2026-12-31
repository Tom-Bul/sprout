const test = require("node:test");
const assert = require("node:assert");
const G = require("../extension/src/garden.js");

// Made-up videos in a space of 24 numbers: each kind around its own corner.
function cloud(sizes, noise = 0.9) {
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const out = [];
  sizes.forEach((n, k) => {
    for (let i = 0; i < n; i++) out.push(Array.from({ length: 24 }, (_, d) => (d === k ? 1 : 0) + noise * rnd()));
  });
  return out.map((v) => G.unpack(G.pack(v)));
}
// Comparing all pairs each time.
function slowly(vecs, alike) {
  const c = vecs.map((v, i) => [i]);
  const s = (a, b) => a.reduce((t, i) => t + b.reduce((u, j) => u + G.likeness(vecs[i], vecs[j]), 0), 0) / a.length / b.length;
  for (;;) {
    let best = [-9];
    for (let x = 0; x < c.length; x++) for (let y = 0; y < x; y++) best = s(c[x], c[y]) > best[0] ? [s(c[x], c[y]), x, y] : best;
    if (best[0] < alike) return c;
    c[best[2]].push(...c[best[1]]);
    c.splice(best[1], 1);
  }
}
const same = (gs) => gs.map((g) => [...g].sort((a, b) => a - b).join()).sort();

test("packed numbers stay as alike as they were", () => {
  const a = Array.from({ length: 768 }, (_, i) => Math.sin(i) / 20);
  const b = Array.from({ length: 768 }, (_, i) => Math.sin(i + 0.7) / 20);
  const length = (v) => Math.sqrt(G.likeness(v, v));
  assert.ok(Math.abs(G.likeness(G.unpack(G.pack(a)), G.unpack(G.pack(b))) - G.likeness(a, b) / length(a) / length(b)) < 0.01);
  assert.strictEqual(G.pack(a).length, 1024);
});

test("groups are the same as when all pairs are compared each time", async () => {
  for (const [sizes, noise] of [[[12, 9, 5, 1, 1], 0.9], [[20, 20], 1.4], [[1], 1], [[], 1], [[6, 6, 6], 2]]) {
    const vecs = cloud(sizes, noise);
    for (const alike of [0.2, 0.48, 0.7]) assert.deepStrictEqual(same(await G.groups(vecs, alike)), same(slowly(vecs, alike)));
  }
});

test("videos that are all the same don't keep it busy for ever", async () => {
  const one = cloud([1])[0];
  assert.strictEqual((await G.groups(Array(30).fill(one)))[0].length, 30);
});

test("three of the five nearest agree on a subject, or on none", () => {
  assert.strictEqual(G.agreed(["1", "2", "1", "1", "x"]), "1");
  assert.strictEqual(G.agreed(["1", "2", "1", "2", "x"]), G.NONE);
  assert.strictEqual(G.agreed([]), G.NONE);
});

test("the five nearest stay right when videos come, go and are read again", async () => {
  const vecs = new Map(cloud([30, 30, 30]).map((v, i) => [`v${i}`, v]));
  const spare = cloud([20, 20, 20]).map((v) => v.map((x, d) => x + (d % 5) / 90));
  const near = new Map();
  const update = (ids) => {
    for (const id of near.keys()) if (!ids.includes(id)) near.delete(id);
    return G.nearLists(ids, near, (id) => vecs.get(id));
  };
  const right = (ids) => {
    for (const a of ids) {
      const all = ids.filter((b) => b !== a).map((b) => G.likeness(vecs.get(a), vecs.get(b))).sort((x, y) => y - x);
      assert.deepStrictEqual(near.get(a).map(([, s]) => s), all.slice(0, 5));
      for (const [b, s] of near.get(a)) assert.strictEqual(s, G.likeness(vecs.get(a), vecs.get(b)));
    }
  };
  let ids = [...vecs.keys()].slice(0, 60);
  assert.strictEqual((await update(ids)).size, 60);
  right(ids);
  assert.strictEqual((await update(ids)).size, 0); // nothing new, nothing done
  ids = [...vecs.keys()]; // 30 more
  await update(ids);
  right(ids);
  ids = ids.filter((_, i) => i % 7); // some are gone
  await update(ids);
  right(ids);
  ids.slice(0, 8).forEach((id, i) => (vecs.set(id, spare[i * 7]), near.delete(id))); // read again
  await update(ids);
  right(ids);
  near.clear();
  await update(ids.slice(0, 3)); // fewer than five others
  assert.deepStrictEqual(near.get(ids[0]).length, 2);
});

const answer = (content) => ({ message: { content } });
test("a letter says which subject, and anything else says nothing", () => {
  const q = G.which({ title: "A" }, [{ id: "s1", name: "Boats", about: "b" }, { id: "s2", name: "Bread", about: "b" }]);
  assert.deepStrictEqual(["b", "B.", "x", "*a*", "z", "Bread", ""].map((t) => q.read(answer(t))), ["s2", "s2", G.NONE, "s1", null, null, null]);
  assert.match(q.body("m").messages[0].content, /b = Bread: b/);
});

const boats = Array.from({ length: 16 }, (_, i) => ({ title: `Boat ${i}` }));
const bread = Array.from({ length: 12 }, (_, i) => ({ title: `Bread ${i}` }));
// A Sage that names what it's told and picks by the first word of the title.
const sage = (names, finds) => {
  const asked = [];
  return {
    asked,
    ask: async (q) => {
      const { messages } = q.body("sage");
      asked.push(messages);
      const text = messages[0].content;
      if (/^Someone is exploring/.test(text)) return q.read(answer(names.shift()));
      return q.read(answer(text.split("\n").filter((l) => /^\d+\. /.test(l) && finds(l)).map((l) => parseInt(l, 10)).join(", ")));
    },
  };
};

test("a name counts when its videos are found back by it", async () => {
  const s = sage(["Boats | How boats are built."], (l) => /Boat/.test(l));
  assert.deepStrictEqual(await G.nameGroup(boats, bread, [], s.ask, "Water"), { name: "Boats", about: "How boats are built" });
  assert.strictEqual(s.asked.length, 2);
});

test("a name that fits everything, or is taken, gets one more try and is then refused", async () => {
  const wide = sage(["Things | All.", "Stuff | All."], () => true);
  assert.strictEqual(await G.nameGroup(boats, bread, [], wide.ask, "Water"), null);
  assert.strictEqual(wide.asked.length, 4);
  assert.match(wide.asked[2][2].content, /wrongly lets in/);
  const taken = sage(["Boats | Again.", "Sailing | Boats at sea."], (l) => /Boat/.test(l));
  assert.strictEqual((await G.nameGroup(boats, bread, ["boats"], taken.ask, "Water")).name, "Sailing");
  const mute = sage(["I can't", ""], () => true);
  assert.strictEqual(await G.nameGroup(boats, bread, [], mute.ask, "Water"), null);
});

// A Sage that takes these shelves and says yes to titles that match.
const shelver = (names, about) => {
  const asked = [];
  return { asked, ask: async (q) => {
    const { messages } = q.body("sage");
    if (!/^A computer grouped/.test(messages[0].content)) return q.read(answer(about(messages[1].content) ? "yes" : "no"));
    asked.push(messages[0].content);
    return q.read(answer(names.shift()));
  } };
};
test("a group gets a broad subject that most of it is really about", async () => {
  const history = shelver(["history"], () => true);
  assert.deepStrictEqual(await G.shelf(boats, history.ask), G.SHELVES[0]); // from the list, with its own sentence
  assert.deepStrictEqual(await G.shelf(boats, shelver(["Sailing | Boats at sea."], () => true).ask), { name: "Sailing", about: "Boats at sea" });
  for (const [said, name] of [["Religion and Belief | x", "Theology"], ["Ancient History | x", "History"], ["AI | x", "Artificial intelligence"], ["Rainy Days | x", "Rainy Days"]]) {
    assert.strictEqual((await G.shelf(boats, shelver([said], () => true).ask)).name, name);
  }
  const few = shelver(["History", "Sailing | Boats at sea."], (v) => /"Boat 1\d?"/.test(v));
  assert.strictEqual(await G.shelf(boats, few.ask), null); // 7 of 16
  assert.match(few.asked[1], /Not History:/);
  assert.ok(!/^History \|/m.test(few.asked[1]));
  assert.strictEqual(await G.shelf(boats, shelver(["", "I can't tell"], () => true).ask), null);
});

test("only a plain yes from Sage counts", () => {
  const q = G.fits({ title: "A" }, { id: "s1", name: "Boats", about: "b" });
  assert.deepStrictEqual(["yes", "Yes.", "**Yes**", "no", "", "Yesterday"].map((t) => q.read(answer(t))), ["s1", "s1", "s1", G.NONE, G.NONE, G.NONE]);
});

const subject = { id: "s1", name: "Boats", about: "b", t: 1, chapters: [1, 2, 3, 4, 5].map((i) => ({ id: `c${i}`, q: `Question ${i}?`, about: "a" })) };
test("five questions make chapters, with or without numbers, anything else doesn't", () => {
  const { read } = G.chaptersRequest(subject, boats);
  const lines = [1, 2, 3, 4, 5].map((i) => `Question ${i}? | kind ${i}`);
  assert.deepStrictEqual(read(answer(lines.join("\n"))).map((c) => [c.id, c.q, c.about])[4], ["c5", "Question 5?", "kind 5"]);
  assert.strictEqual(read(answer(lines.map((l, i) => `${i + 1}. ${l}`).join("\n")))[0].q, "Question 1?");
  assert.strictEqual(read(answer(lines.slice(1).join("\n"))), null);
  assert.strictEqual(read(answer([...lines.slice(1), lines[1]].join("\n"))), null);
  assert.strictEqual(G.chapterOf({ title: "A" }, subject).read(answer("c")), "c3");
  assert.strictEqual(G.chapterOf({ title: "A" }, subject).read(answer("f")), null);
});

test("a bud is a tight group of really different videos from two channels", () => {
  const spread = cloud([0, 1, 1, 1, 1, 1, 1, 1, 1], 0.4);
  const tight = cloud([5], 0.6);
  const of = (vecs, channel = (i) => `C${i % 3}`) => vecs.map((vec, i) => ({ vec, channel: channel(i) }));
  const found = G.budGroups(of([...tight, ...spread]));
  // One more may slip in: Sage has to find the videos back by the name.
  assert.strictEqual(found.length, 1);
  assert.ok([0, 1, 2, 3, 4].every((i) => found[0].includes(i)) && found[0].length <= 6);
  assert.deepStrictEqual(G.budGroups(of([...tight, ...spread], () => "one")), []);
  assert.deepStrictEqual(G.budGroups(of([...Array(5).fill(tight[0]), ...spread])), []); // the same story five times
  assert.deepStrictEqual(G.budGroups([]), []);
});

test("a plant has plenty with three unopened videos in the chapter that's next", () => {
  const v = (ch, watch = null) => ({ ch, durationSec: 600, watch });
  const seen = (lastOpened) => ({ opens: 1, played: 500, lastOpened });
  const plenty = [v("c1"), v("c1"), v("c1")];
  assert.ok(G.hasPlenty(subject, plenty));
  assert.ok(!G.hasPlenty(subject, plenty.slice(1)));
  // The first chapter is finished: the second is what counts now.
  assert.ok(!G.hasPlenty(subject, [...plenty, v("c1", seen(1)), v("c1", seen(2))]));
  // Opened and skipped to the end isn't watched.
  assert.ok(G.hasPlenty(subject, [...plenty, ...[1, 2].map(() => v("c1", { opens: 1, played: 20, done: true }))]));
  const other = { ...subject, id: "s2", t: 2 };
  const third = { ...subject, id: "s3", t: 3 };
  assert.deepStrictEqual(G.hungry([subject, other, third], { s1: [v("c1", seen(5))], s2: [v("c1", seen(9))], s3: plenty }), { s1: 1, s2: 2 });
});

test("parts of a series are found by their titles, and what only has a number isn't", () => {
  const v = (id, title, channel = "C") => ({ id, title, channel });
  const run = (list) => { const { whole, off } = G.series(list); return [[...whole.values()], [...off]]; };
  assert.deepStrictEqual(run([v("b", "Sails | Boats explained, part 3"), v("a", "Oars | Boats Explained, part 1")]), [[["a", "b"]], []]);
  assert.deepStrictEqual(run([v("a", "Knots - Lecture 2: Ropes"), v("b", "Knots [PART II // 2020]")]), [[], ["a", "b"]]);
  assert.deepStrictEqual(run([v("a", "Boats Part 1"), v("b", "Boats Part 2", "Other")]), [[], ["b"]]);
  // Films, and words after the number.
  assert.deepStrictEqual(run([v("a", "Boat: Part Three explained"), v("b", "Boat Part 3 is better than you think")]), [[], []]);
  // Bare numbers: only from three on, and never a podcast or updates.
  const three = (t) => [1, 2, 4].map((n) => v(`n${n}`, t.replace("N", n)));
  assert.deepStrictEqual(run(three("Knots #N: a rope")), [[["n1", "n2", "n4"]], []]);
  assert.deepStrictEqual(run(three("Knots #N: a rope").slice(0, 2)), [[], []]);
  for (const t of ["The Boat Podcast #N", "My boat | Devlog #N", "Boat Show Ep. N"]) assert.deepStrictEqual(run(three(t)), [[], []]);
});

test("a talk show episode that only names its guest is recognised, a topic isn't", () => {
  assert.deepStrictEqual(["The Boat Experience #12 - Ann Oar", "Boat Podcast #3 | Ann Oar & Bo Sail", "Ann Oar: Boats, Sails, and Rope | Boat Podcast #3", "Boat Show 7 - The history of ropes", "Ann Oar"].map(G.guestOf), ["Ann Oar", "Ann Oar & Bo Sail", null, null, null]);
  const q = G.kindOf({ title: "The Boat Experience #12 - Ann Oar" });
  assert.deepStrictEqual(["a", "b"].map((t) => G.welcome(q.read(answer(t)), { name: "Boats" })), [false, true]);
});

test("game development is only for videos that teach it", () => {
  const read = (title) => G.fits({ title }, { id: "s1", name: "Game development", about: "b" }).read(answer("yes"));
  assert.deepStrictEqual(["Boat Game Devlog 3", "Boat Game | Playtest", "How I made the waves | Devlog 3", "Why boats sink in games"].map(read), [G.NONE, G.NONE, "s1", "s1"]);
});

test("the story of a novel belongs with stories, not with a real subject", () => {
  const read = (t) => G.kindOf({ title: "Boats" }).read(answer(t));
  assert.deepStrictEqual(["a", "D", "b", "c.", "e", "f", "?"].map((t) => G.welcome(read(t), { name: "Space" })), [true, true, false, false, false, false, true]);
  assert.ok(G.welcome(read("b"), { name: "Stories" }) && G.welcome(read("b"), { name: "film" }) && !G.welcome(read("c"), { name: "Stories" }));
  assert.deepStrictEqual(["Literature", "Science Fiction", "Horror", "Narrative Analysis"].map((n) => G.onShelf(n).name), Array(4).fill("Stories"));
});
