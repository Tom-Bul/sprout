const test = require("node:test");
const assert = require("node:assert");
const D = require("../extension/src/describe.js");
const look = (...lines) => D.describe(lines.join("\n"), 1);

test("a list of sections is found, in the ways people write it", () => {
  const titles = ["Intro", "The first arch", "Why it holds"];
  const ways = [
    ["0:00 Intro", "2:10 The first arch", "10:05 Why it holds"],
    ["00:00 - Intro", "02:10 - The first arch", "1:10:05 - Why it holds"],
    ["• [0:00] Intro", "• [2:10] The first arch", "• [10:05] Why it holds"],
    ["(0:00 - 2:10) Intro", "(2:10 – 10:05) The first arch", "(10:05-12:00) Why it holds"],
    ["1. 0:00 Intro", "2. 2:10 The first arch", "3. 10:05 Why it holds"],
    ["Intro 0:00", "The first arch - 2:10", "Why it holds (10:05)"],
    ["⏱ 0:00 | Intro", "", "⏱ 2:10 | The first arch", "", "⏱ 10:05 | Why it holds"],
  ];
  for (const w of ways) {
    const d = look("About bridges.", "", ...w, "", "Thanks for watching");
    assert.deepStrictEqual(d.sections, titles, w[0]);
    assert.deepStrictEqual([d.n, d.zero, d.at], [3, true, 16], w[0]);
  }
  assert.deepStrictEqual(look("0:00 Początek", "1:00 Śruba i łuk", "2:00 中文").sections, ["Początek", "Śruba i łuk", "中文"]);
});

test("times that aren't a list of sections don't count", () => {
  for (const lines of [
    ["Nothing here"],
    ["Live at 20:00", "Doors 19:00", "See you"],
    ["0:00 One", "1:00 Two"],
    ["5:00 Three", "3:00 Two", "1:00 One"],
    ["0:00 One", "a", "b", "c", "d", "1:00 Two", "a", "b", "c", "d", "2:00 Three"],
    ["Ratio 4:3, 16:9", "John 3:16 is quoted here and more", "ISO 12:34:567"],
    [""],
  ]) assert.ok(!("n" in look(...lines)), lines.join(" / "));
  // Not from the start, or without names: counted, but told apart.
  assert.strictEqual(look("1:00 One", "2:00 Two", "3:00 Three").zero, false);
  assert.deepStrictEqual(look("0:00", "2:00", "3:00").sections, ["", "", ""]);
  // Two lists: the longest.
  assert.strictEqual(look("0:00 a", "1:00 b", "2:00 c", "0:00 d", "1:00 e", "2:00 f", "3:00 g").n, 4);
  const many = look(...Array.from({ length: 200 }, (_, i) => `${i}:00 ${"long ".repeat(60)}`.slice(0, 300)));
  assert.ok(many.sections.length <= 60 && many.sections.every((s) => s.length <= 100));
});

test("what a description opens with", () => {
  const open = (s) => D.describe(s).open;
  for (const s of ["Thanks to X for sponsoring this video", "Use code BRIDGE10 for 10% off", "Subscribe for more: https://x.com/a", "Support me on Patreon", "Kod rabatowy: MOST", "🔥 50% off today"]) assert.strictEqual(open(s), "ad", s);
  for (const s of ["https://example.com/bridges", "\n\n→ My book: www.example.com", "Book: bit.ly/3abc"]) assert.strictEqual(open(s), "link", s);
  for (const s of ["How stone bridges carry their load.", "In this video I code a game", "\n---\nAn essay on maps\nhttps://a.b"]) assert.strictEqual(open(s), "text", s);
  for (const s of ["", null, undefined, " \n "]) assert.strictEqual(open(s), "empty");
});

test("the totals hold numbers only, no titles", () => {
  const t = D.totals([look("0:00 Secret one", "1:00 Secret two", "2:00 Secret three"), look("https://a.com/x"), look("Text"), look("")]);
  assert.deepStrictEqual([t.videos, t.text, t.ad, t.link, t.empty, t.lists, t.fromZero, t.named, t.sections, t.listAt], [4, 2, 0, 1, 1, 1, 1, 1, 3, 0]);
  assert.ok(!/secret/i.test(JSON.stringify(t)));
  assert.strictEqual(D.totals([]).length, null);
  assert.strictEqual(D.totals([{ n: 3 }, { n: 4, sections: "x" }, "x"]).lists, 0); // damaged
});

test("a strange description doesn't hold the check up", () => {
  const at = Date.now();
  for (const s of ["0:".repeat(2500), "- ".repeat(2500), "1:23 ".repeat(1000), `${"a ".repeat(2400)}0:00`, "((((".repeat(1200), `${"x –".repeat(1200)}\n`.repeat(3)]) D.describe(s);
  assert.ok(Date.now() - at < 500, `${Date.now() - at} ms`);
});
