/* global BYT_GARDEN, BYT_PLANTS, F, L, NO_ROOM, REVIEW_REST_MS, REVIEW_TIMING, SAGE_REST_MS, deepQueue, getModel, getReview, lastPlaying, libraryItems, loadedModel:writable, log, pump, reviewInstalled, reviewModelInstalled, reviewSkip, running:writable, runningDeep:writable, sageRestsUntil:writable, scheduleReview, store, useModel, waiting, wantsDeep, wantsReview, memory */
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
  let stop = null; // ends the piece of work that's running

  async function smallModel() {
    if (Date.now() - installed.at < (installed.ok ? 10 * 60000 : 60000)) return installed.ok;
    let ok = false;
    try {
      const res = await fetch(`${F.OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(5000) });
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

  // A damaged record (a full disk, a file edited by hand) loses its broken
  // part, and that part is made again.
  const listOf = (x, ok) => (Array.isArray(x) ? x.filter(ok) : []);
  const isId = (x) => typeof x === "string";
  const isIds = (x) => Array.isArray(x) && x.every(isId);
  const named = (x) => !!x && isId(x.id) && isId(x.name);
  function whole(s) {
    const chapters = listOf(s.chapters, (c) => c && isId(c.id) && isId(c.q));
    return { ...s, core: listOf(s.core, isId), chapters: chapters.length ? chapters : undefined, buds: listOf(s.buds, (b) => named(b) && isIds(b.ids)), budsRefused: listOf(s.budsRefused, isIds) };
  }

  // A place in a subject that goes, moved to the one that stays, with your
  // answers. The chapters aren't the same ones, so those are asked again.
  function moveIn(p, kept) {
    if (!p || !["s", "near", "wrong", "was", "skip"].some((x) => kept.has(p[x]))) return p;
    const { ch, chScout, chSage, ...rest } = p;
    const out = kept.has(p.s) ? rest : { ...p };
    for (const x of ["s", "near", "scout", "sage", "wrong", "was", "skip"]) if (kept.has(p[x])) out[x] = kept.get(p[x]);
    // Wrong in one, then put under the other: your last word counts.
    if (out.s && out.s === out.wrong) {
      if (out.right) delete out.wrong;
      else out.s = null;
    }
    if (Array.isArray(p.not)) out.not = p.not.map((x) => kept.get(x) || x);
    return out;
  }

  // Everything the sorting knows, read afresh for each batch: marks, new
  // scores and restores in between count at once.
  const lengthOf = (i) => i.durationSec || (i.watch && i.watch.durationSec) || L.seconds(i.durationText) || 0;
  async function look() {
    const good = (await libraryItems()).filter((i) => i.title && L.isGood(i.verdict) && !L.tender(i) && G.isLong(lengthOf(i)));
    const all = await store.get(null);
    // A series is one thing on a plant: its first part stands for it, and the
    // others follow one by one. Later parts without the first one stay off.
    const { whole: runs, off } = G.series(good);
    for (const run of runs.values()) for (const id of run.slice(1)) off.add(id);
    const items = good.filter((i) => !off.has(i.id) && !(all[G.PLACE + i.id] || {}).skip);
    const videos = new Map(items.map((i) => [i.id, { id: i.id, title: i.title, channel: i.channel, durationText: i.durationText, durationSec: lengthOf(i), themes: i.verdict.themes || [], watch: i.watch, checked: !!(i.verdict.refined || i.verdict.user) }]));
    const byId = new Map(good.map((i) => [i.id, i]));
    for (const [id, run] of runs) {
      const v = videos.get(id);
      if (!v) continue;
      // The part that's next: whether the plant has enough depends on that one.
      const next = byId.get(run.find((x) => !G.watched(byId.get(x).watch, lengthOf(byId.get(x)))) || run[run.length - 1]);
      Object.assign(v, { parts: run, next: next.id, watch: next.watch, durationSec: lengthOf(next) });
    }
    // A backup restored into a sorted library can bring a subject that's here
    // already: the older one stays, and takes over the other's videos.
    const subjects = [];
    const kept = new Map(); // <subject that goes>: the one that stays
    for (const s of Object.entries(all).filter(([k, s]) => k.startsWith(G.SUBJECT) && named(s)).map(([, s]) => whole(s)).sort((a, b) => a.t - b.t)) {
      const twin = subjects.find((o) => G.sameName(o.name, s.name));
      if (twin) kept.set(s.id, twin.id);
      else subjects.push(s);
    }
    const known = new Map(subjects.map((s) => [s.id, s]));
    // A backup from before a subject got its new name brings back places under
    // the old one: nobody asked about the new name yet.
    const outdated = (p) => {
      const s = p && known.get(p.s);
      return !!s && !!s.renamed && String(p.with).split(",").some((t) => t.split("~")[0] === s.id && t !== token(s));
    };
    const old = [];
    const vecs = new Map();
    const reread = new Set();
    const places = new Map();
    const core = new Map();
    for (const s of subjects) for (const id of s.core) core.set(id, s.id);
    for (const id of videos.keys()) {
      const v = all[G.VEC + id];
      if (v && isId(v.v)) vecs.set(id, v);
      if (v && isId(v.v) && !v.themes && videos.get(id).themes.length) reread.add(id); // a full check named its themes since
      if (outdated(all[G.PLACE + id])) {
        old.push(G.PLACE + id);
        continue;
      }
      const p = moveIn(all[G.PLACE + id], kept);
      if (p && typeof p === "object" && !(p.s && !known.has(p.s))) places.set(id, Array.isArray(p.not || []) ? p : { ...p, not: [] });
    }
    // A video the subject was named after, but that turned out not to be about
    // it, doesn't pull others in, and may be in a new group.
    for (const [id, s] of core) {
      const p = places.get(id);
      if (p && !p.s && (p.wrong === s || (p.not || []).includes(s))) core.delete(id);
    }
    // What you said about videos that aren't in the garden any more, short ones
    // for example, still counts for how often the sorting was right.
    const gone = { right: 0, checked: 0 };
    for (const [k, p] of Object.entries(all)) {
      if (!k.startsWith(G.PLACE) || !p || videos.has(k.slice(G.PLACE.length))) continue;
      if (p.s && p.right) gone.right++;
      if ((p.s && p.right) || p.wrong) gone.checked++;
    }
    const state = { readAt: 0, grouped: 0, refused: [], ...(all.garden || {}) };
    state.refused = listOf(state.refused, (r) => r && isIds(r.ids) && r.n > 0);
    // Lists of videos that aren't in the sorting now: they'd be out of date
    // once such a video is back.
    const away = Object.keys(all).filter((k) => k.startsWith(G.VEC) && all[k] && all[k].near && !vecs.has(k.slice(G.VEC.length)));
    return { videos, subjects, vecs, reread, places, core, state, away, kept, old, gone };
  }

  // The same, with near: what each video's five nearest belong to. Those five
  // are kept with its numbers (gv:<video>.near), or comparing all videos with
  // each other would take many seconds each time. One at a time.
  let comparing = Promise.resolve();
  function lookNear() {
    const mine = comparing.then(async () => {
      const g = await look();
      if (g.old.length) await store.remove(g.old);
      if (g.kept.size) {
        const keys = [...g.places.keys()].map((id) => G.PLACE + id);
        const moved = Object.entries(await store.get(keys)).map(([k, p]) => [k, p, moveIn(p, g.kept)]).filter(([, p, to]) => p !== to);
        if (moved.length) await store.set(Object.fromEntries(moved.map(([k, , to]) => [k, to])));
      }
      const near = new Map();
      for (const [id, v] of g.vecs) if (Array.isArray(v.near) && v.near.every((n) => Array.isArray(n) && isId(n[0]) && Number.isFinite(n[1]))) near.set(id, v.near.map((n) => [...n]));
      const changed = await G.nearLists([...g.vecs.keys()], near, (id) => G.unpack(g.vecs.get(id).v), breathe);
      const keys = [...[...changed].map((id) => G.VEC + id), ...g.away];
      if (keys.length) {
        const now = await store.get(keys);
        const out = {};
        for (const [k, v] of Object.entries(now)) {
          const id = k.slice(G.VEC.length);
          if (!v) continue; // forgotten meanwhile
          if (!changed.has(id)) out[k] = { ...v, near: undefined };
          else if (v.t === g.vecs.get(id).t) out[k] = { ...v, near: near.get(id) }; // or read again meanwhile
        }
        await store.set(out);
      }
      const label = (id) => (g.places.get(id) || {}).s || g.core.get(id) || G.NONE;
      // One a subject was named after belongs there, until it turns out not to.
      g.near = (id) => g.core.get(id) || G.agreed(near.get(id).map(([o]) => label(o)));
      return g;
    });
    comparing = mine.catch(() => {});
    return mine;
  }
  // Changes when a subject comes, goes or gets another name.
  const token = (s) => s.id + (s.renamed ? `~${s.renamed}` : "");
  const withSubjects = (subjects) => subjects.map(token).join();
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
    const found = await G.groups(ids.map((id) => G.unpack(vecs.get(id).v)), G.ALIKE, breathe);
    // One that Sage couldn't name waits until it has grown by a third.
    // One that joined a subject leaves behind what isn't about it: a part that's
    // clearly smaller is another group.
    const refused = (g) => state.refused.some((r) => g.length < r.n * 1.33 && !(r.joined && g.length < r.n * 0.75) && g.filter((id) => r.ids.includes(id)).length > g.length / 2);
    return found.filter((g) => g.length >= G.ENOUGH).map((g) => g.map((i) => ids[i])).filter((g) => !refused(g));
  }
  // old: a subject that was named the way it was done before (until 0.42,
  // "ancient cultures and texts"). It gets a new name, or joins another one.
  async function nameOne(group, { videos, subjects, state }, model, signal, old = null) {
    const at = Date.now();
    await useModel(model);
    const sage = async (q) => q.read(await request("/api/chat", q.body(model), signal));
    // What's left of one that an old backup brought back is too little for a
    // subject: its videos are asked about the others.
    const name = group.length >= (old ? CHAPTERS_FROM : 1) ? await G.shelf(group.map((id) => videos.get(id)), sage) : null;
    if (signal.aborted) return;
    const same = name && subjects.find((s) => s !== old && s.v === G.NAMING && G.sameName(s.name, name.name));
    const kept = old && name && G.sameName(old.name, name.name);
    const refuse = (more) => setState({ refused: [...state.refused, { ids: group, n: group.length, ...more }].slice(-20) });
    if (kept) await saveSubject(old.id, { v: G.NAMING });
    else {
      if (old) await askAgain(old.id, same ? same.id : name ? old.id : null);
      if (same) {
        await saveSubject(same.id, { core: [...new Set([...same.core, ...group])] });
        await refuse({ joined: true });
      } else if (name) {
        const id = old ? old.id : `s${Date.now().toString(36)}`;
        await store.set({ [G.SUBJECT + id]: { id, ...name, core: group, t: old ? old.t : Date.now(), v: G.NAMING, ...(old ? { renamed: (old.renamed || 0) + 1 } : {}) } });
      } else if (group.length) await refuse();
      if (old && (same || !name)) await store.remove(G.SUBJECT + old.id);
    }
    log({ type: "garden-subject", videos: group.length, named: !!name, ...(same ? { joined: true } : {}), ...(old ? { again: true } : {}), totalMs: Date.now() - at });
  }
  // Subjects whose names now mean the same shelf become one (Literature and
  // Science Fiction: Stories). Nothing is asked again and your answers stay.
  // Only the chapters are written anew.
  const outgrown = (s) => s.v === G.NAMING && !!G.onShelf(s.name) && !G.sameName(G.onShelf(s.name).name, s.name);
  async function joinShelves() {
    const all = await store.get(null);
    const subjects = Object.entries(all).filter(([k, s]) => k.startsWith(G.SUBJECT) && named(s)).map(([, s]) => whole(s)).sort((a, b) => a.t - b.t);
    const out = {};
    const kept = new Map();
    for (const name of new Set(subjects.filter(outgrown).map((s) => G.onShelf(s.name).name))) {
      const same = subjects.filter((s) => s.v === G.NAMING && G.onShelf(s.name) && G.onShelf(s.name).name === name);
      const [{ id, t, v, renamed }] = same;
      for (const s of same) kept.set(s.id, id);
      out[G.SUBJECT + id] = { id, name, about: G.onShelf(name).about, core: [...new Set(same.flatMap((s) => s.core))], t, v, ...(renamed ? { renamed } : {}) };
    }
    // with: "": who was asked under which names doesn't matter any more.
    for (const [k, p] of Object.entries(all)) if (k.startsWith(G.PLACE) && p && moveIn(p, kept) !== p) out[k] = { ...moveIn(p, kept), with: "" };
    await store.set(out);
    await store.remove([...kept].filter(([from, to]) => from !== to).map(([from]) => G.SUBJECT + from));
    log({ type: "garden-join", subjects: kept.size });
  }
  // The videos of a subject whose name changed are asked about again. "Right"
  // stays when a video ends up there again. "Wrong" and "Not sure" were about
  // the old name. How often it was right until then is still counted.
  async function askAgain(from, to) {
    const all = await store.get(null);
    const out = {};
    const gone = [];
    const answers = { right: 0, checked: 0 };
    for (const [k, p] of Object.entries(all)) {
      if (!k.startsWith(G.PLACE) || !p || (p.s !== from && p.wrong !== from && p.near !== from)) continue;
      const right = p.s === from && p.right;
      if (right) answers.right++;
      if (right || p.wrong === from) answers.checked++;
      if (p.skip) continue; // "Not for me" is about the video
      if (right && to) out[k] = { was: to };
      else gone.push(k);
    }
    const { garden = {} } = await store.get({ garden: {} });
    const before = garden.before || { right: 0, checked: 0 };
    await setState({ grouped: 0, before: { right: before.right + answers.right, checked: before.checked + answers.checked } });
    if (Object.keys(out).length) await store.set(out);
    if (gone.length) await store.remove(gone);
  }

  // ---------- 3. Which subject a video belongs to ----------
  // First the videos most like it, which costs nothing, then Scout where they
  // agree on a subject, then Sage where Scout says the same.
  function toVote({ vecs, subjects, places, near: nearOf }) {
    if (!subjects.length) return { scout: [], sage: [] };
    const now = withSubjects(subjects);
    const scout = [];
    const sage = [];
    for (const id of vecs.keys()) {
      const p = places.get(id);
      if (p && p.s) {
        // Placed before Sage was asked what kind of video it is: a second look,
        // unless you said "Right".
        if (p.kind === undefined && !p.right) sage.push({ id, near: p.s, again: true });
        continue;
      }
      const near = nearOf(id);
      if (near === G.NONE) continue;
      if (p && p.wrong === near) continue; // you said so
      // Asked before. Without this a video between two subjects would be asked
      // about one, then the other, for ever.
      if (p && p.with === now && (p.not || []).includes(near)) continue;
      if (!p || p.with !== now || p.near !== near) scout.push({ id, near });
      else if (p.scout === near && p.sage === undefined) sage.push({ id, near });
    }
    sage.sort((a, b) => (a.near < b.near ? -1 : a.near > b.near ? 1 : 0)); // the same question in a row is read once
    return { scout, sage };
  }
  // What you said about a video, kept when it's asked about again.
  const own = (p) => ({ ...(p && p.wrong ? { wrong: p.wrong, kind: p.kind } : {}), ...(p && p.was ? { was: p.was } : {}) });
  async function vote(todo, who, model, { videos, subjects, places }, signal) {
    const at = Date.now();
    await useModel(model);
    const now = withSubjects(subjects);
    let placed = 0;
    for (const { id, near, again } of todo.slice(0, VOTES_AT_ONCE)) {
      const subject = subjects.find((s) => s.id === near);
      const q = who === "scout" ? G.which(videos.get(id), subjects) : G.fits(videos.get(id), subject);
      let said = q.read(await request("/api/chat", q.body(model), signal));
      let kind;
      if (who === "sage" && said === near) {
        const k = G.kindOf(videos.get(id));
        kind = k.read(await request("/api/chat", k.body(model), signal));
        if (!G.welcome(kind, subject)) said = G.NONE;
      }
      if (again) {
        const key = G.PLACE + id;
        const p = (await store.get([key]))[key];
        if (!p || p.s !== near || p.right) continue; // you answered meanwhile
        if (said === near) await store.set({ [key]: { ...p, kind } });
        else await store.set({ [key]: { ...own(p), with: now, near, scout: p.scout, sage: said, kind, not: [near], s: null, t: Date.now() } });
        if (said === near) placed++;
        continue;
      }
      const p = who === "scout" ? { ...own(places.get(id)), not: ((places.get(id) || {}).with === now && places.get(id).not) || [], with: now, near, scout: said } : { ...places.get(id), sage: said, kind };
      const s = p.sage === near && p.scout === near ? near : null;
      if (!s && (p.sage !== undefined || p.scout !== near)) p.not = [...(p.not || []), near];
      if (s) placed++;
      if (s && p.was === s) p.right = true;
      if (s) delete p.was, delete p.not;
      await store.set({ [G.PLACE + id]: { ...p, s, t: Date.now() } });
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
    const videos = own.filter((v) => vecs.has(v.id)).map((v) => ({ ...v, vec: G.unpack(vecs.get(v.id).v) }));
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
    // Your plants and the seeds' first chapters (plants.js).
    const path = globalThis.BYT_PLANTS && (await BYT_PLANTS.next(g, sage));
    if (path) return path;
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
  // Those Sage or a full check will still take. The others (blocked by a rule,
  // failed) would keep the rest of the videos waiting for ever.
  const open = (id) => !reviewSkip.has(id) && (wantsReview(memory.get(id)) || wantsDeep(memory.get(id)));
  let wants = { key: null, map: new Map() };
  async function wanted() {
    const review = await getReview();
    if (!review.on || !(await smallModel()) || !(await reviewModelInstalled(review.model))) return new Map();
    const g = await lookNear();
    if (!g.subjects.length) return new Map();
    const key = [withSubjects(g.subjects), g.vecs.size, [...g.places.values()].filter((p) => p.ch).length, [...g.videos.values()].filter((v) => v.checked || !open(v.id)).length, Math.floor(Date.now() / 600000)].join("|");
    if (wants.key === key) return wants.map;
    const need = G.hungry(g.subjects, Object.fromEntries(g.subjects.map((s) => [s.id, inSubject(g, s)])));
    const map = new Map();
    for (const id of g.vecs.keys()) {
      if (g.videos.get(id).checked || !open(id)) continue;
      const p = g.places.get(id);
      const s = (p && p.s) || g.near(id);
      if (need[s] && !(p && p.wrong === s)) map.set(id, need[s]);
    }
    wants = { key, map };
    return map;
  }
  globalThis.BYT_GARDEN_WANTS = () => wanted().catch(() => new Map());

  // The next piece of work, or null: (signal) => done.
  async function next(readOnly) {
    const g = await (readOnly ? look() : lookNear());
    const unread = [...g.videos.values()].filter((v) => !g.vecs.has(v.id) || g.reread.has(v.id));
    if (unread.length >= READ_WHEN || (unread.length && Date.now() - g.state.readAt > READ_AFTER_MS)) return (signal) => read(unread, signal);
    if (readOnly) return null;
    const review = await getReview();
    const scout = await getModel();
    if (!review.on || review.model === scout || Date.now() < sageRestsUntil || !(await reviewModelInstalled(review.model))) return null;
    const sage = reviewInstalled.name || review.model;
    if (g.subjects.some(outgrown)) return joinShelves;
    const old = g.subjects.find((s) => s.v !== G.NAMING);
    if (old) {
      // Groups that got no name the way it was done before may get one now.
      if (g.state.naming !== G.NAMING) await setState({ naming: G.NAMING, refused: (g.state.refused = []) });
      const group = [...g.vecs.keys()].filter((id) => ((g.places.get(id) || {}).s || g.core.get(id)) === old.id);
      return (signal) => nameOne(group, g, sage, signal, old);
    }
    const todo = toVote(g);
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
    const asked = Date.now();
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
    if (lastPlaying > asked) {
      if (!readOnly) scheduleReview(QUIET_MS); // a video started meanwhile
      return false;
    }
    if (running || waiting.length || deepQueue.size) {
      pump();
      return true;
    }
    running = true;
    const abort = new AbortController();
    runningDeep = { abort, item: null };
    stop = () => abort.abort();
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
      stop = null;
      runningDeep = null;
      running = false;
      if (waiting.length || deepQueue.size) pump();
      else scheduleReview(REVIEW_REST_MS);
    }
    return true;
  }
  globalThis.BYT_GARDEN_IDLE = gardenIdle;
  // A video started playing: what's done so far is saved, the rest waits.
  globalThis.BYT_GARDEN_STOP = () => stop && stop();

  // ---------- For the log page ----------
  // Your own word on a placed video: right, not for me, or it goes back to waiting and
  // isn't put there again. Not sure: it stays, and you aren't asked again.
  async function check(id, answer) {
    const key = G.PLACE + id;
    const p = (await store.get([key]))[key];
    if (!p || !p.s || !["right", "wrong", "unsure", "skip"].includes(answer)) return { ok: false };
    // "Not for me" says nothing about the sorting: the video just stays off.
    if (answer === "skip") await store.set({ [key]: { ...p, s: null, ch: null, skip: p.s } });
    else await store.set({ [key]: answer !== "wrong" ? { ...p, [answer]: true } : { near: p.near, with: p.with, kind: p.kind, s: null, wrong: p.s } });
    return { ok: true };
  }
  // Your answers about videos placed since Sage is asked for the kind.
  const answered = (g) => [...g.places.values()].filter((p) => p.kind !== undefined && (p.right || p.wrong || p.unsure));
  // Numbers only, they go into the saved log too: no titles, no names.
  function totals(g) {
    const places = [...g.places].filter(([id]) => g.videos.has(id)).map(([, p]) => p);
    const placed = places.filter((p) => p.s);
    const right = placed.filter((p) => p.right).length + g.gone.right;
    const since = answered(g);
    return { model: installed.at ? installed.ok : null, good: g.videos.size, read: g.vecs.size, placed: placed.length, waiting: places.length - placed.length, subjects: g.subjects.length, inChapters: placed.filter((p) => p.ch).length, buds: g.subjects.reduce((n, s) => n + (s.buds || []).length, 0), right, unsure: placed.filter((p) => p.unsure && !p.right).length, checked: placed.filter((p) => p.right).length + places.filter((p) => p.wrong).length + g.gone.checked, before: g.state.before || null, since: { right: since.filter((p) => p.right).length, checked: since.filter((p) => p.right || p.wrong).length } };
  }
  const CHECK_AT_ONCE = 10;
  // With names and titles, for the page itself.
  // Ten answers are enough to see how well it does. more: you want to go on.
  async function list(more = 0) {
    const g = await look();
    const placed = [...g.places].filter(([id, p]) => p.s && g.videos.has(id));
    const name = new Map(g.subjects.map((s) => [s.id, s.name]));
    // Not the newest: those are often from one subject. By id is as good as by chance.
    // Those that still get a second look aren't shown.
    const left = Math.max(0, CHECK_AT_ONCE * (more + 1) - answered(g).length);
    const open = placed.filter(([, p]) => !p.right && !p.unsure && p.kind !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return {
      subjects: g.subjects.map((s) => ({ name: s.name, about: s.about, videos: placed.filter(([, p]) => p.s === s.id).length, chapters: (s.chapters || []).map((c) => ({ q: c.q, videos: placed.filter(([, p]) => p.s === s.id && p.ch === c.id).length, buds: (s.buds || []).filter((b) => b.ch === c.id).map((b) => b.name) })), buds: (s.buds || []).filter((b) => !b.ch).map((b) => b.name) })),
      enough: open.length > 0 && !left,
      check: open.slice(0, Math.min(CHECK_AT_ONCE, left)).map(([id, p]) => ({ id, title: g.videos.get(id).title, channel: g.videos.get(id).channel, themes: g.videos.get(id).themes, parts: (g.videos.get(id).parts || []).length, subject: name.get(p.s), chapter: ((g.subjects.find((s) => s.id === p.s).chapters || []).find((c) => c.id === p.ch) || {}).q || null })),
    };
  }
  globalThis.BYT_GARDENER = { look, inSubject, request, setState, check };
  globalThis.BYT_GARDEN_LOG = { check, list, totals: async () => totals(await look()) };
})();
