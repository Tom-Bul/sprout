// Draws the garden: each plant's stems, leaves, rings and buds, as lines and
// points without a page (home-garden.js puts them in an SVG). The look is the
// one Tom chose (2026-12-30): flat stems that sweep and curl from a sprout in
// the middle, tiny leaves for watched videos, a ring where a round ended and
// two loose dots for a bud. Always the same drawing for the same plant: what's
// there stays where it is, and only new things are added.
(function (root) {
  function random(text) {
    let a = 2166136261;
    for (const c of text) a = Math.imul(a ^ c.codePointAt(0), 16777619);
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const STEP = 2.2;
  // A stem whose heading keeps turning, more toward the tip.
  function stem([x, y], h, length, curl) {
    const pts = [[x, y, h]];
    const n = Math.max(6, Math.round(length / STEP));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      h += (curl * (0.35 + 1.1 * t * t) * 1.5) / n;
      x += Math.cos(h) * (length / n);
      y += Math.sin(h) * (length / n);
      pts.push([x, y, h]);
    }
    return pts;
  }
  // plant: as BYT_PLANTS.view() gives it.
  function grow(plant) {
    const stems = [];
    const leaves = [];
    const tips = []; // { kind: "ring" | "growing" | "waiting" | "bud", id, x, y }
    const leaf = (pts, n) => {
      for (let i = 0; i < n; i++) {
        const [x, y, h] = pts[Math.round((0.2 + (0.7 * (i + 0.5)) / n) * (pts.length - 1))];
        leaves.push({ x, y, a: h + (i % 2 ? -0.8 : 0.8) });
      }
    };
    const kids = (id) => plant.chapters.filter((c) => (c.from || null) === id);
    const limb = (c, at, h, side) => {
      const r = random(plant.id + c.id);
      const grown = c.state !== "waiting";
      const pts = stem(at, h, grown ? 30 + 4.5 * Math.min(c.leaves, 9) : 17, side * (0.7 + 0.5 * r()));
      stems.push({ pts, w: grown ? 2.3 : 1.4, id: c.id });
      leaf(pts, c.leaves);
      const [x, y, end] = pts[pts.length - 1];
      tips.push({ kind: c.state === "done" ? "ring" : c.state, id: c.id, x, y, rings: c.rings });
      // The chapter that followed carries on in the same sweep; one that waits
      // stands aside.
      const next = kids(c.id).sort((a, b) => (a.state === "waiting") - (b.state === "waiting"));
      next.forEach((k, i) => limb(k, [x, y], end + (i ? (i % 2 ? 1 : -1) * (0.6 + 0.25 * i) * side : -side * 0.25), i % 2 ? side : -side));
      return { x, y, end, side };
    };
    const r = random(plant.id);
    const lean = r() < 0.5 ? 1 : -1; // some bend to the left, some to the right
    let h = -Math.PI / 2 - lean * (0.1 + 0.4 * r());
    let from = [0, 0];
    if (plant.early) {
      const pts = stem(from, h, 16 + 3 * Math.min(plant.early, 9), 0.5 * lean);
      stems.push({ pts, w: 2.6, id: null });
      leaf(pts, Math.min(plant.early, 9));
      [from[0], from[1], h] = pts[pts.length - 1];
    }
    kids(null).forEach((c, i) => limb(c, from, h + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 1.1, i % 2 ? -lean : lean));
    // The next chapters, at the end of the one you're in.
    const now = tips.filter((t) => t.kind === "growing").pop() || tips.filter((t) => t.kind === "ring").pop();
    if (now) {
      const own = stems.find((s) => s.id === now.id).pts;
      const end = own[own.length - 1][2];
      plant.next.forEach((c, i) => {
        const pts = stem([now.x, now.y], end + (i ? 0.75 : -0.75), 11, i ? 0.5 : -0.5);
        stems.push({ pts, w: 1.1, id: c.id });
        const [x, y] = pts[pts.length - 1];
        tips.push({ kind: "bud", id: c.id, x, y, a: pts[pts.length - 1][2] });
      });
    }
    // Every plant stands in a circle of its own.
    const all = [[0, 0], ...stems.flatMap((s) => s.pts)];
    const xs = all.map((p) => p[0]);
    const ys = all.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    return { id: plant.id, stems, leaves, tips, cx, cy, r: Math.max(...all.map(([x, y]) => Math.hypot(x - cx, y - cy))) + 20 };
  }
  // The biggest in the middle, each other one as near to it as it fits.
  function garden(plants) {
    const drawn = plants.map(grow);
    const placed = [];
    for (const p of [...drawn].sort((a, b) => b.r - a.r)) {
      let best = placed.length ? null : [0, 0];
      for (let far = 0; !best; far += 4) {
        for (let k = 0; k < 40 && !best; k++) {
          const a = (k / 40) * 2 * Math.PI;
          const at = [Math.cos(a) * far, Math.sin(a) * far * 0.7]; // the page is wide
          if (placed.every((o) => Math.hypot(at[0] - o.x, at[1] - o.y) >= o.r + p.r)) best = at;
        }
      }
      [p.x, p.y] = best;
      placed.push(p);
    }
    return drawn;
  }
  const api = { garden };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_DRAW = api;
})(globalThis);
