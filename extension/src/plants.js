/* global BYT_CHAPTERS, BYT_GARDEN, BYT_GARDENER, L, log, scheduleReview, store, useModel */
// Your plants: what you planted, the chapters Sage prepares for them in quiet
// moments, and the answers for the Garden page (home-garden.js). The rules are
// in chapters.js, the sorting into subjects in gardener.js.
(function () {
  const C = BYT_CHAPTERS;
  const G = BYT_GARDEN;
  const { look, inSubject, request, setState } = BYT_GARDENER;
  const READY = 2; // chapters to choose from when one is finished
  const AGAIN_AT = 3; // new videos before Sage tries a subject again
  const POOLS = 3; // tries in one turn: another part of the page may need the AI

  const allPlants = (all) => Object.entries(all).filter(([k]) => k.startsWith(C.PLANT)).map(([, p]) => C.whole(p)).filter(Boolean);
  // One change at a time, on what's saved at that moment: Sage's new chapters
  // and your clicks can't undo each other.
  let turn = Promise.resolve();
  function change(id, make) {
    const mine = turn.then(async () => {
      const key = C.PLANT + id;
      const p = C.whole((await store.get([key]))[key]);
      const to = await make(p);
      if (to) await store.set({ [key]: to });
      return to;
    });
    turn = mine.catch(() => {});
    return mine;
  }

  // Gone after 30 days, unless you brought it back a moment ago.
  const forget = (id) => (turn = turn.then(async () => {
    const key = C.PLANT + id;
    const p = C.whole((await store.get([key]))[key]);
    if (p && p.removed && Date.now() - p.removed > C.KEEP_REMOVED) await store.remove(key);
  }).catch(() => {}));
  // Two plants with one name that draw from one subject, after a backup came
  // into a library that had its own: they become one, with every chapter.
  const join = (id, other) => (turn = turn.then(async () => {
    const [a, b] = [C.PLANT + id, C.PLANT + other];
    const all = await store.get([a, b]);
    const [mine, theirs] = [C.whole(all[a]), C.whole(all[b])];
    if (!C.isPlant(mine) || !C.isPlant(theirs)) return;
    await store.set({ [a]: { ...C.joined(mine, theirs), asleep: !!mine.asleep && !!theirs.asleep } });
    await store.remove(b);
  }).catch(() => {}));

  // Which subject a plant draws from: names change and subjects are joined.
  function subjectOf(p, g) {
    const by = (s) => g.subjects.find((x) => x.id === s);
    return by(p.s) || by(g.kept.get(p.s)) || g.subjects.find((x) => G.sameName(x.name, (G.onShelf(p.name) || p).name)) || null;
  }
  const used = (p) => new Set([...p.early, ...p.chapters.flatMap(C.idsOf)]);
  // Videos a new chapter can be written about.
  function free(g, s, taken) {
    return inSubject(g, s).filter((v) => g.vecs.has(v.id) && !taken.has(v.id) && !G.watched(v.watch, v.durationSec) && v.durationSec <= C.LONGEST).map((v) => ({ ...v, vec: G.unpack(g.vecs.get(v.id).v) }));
  }
  // A prepared chapter with the videos that are still there and unwatched.
  const still = (ch, open) => C.trimmed(ch, (id) => open.has(id));
  const copy = (v) => ({ title: v.title, channel: v.channel, sec: v.durationSec, ...(v.parts ? { parts: v.parts } : {}) });

  // ---------- In quiet moments ----------
  // The next piece of work for Sage, or null: (signal) => done.
  async function next(g, sage) {
    if (g.subjects.length && !g.state.page) await setState({ page: true });
    let plants = allPlants(await store.get(null));
    const old = plants.filter((p) => p.removed && Date.now() - p.removed > C.KEEP_REMOVED);
    for (const p of old) await forget(p.id);
    const twins = [];
    for (const p of plants.filter(C.isPlant).sort((a, b) => a.t - b.t)) {
      const s = subjectOf(p, g);
      const first = s && twins.find((x) => x.s === s && G.sameName(x.p.name, p.name));
      if (first) await join(first.p.id, p.id);
      else twins.push({ p, s });
    }
    if (old.length || twins.length < plants.filter(C.isPlant).length) plants = allPlants(await store.get(null));
    // Questions that wait come first: someone asked for those.
    for (const p of plants.filter(C.isAwake)) {
      const s = subjectOf(p, g);
      if (!s) continue;
      const known = used(p);
      for (const ch of p.chapters.filter((c) => c.state === C.WAITING)) {
        const fresh = inSubject(g, s).filter((v) => (v.place.t || 0) > (ch.checkedAt || ch.waitAt) && !known.has(v.id) && !G.watched(v.watch, v.durationSec));
        if (fresh.length) return (signal) => lookFor(p, ch, fresh, sage, signal);
      }
    }
    const seeds = g.subjects.filter((s) => !plants.some((p) => p.t && subjectOf(p, g) === s));
    // Seeds whose subject went away.
    for (const p of plants) if (!p.t && !seeds.some((s) => s.id === p.id)) await store.remove(C.PLANT + p.id);
    const jobs = [
      ...plants.filter(C.isAwake).map((p) => ({ p, s: subjectOf(p, g), want: READY })),
      ...seeds.map((s) => ({ p: plants.find((p) => p.id === s.id) || { id: s.id, s: s.id, name: s.name, t: 0, early: [], chapters: [], next: [] }, s, want: 1 })).sort((a, b) => inSubject(g, b.s).length - inSubject(g, a.s).length),
    ];
    for (const { p, s, want } of jobs) {
      if (!s) continue;
      const open = free(g, s, used(p));
      const ids = new Set(open.map((v) => v.id));
      const good = p.next.map((ch) => still(ch, ids)).filter(Boolean);
      if (good.length >= want) continue;
      const inNext = new Set(good.flatMap(C.idsOf));
      const left = open.filter((v) => !inNext.has(v.id));
      if (left.length < C.FEWEST || left.filter((v) => !((p.tried || {}).ids || []).includes(v.id)).length < (p.tried ? AGAIN_AT : 1)) continue;
      return (signal) => prepare(p, s, left, ids, sage, signal);
    }
    return null;
  }
  async function prepare(p, s, left, open, model, signal) {
    const at = Date.now();
    const pools = (await C.pools(left)).slice(0, POOLS);
    const before = C.growing(p) || p.chapters.filter((c) => c.state === C.DONE).sort((a, b) => a.doneAt - b.doneAt).pop() || null;
    const taken = [...p.chapters, ...p.next].map((c) => c.q);
    const byId = new Map(left.map((v) => [v.id, v]));
    let made = null;
    if (pools.length) await useModel(model);
    for (const ids of pools) {
      const sage = async (q) => q.read(await request("/api/chat", q.body(model), signal));
      made = await C.write(s, ids.map((id) => byId.get(id)), sage, before && before.q, taken);
      if (made) break;
    }
    if (signal.aborted) return;
    if (made) made = { id: `c${Date.now().toString(36)}`, ...made, before: before ? before.id : null, vids: Object.fromEntries(C.idsOf(made).map((id) => [id, copy(byId.get(id))])) };
    await change(p.id, (now) => {
      const was = now || p;
      const have = used(was);
      const next = was.next.map((ch) => still(ch, open)).filter(Boolean);
      if (made && !C.idsOf(made).some((id) => have.has(id))) next.push(made);
      return { ...was, ...(was.t ? {} : { name: s.name }), s: s.id, next, tried: made ? null : { ids: left.map((v) => v.id), t: Date.now() } };
    });
    log({ type: "garden-path", plant: !!p.t, videos: left.length, pools: pools.length, written: !!made, totalMs: Date.now() - at });
  }
  async function lookFor(p, ch, fresh, model, signal) {
    const at = Date.now();
    await useModel(model);
    const found = [];
    for (const v of fresh) {
      const q = C.helps(v, ch.q);
      if (q.read(await request("/api/chat", q.body(model), signal))) found.push(v);
    }
    await change(p.id, (now) => {
      const c = now && now.chapters.find((x) => x.id === ch.id);
      if (!c || c.state !== C.WAITING) return null;
      const done = { ...c, checkedAt: Math.max(...fresh.map((v) => v.place.t)), found: [...new Set([...(c.found || []), ...found.map((v) => v.id)])].slice(0, 3), vids: { ...c.vids, ...Object.fromEntries(found.map((v) => [v.id, copy(v)])) } };
      return { ...now, chapters: now.chapters.map((x) => (x.id === ch.id ? done : x)) };
    });
    log({ type: "garden-waiting", videos: fresh.length, found: found.length, totalMs: Date.now() - at });
  }

  // ---------- For the Garden page ----------
  // Which videos of these chapters you really watched.
  async function seen(chapters) {
    const ids = [...new Set(chapters.flatMap((c) => Object.entries(c.vids).flatMap(([id, v]) => [id, ...(v.parts || [])])))];
    const watch = await store.get(ids.map(L.watchKey));
    const of = (id) => watch[L.watchKey(id)];
    const saw = (id, ch) => {
      const w = of(id);
      const v = ch.vids[id] || {};
      return G.watched(w, (w && w.durationSec) || v.sec) || (ch.rounds || []).some((r) => r.ids.includes(id));
    };
    return { of, saw };
  }
  async function view() {
    const [g, all] = await Promise.all([look(), store.get(null)]);
    const plants = allPlants(all);
    const { of, saw } = await seen(plants.flatMap((p) => [...p.chapters, ...p.next]));
    const video = (ch, id) => {
      const v = ch.vids[id];
      // A series goes on with the part you haven't watched.
      const part = (v.parts || []).findIndex((x) => !G.watched(of(x), (of(x) || {}).durationSec || 0));
      const go = v.parts && part > 0 ? v.parts[part] : id;
      return { id, go, title: v.title, channel: v.channel, sec: v.sec, ...(v.parts ? { part: Math.max(0, part) + 1, of: v.parts.length } : {}), watched: saw(id, ch), started: !!(of(go) && of(go).played > 60) };
    };
    const chapter = (ch, p) => ({
      id: ch.id, q: ch.q, state: ch.state, from: ch.from || null,
      // Sage wrote it for the chapter that came before.
      story: ch.before && ch.before === ch.from ? ch.story : "",
      parts: ch.parts.map((x) => ({ name: x.name, skip: !!x.skip, videos: C.shown(ch, x).map((id) => video(ch, id)) })),
      leaves: C.leavesOf(ch, saw).length,
      rings: (ch.rounds || []).length,
      ...(ch.state === C.GROWING ? { next: C.nextVideo(ch, saw), ripe: C.ripe(ch, saw) } : {}),
      ...(ch.state === C.WAITING ? { found: (ch.found || []).map((id) => video(ch, id)), long: !(ch.found || []).length && Date.now() - ch.waitAt > C.LONG_WAIT, search: `${p.name} ${ch.q}` } : {}),
    });
    const options = (p, s) => {
      const open = new Set(s ? free(g, s, used(p)).map((v) => v.id) : []);
      return p.next.map((ch) => still(ch, open)).filter(Boolean).slice(0, READY).map((ch) => ({ id: ch.id, q: ch.q, videos: C.idsOf(ch).length, parts: ch.parts.map((x) => x.name) }));
    };
    const alive = plants.filter(C.isPlant).sort((a, b) => a.t - b.t);
    const seeds = g.subjects
      .filter((s) => !alive.some((p) => subjectOf(p, g) === s))
      .map((s) => {
        const p = plants.find((x) => x.removed && subjectOf(x, g) === s) || plants.find((x) => x.id === s.id);
        const [first] = p && !p.removed ? options(p, s) : [];
        return { id: p ? p.id : s.id, name: s.name, videos: inSubject(g, s).length, q: first ? first.q : null, before: !!(p && p.removed), ready: !!first || !!(p && p.removed), looked: !!(p && (p.tried || p.next.length)) };
      })
      .sort((a, b) => b.ready - a.ready || b.videos - a.videos);
    return {
      ok: true, most: C.AWAKE, colours: C.COLOURS, awake: alive.filter(C.isAwake).length, seeds,
      plants: alive.map((p) => ({ id: p.id, name: p.name, colour: p.colour, asleep: !!p.asleep, early: p.early.length, chapters: p.chapters.map((c) => chapter(c, p)), next: options(p, subjectOf(p, g)) })),
    };
  }
  // A button on the page. Answers with the garden as it is now.
  async function act(msg) {
    if (!Object.hasOwn(C.ACTS, msg.do) || typeof msg.id !== "string") return { ok: false };
    const g = await look();
    const done = await change(msg.id, async (p) => {
      if (!p) return null;
      const others = allPlants(await store.get(null)).filter((x) => x.id !== p.id);
      const { saw } = await seen(p.chapters);
      const s = subjectOf(p, g);
      const open = new Set(s ? free(g, s, used(p)).map((v) => v.id) : []);
      const fresh = { ...p, next: p.next.map((ch) => still(ch, open)).filter(Boolean) };
      const early = msg.do === "plant" && s ? inSubject(g, s).filter((v) => G.watched(v.watch, v.durationSec)).map((v) => v.id) : [];
      return C.ACTS[msg.do](msg.do === "plant" || msg.do === "pick" ? fresh : p, { ...msg, now: Date.now(), others, saw, early });
    });
    // "Not for me" holds for the whole garden.
    const key = G.PLACE + msg.video;
    if (done && msg.do === "skipVideo") await BYT_GARDENER.check(msg.video, "skip");
    if (done && msg.do === "unskipVideo") {
      const place = (await store.get([key]))[key];
      if (place && place.skip) await store.set({ [key]: { ...place, s: place.skip, skip: undefined } });
    }
    if (done) scheduleReview(5000); // the next chapters can be prepared
    return { ...(await view()), done: !!done };
  }
  const any = async () => ({ any: !!(await store.get({ garden: {} })).garden.page });
  globalThis.BYT_PLANTS = { next, view, act, any };
})();
