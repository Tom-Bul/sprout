/* global BYT_GARDEN, F, L, NO_ROOM, REVIEW_REST_MS, REVIEW_TIMING, SAGE_REST_MS, deepQueue, getModel, getReview, lastPlaying, libraryItems, loadedModel:writable, log, pump, reviewInstalled, reviewModelInstalled, running:writable, runningDeep:writable, sageRestsUntil:writable, scheduleReview, store, useModel, waiting */
// Sorts the good videos into the garden's subjects when the AI has nothing
// else to do. Shows nothing yet, except totals on the log page. Tom's Mac has
// little memory to spare (test of 2026-12-30: 4 to 6 GB swapped out), so:
// one model at a time, all of its questions in a row, never while a video
// plays, and it stops at once when the page needs the AI. Without the small
// model it does nothing at all. Loaded after background.js.
(function () {
  const G = BYT_GARDEN;
  const QUIET_MS = REVIEW_TIMING.quiet ?? 15000; // since a video last played
  const READ_AT_ONCE = 32;
  const READ_WHEN = 20; // loading the small model isn't worth it for less,
  const READ_AFTER_MS = 12 * 3600000; // unless they've waited this long
  const VOTES_AT_ONCE = 40;
  const TIMEOUT = 90000;
  const started = Date.now();
  let installed = { ok: false, at: 0 };
  let restUntil = 0;
  let busy = false;

  async function smallModel() {
    if (Date.now() - installed.at < (installed.ok ? 10 * 60000 : 60000)) return installed.ok;
    let ok = false;
    try {
      const res = await fetch(`${F.OLLAMA_URL}/api/tags`);
      const { models } = res.ok ? await res.json() : {};
      ok = (models || []).some((m) => (m.name || m.model) === G.MODEL);
    } catch (e) {
      // Ollama is off
    }
    installed = { ok, at: Date.now() };
    return ok;
  }

  async function request(path, body, signal) {
    const res = await fetch(`${F.OLLAMA_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
    });
    if (!res.ok) throw new Error(`Ollama answered ${res.status} ${(await res.text().catch(() => "")).slice(0, 120)}`);
    return res.json();
  }

  // Everything the sorting knows, read afresh for each batch: marks, new
  // scores and restores in between count at once.
  async function look() {
    const items = (await libraryItems()).filter((i) => i.title && L.isGood(i.verdict) && !L.tender(i));
    const all = await store.get(null);
    const videos = new Map(items.map((i) => [i.id, { id: i.id, title: i.title, channel: i.channel, durationText: i.durationText, durationSec: i.durationSec, themes: i.verdict.themes || [], watch: i.watch, checked: !!(i.verdict.refined || i.verdict.user) }]));
    const subjects = Object.entries(all).filter(([k, s]) => k.startsWith(G.SUBJECT) && s && s.id && s.name).map(([, s]) => s).sort((a, b) => a.t - b.t);
    const known = new Set(subjects.map((s) => s.id));
    const vecs = new Map();
    const reread = new Set();
    const places = new Map();
    const core = new Map();
    for (const s of subjects) for (const id of s.core || []) core.set(id, s.id);
    for (const id of videos.keys()) {
      const v = all[G.VEC + id];
      if (v && v.v) vecs.set(id, v.v);
      if (v && v.v && !v.themes && videos.get(id).themes.length) reread.add(id); // a full check named its themes since
      const p = all[G.PLACE + id];
      if (p && !(p.s && !known.has(p.s))) places.set(id, p);
    }
    const state = { readAt: 0, grouped: 0, refused: [], ...(all.garden || {}) };
    return { videos, subjects, vecs, reread, places, core, state };
  }
  const withSubjects = (subjects) => subjects.map((s) => s.id).join();
  const setState = async (change) => store.set({ garden: { ...((await store.get({ garden: {} })).garden || {}), ...change } });

  // ---------- 1. The small model reads the videos ----------
  async function read(todo, signal) {
    await useModel(G.MODEL);
    const at = Date.now();
    let done = 0;
    for (let i = 0; i < todo.length; i += READ_AT_ONCE) {
      const batch = todo.slice(i, i + READ_AT_ONCE);
      const last = i + READ_AT_ONCE >= todo.length;
      const { embeddings } = await request("/api/embed", { model: G.MODEL, input: batch.map(G.describe), keep_alive: last ? 0 : "1m" }, signal);
      if (!Array.isArray(embeddings) || embeddings.length !== batch.length) throw new Error("the small model's answer couldn't be read");
      await store.set(Object.fromEntries(batch.map((v, n) => [G.VEC + v.id, { v: G.pack(embeddings[n]), themes: v.themes.length > 0, t: Date.now() }])));
      done += batch.length;
    }
    loadedModel = null; // keep_alive 0: gone from memory
    await setState({ readAt: Date.now() });
    log({ type: "garden-read", videos: done, totalMs: Date.now() - at });
  }

  // ---------- 2. Subjects ----------
  const breathe = () => new Promise((r) => setTimeout(r, 0));
  // Groups big enough for a subject, among the videos that have none.
  async function newGroups({ vecs, places, core, state }) {
    const ids = [...vecs.keys()].filter((id) => !core.has(id) && !(places.get(id) || {}).s);
    const found = await G.groups(ids.map((id) => G.unpack(vecs.get(id))), G.ALIKE, breathe);
    // One that Sage couldn't name waits until it has grown by a third.
    const refused = (g) => state.refused.some((r) => g.length < r.n * 1.33 && g.filter((id) => r.ids.includes(id)).length > g.length / 2);
    return found.filter((g) => g.length >= G.ENOUGH).map((g) => g.map((i) => ids[i])).filter((g) => !refused(g));
  }
  async function nameOne(group, { videos, subjects, state }, model, signal) {
    const at = Date.now();
    await useModel(model);
    const inside = new Set(group);
    const sage = async (q) => q.read(await request("/api/chat", q.body(model), signal));
    const name = await G.nameGroup(group.map((id) => videos.get(id)), [...videos.values()].filter((v) => !inside.has(v.id)), subjects.map((s) => s.name), sage);
    if (name) {
      const id = `s${Date.now().toString(36)}`;
      await store.set({ [G.SUBJECT + id]: { id, ...name, core: group, t: Date.now() } });
    } else await setState({ refused: [...state.refused, { ids: group, n: group.length }].slice(-20) });
    log({ type: "garden-subject", videos: group.length, named: !!name, totalMs: Date.now() - at });
  }

  // ---------- 3. Which subject a video belongs to ----------
  // First the videos most like it, which costs nothing, then Scout where they
  // agree on a subject, then Sage where Scout says the same.
  async function toVote({ vecs, subjects, places, core }) {
    if (!subjects.length) return { scout: [], sage: [] };
    const now = withSubjects(subjects);
    const all = [...vecs].map(([id, v]) => ({ id, vec: G.unpack(v), s: (places.get(id) || {}).s || core.get(id) || G.NONE }));
    const scout = [];
    const sage = [];
    let n = 0;
    for (const o of all) {
      const p = places.get(o.id);
      if (p && p.s) continue;
      const near = G.nearest(o.vec, all.filter((x) => x !== o));
      if (p && p.wrong === near) continue; // you said so
      if (++n % 40 === 0) await breathe();
      if (near === G.NONE) continue;
      if (!p || p.with !== now || p.near !== near) scout.push({ id: o.id, near });
      else if (p.scout === near && p.sage === undefined) sage.push({ id: o.id, near });
    }
    sage.sort((a, b) => (a.near < b.near ? -1 : a.near > b.near ? 1 : 0)); // the same question in a row is read once
    return { scout, sage };
  }
  async function vote(todo, who, model, { videos, subjects, places }, signal) {
    const at = Date.now();
    await useModel(model);
    const now = withSubjects(subjects);
    let placed = 0;
    for (const { id, near } of todo.slice(0, VOTES_AT_ONCE)) {
      const q = who === "scout" ? G.which(videos.get(id), subjects) : G.fits(videos.get(id), subjects.find((s) => s.id === near));
      const said = q.read(await request("/api/chat", q.body(model), signal));
      const p = who === "scout" ? { ...(places.get(id) || {}).wrong ? { wrong: places.get(id).wrong } : {}, with: now, near, scout: said } : { ...places.get(id), sage: said };
      if (who === "sage" && said === near) placed++;
      await store.set({ [G.PLACE + id]: { ...p, s: p.sage === near && p.scout === near ? near : null, t: Date.now() } });
    }
    log({ type: "garden-sort", model, videos: Math.min(todo.length, VOTES_AT_ONCE), ...(who === "sage" ? { placed } : {}), totalMs: Date.now() - at });
  }

  // ---------- 4. Chapters and buds ----------
  const inSubject = ({ videos, places }, s) => [...places].filter(([id, p]) => p.s === s.id && videos.has(id)).map(([id, p]) => ({ ...videos.get(id), ch: p.ch || null, place: p }));
  const saveSubject = async (id, change) => {
    const key = G.SUBJECT + id;
    const s = (await store.get([key]))[key];
    if (s) await store.set({ [key]: { ...s, ...change } });
  };
  const grown = (n, before) => before === undefined || n >= before * 1.33;
  const CHAPTERS_FROM = 8; // videos on a plant
  async function writeChapters(s, own, model, signal) {
    const at = Date.now();
    await useModel(model);
    const q = G.chaptersRequest(s, own);
    const chapters = q.read(await request("/api/chat", q.body(model), signal));
    await saveSubject(s.id, chapters ? { chapters } : { chaptersTried: own.length });
    log({ type: "garden-chapters", videos: own.length, written: !!chapters, totalMs: Date.now() - at });
  }
  // Scout and Sage get the same question. When they differ the video waits
  // on the plant: ch stays null.
  async function voteChapter(todo, who, model, signal) {
    const at = Date.now();
    await useModel(model);
    let placed = 0;
    for (const { v, s } of todo.slice(0, VOTES_AT_ONCE)) {
      const q = G.chapterOf(v, s);
      const said = q.read(await request("/api/chat", q.body(model), signal)) || G.NONE;
      const key = G.PLACE + v.id;
      const p = (await store.get([key]))[key];
      if (!p || p.s !== s.id) continue; // you said "Wrong" meanwhile
      const ch = who === "sage" && said === p.chScout ? said : null;
      if (ch) placed++;
      await store.set({ [key]: { ...p, ...(who === "scout" ? { chScout: said } : { chSage: said }), ch } });
    }
    log({ type: "garden-chapter-sort", model, videos: Math.min(todo.length, VOTES_AT_ONCE), ...(who === "sage" ? { placed } : {}), totalMs: Date.now() - at });
  }
  // Groups inside a subject that aren't a bud yet and weren't refused.
  const BUDS_IN_CHAPTER = 3;
  const mostly = (ids, others) => ids.filter((id) => others.includes(id)).length > ids.length / 2;
  function newBuds(s, own, vecs) {
    const videos = own.filter((v) => vecs.has(v.id)).map((v) => ({ ...v, vec: G.unpack(vecs.get(v.id)) }));
    const before = [...(s.buds || []).map((b) => b.ids), ...(s.budsRefused || [])];
    return G.budGroups(videos).map((g) => g.map((i) => videos[i].id)).filter((ids) => !before.some((b) => mostly(ids, b)));
  }
  async function nameBud(s, own, ids, model, signal) {
    const at = Date.now();
    await useModel(model);
    const sage = async (q) => q.read(await request("/api/chat", q.body(model), signal));
    const buds = s.buds || [];
    const name = await G.nameGroup(own.filter((v) => ids.includes(v.id)), own.filter((v) => !ids.includes(v.id)), [s.name, ...buds.map((b) => b.name)], sage, s.name);
    // The chapter most of its videos are in.
    const count = {};
    for (const v of own) if (ids.includes(v.id) && v.ch) count[v.ch] = (count[v.ch] || 0) + 1;
    const ch = (Object.entries(count).sort((a, b) => b[1] - a[1])[0] || [null])[0];
    const room = buds.filter((b) => b.ch === ch).length < BUDS_IN_CHAPTER;
    await saveSubject(s.id, name && room ? { buds: [...buds, { id: `b${Date.now().toString(36)}`, ...name, ids, ch }] } : { budsRefused: [...(s.budsRefused || []), ids].slice(-20) });
    log({ type: "garden-bud", videos: ids.length, named: !!name, totalMs: Date.now() - at });
  }
  async function nextInside(g, scout, sage) {
    const plants = g.subjects.map((s) => ({ s, own: inSubject(g, s) }));
    const bare = plants.find(({ s, own }) => !s.chapters && own.length >= CHAPTERS_FROM && grown(own.length, s.chaptersTried));
    if (bare) return (signal) => writeChapters(bare.s, bare.own, sage, signal);
    const open = plants.filter(({ s }) => s.chapters).flatMap(({ s, own }) => own.map((v) => ({ v, s })));
    const forScout = open.filter(({ v }) => v.place.chScout === undefined);
    if (forScout.length) return (signal) => voteChapter(forScout, "scout", scout, signal);
    const forSage = open.filter(({ v }) => v.place.chSage === undefined && v.place.chScout !== G.NONE);
    if (forSage.length) return (signal) => voteChapter(forSage, "sage", sage, signal);
    for (const { s, own } of plants) {
      if (own.length < G.BUD.videos * 2 || own.length < (s.budsAt || 0) + G.BUD.videos) continue;
      const [ids] = newBuds(s, own, g.vecs);
      if (ids) return (signal) => nameBud(s, own, ids, sage, signal);
      await saveSubject(s.id, { budsAt: own.length });
    }
    return null;
  }

  // ---------- 5. Which videos a full check should take first ----------
  // Tom, 2026-12-30: the garden's videos first, the main plants before the
  // rest, and none for a plant that has enough unopened ones. For videos
  // without a full check yet: { <video>: how much its plant wants it }.
  let wants = { key: null, map: new Map() };
  async function wanted() {
    if (!(await smallModel()) || !(await getReview()).on) return new Map();
    const g = await look();
    if (!g.subjects.length) return new Map();
    const key = [withSubjects(g.subjects), g.vecs.size, [...g.places.values()].filter((p) => p.ch).length, [...g.videos.values()].filter((v) => v.checked).length, Math.floor(Date.now() / 600000)].join("|");
    if (wants.key === key) return wants.map;
    const need = G.hungry(g.subjects, Object.fromEntries(g.subjects.map((s) => [s.id, inSubject(g, s)])));
    const all = [...g.vecs].map(([id, v]) => ({ id, vec: G.unpack(v), s: (g.places.get(id) || {}).s || g.core.get(id) || G.NONE }));
    const map = new Map();
    let n = 0;
    for (const o of all) {
      if (g.videos.get(o.id).checked) continue;
      const p = g.places.get(o.id);
      const s = (p && p.s) || G.nearest(o.vec, all.filter((x) => x !== o));
      if (need[s] && !(p && p.wrong === s)) map.set(o.id, need[s]);
      if (++n % 40 === 0) await breathe();
    }
    wants = { key, map };
    return map;
  }
  globalThis.BYT_GARDEN_WANTS = () => wanted().catch(() => new Map());

  // The next piece of work, or null: (signal) => done.
  async function next(readOnly) {
    const g = await look();
    const unread = [...g.videos.values()].filter((v) => !g.vecs.has(v.id) || g.reread.has(v.id));
    if (unread.length >= READ_WHEN || (unread.length && Date.now() - g.state.readAt > READ_AFTER_MS)) return (signal) => read(unread, signal);
    if (readOnly) return null;
    const review = await getReview();
    const scout = await getModel();
    if (!review.on || review.model === scout || Date.now() < sageRestsUntil || !(await reviewModelInstalled(review.model))) return null;
    const sage = reviewInstalled.name || review.model;
    const todo = await toVote(g);
    if (todo.scout.length) return (signal) => vote(todo.scout, "scout", scout, g, signal);
    if (todo.sage.length) return (signal) => vote(todo.sage, "sage", sage, g, signal);
    // Everything known is sorted: is there a new subject in what's left?
    if (g.subjects.length < G.MOST && g.vecs.size !== g.state.grouped) {
      const [group] = await newGroups(g);
      if (group) return (signal) => nameOne(group, g, sage, signal);
      await setState({ grouped: g.vecs.size });
    }
    return nextInside(g, scout, sage);
  }

  // Called when the AI has nothing else to do, and with readOnly before Sage's
  // closer looks: they can only start with the garden's videos once the small
  // model has read them. True when it took a turn.
  async function gardenIdle(readOnly = false) {
    if (busy) return !readOnly;
    if (Date.now() < restUntil) return false;
    busy = true;
    let work = null;
    try {
      if (!(await smallModel())) return false;
      const quiet = Date.now() - Math.max(lastPlaying, started);
      if (quiet < QUIET_MS) {
        if (!readOnly) scheduleReview(QUIET_MS - quiet);
        return false;
      }
      work = await next(readOnly);
    } catch (e) {
      restUntil = Date.now() + 10 * 60000;
      log({ type: "error", kind: "garden", error: String(e.message || e) });
    } finally {
      busy = false;
    }
    if (!work) return false;
    if (running || waiting.length || deepQueue.size) {
      pump();
      return true;
    }
    running = true;
    const abort = new AbortController();
    runningDeep = { abort, item: null };
    try {
      await work(abort.signal);
    } catch (e) {
      if (!abort.signal.aborted) {
        const error = String(e.message || e);
        restUntil = Date.now() + 10 * 60000;
        if (NO_ROOM.test(error)) sageRestsUntil = Date.now() + SAGE_REST_MS;
        log({ type: "error", kind: "garden", error });
      }
    } finally {
      runningDeep = null;
      running = false;
      if (waiting.length || deepQueue.size) pump();
      else scheduleReview(REVIEW_REST_MS);
    }
    return true;
  }
  globalThis.BYT_GARDEN_IDLE = gardenIdle;

  // ---------- For the log page ----------
  // Your own word on a placed video: right, or it goes back to waiting and
  // isn't put there again.
  async function check(id, right) {
    const key = G.PLACE + id;
    const p = (await store.get([key]))[key];
    if (!p || !p.s) return { ok: false };
    await store.set({ [key]: right ? { ...p, right: true } : { near: p.near, with: p.with, s: null, wrong: p.s } });
    return { ok: true };
  }
  // Numbers only, they go into the saved log too: no titles, no names.
  function totals(g) {
    const places = [...g.places].filter(([id]) => g.videos.has(id)).map(([, p]) => p);
    const placed = places.filter((p) => p.s);
    const right = placed.filter((p) => p.right).length;
    return { model: installed.at ? installed.ok : null, good: g.videos.size, read: g.vecs.size, placed: placed.length, waiting: places.length - placed.length, subjects: g.subjects.length, inChapters: placed.filter((p) => p.ch).length, buds: g.subjects.reduce((n, s) => n + (s.buds || []).length, 0), right, checked: right + places.filter((p) => p.wrong).length };
  }
  const CHECK_AT_ONCE = 10;
  // With names and titles, for the page itself.
  async function list() {
    const g = await look();
    const placed = [...g.places].filter(([id, p]) => p.s && g.videos.has(id));
    const name = new Map(g.subjects.map((s) => [s.id, s.name]));
    // Not the newest: those are often from one subject. By id is as good as by chance.
    const open = placed.filter(([, p]) => !p.right).sort(([a], [b]) => (a < b ? -1 : 1));
    return {
      subjects: g.subjects.map((s) => ({ name: s.name, about: s.about, videos: placed.filter(([, p]) => p.s === s.id).length, chapters: (s.chapters || []).map((c) => ({ q: c.q, videos: placed.filter(([, p]) => p.s === s.id && p.ch === c.id).length, buds: (s.buds || []).filter((b) => b.ch === c.id).map((b) => b.name) })), buds: (s.buds || []).filter((b) => !b.ch).map((b) => b.name) })),
      check: open.slice(0, CHECK_AT_ONCE).map(([id, p]) => ({ id, title: g.videos.get(id).title, channel: g.videos.get(id).channel, subject: name.get(p.s), chapter: ((g.subjects.find((s) => s.id === p.s).chapters || []).find((c) => c.id === p.ch) || {}).q || null })),
    };
  }
  globalThis.BYT_GARDEN_LOG = { check, list, totals: async () => totals(await look()) };
})();
