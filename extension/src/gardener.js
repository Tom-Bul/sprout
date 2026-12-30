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
    const videos = new Map(items.map((i) => [i.id, { id: i.id, title: i.title, channel: i.channel, durationText: i.durationText, themes: i.verdict.themes || [] }]));
    const subjects = Object.entries(all).filter(([k, s]) => k.startsWith(G.SUBJECT) && s && s.id && s.name).map(([, s]) => s).sort((a, b) => a.t - b.t);
    const known = new Set(subjects.map((s) => s.id));
    const vecs = new Map();
    const places = new Map();
    const core = new Map();
    for (const s of subjects) for (const id of s.core || []) core.set(id, s.id);
    for (const id of videos.keys()) {
      const v = all[G.VEC + id];
      if (v && v.v) vecs.set(id, v.v);
      const p = all[G.PLACE + id];
      if (p && !(p.s && !known.has(p.s))) places.set(id, p);
    }
    const state = { readAt: 0, grouped: 0, refused: [], ...(all.garden || {}) };
    return { videos, subjects, vecs, places, core, state };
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
      await store.set(Object.fromEntries(batch.map((v, n) => [G.VEC + v.id, { v: G.pack(embeddings[n]), t: Date.now() }])));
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

  // The next piece of work, or null: (signal) => done.
  async function next() {
    const g = await look();
    const unread = [...g.videos.values()].filter((v) => !g.vecs.has(v.id));
    if (unread.length >= READ_WHEN || (unread.length && Date.now() - g.state.readAt > READ_AFTER_MS)) return (signal) => read(unread, signal);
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
    return null;
  }

  // Called when the AI has nothing else to do. True when it took a turn.
  async function gardenIdle() {
    if (busy) return true;
    if (Date.now() < restUntil) return false;
    busy = true;
    let work = null;
    try {
      if (!(await smallModel())) return false;
      const quiet = Date.now() - Math.max(lastPlaying, started);
      if (quiet < QUIET_MS) {
        scheduleReview(QUIET_MS - quiet);
        return false;
      }
      work = await next();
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
    await store.set({ [key]: right ? { ...p, right: true } : { ...p, s: null, wrong: p.s } });
    return { ok: true };
  }
  // Numbers only, they go into the saved log too: no titles, no names.
  function totals(g) {
    const places = [...g.places].filter(([id]) => g.videos.has(id)).map(([, p]) => p);
    const placed = places.filter((p) => p.s);
    const right = placed.filter((p) => p.right).length;
    return { model: installed.at ? installed.ok : null, good: g.videos.size, read: g.vecs.size, placed: placed.length, waiting: places.length - placed.length, subjects: g.subjects.length, right, checked: right + places.filter((p) => p.wrong).length };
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
      subjects: g.subjects.map((s) => ({ name: s.name, about: s.about, videos: placed.filter(([, p]) => p.s === s.id).length })),
      check: open.slice(0, CHECK_AT_ONCE).map(([id, p]) => ({ id, title: g.videos.get(id).title, channel: g.videos.get(id).channel, subject: name.get(p.s) })),
    };
  }
  globalThis.BYT_GARDEN_LOG = { check, list, totals: async () => totals(await look()) };
})();
