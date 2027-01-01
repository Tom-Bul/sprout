// The garden's chapters, the parts without storage or requests (Tom,
// 2026-12-31: a chapter is one question in about three parts, each with two
// or three videos, and one leads to the next). First the videos that belong
// together are found, and only then Sage writes the chapter: asked about a
// subject whose videos have little in common, it makes one up (test of
// 2026-12-31). What's written is checked, video by video.

(function (root) {
  const G = root.BYT_GARDEN || require("./garden.js");
  const PLANT = "pl:"; // pl:<subject>: a plant (plants.js)
  const FEWEST = 6; // videos in a chapter, from at least two channels
  const PARTS = 3;
  const IN_PART = 3;
  const LONGEST = 2 * 3600; // a whole audiobook isn't one step of a chapter
  const POOL = 14; // as many as Sage can look at with care
  const FROM_ONE = 5;
  // How alike the videos of a pool are: the tightest that's big enough.
  const TIGHT = [0.62, 0.58, 0.54, 0.5, 0.46];

  // "The Boats" and "@theboats" are one channel: YouTube gives now one, now the
  // other.
  const channel = (v) => String(v.channel || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const channels = (videos) => new Set(videos.map(channel)).size;
  // The videos a chapter could be written about, best first: lists of ids.
  // videos: [{ id, channel, durationSec, vec }].
  async function pools(videos) {
    const fit = videos.filter((v) => v.vec && !(v.durationSec > LONGEST));
    const found = [];
    for (const alike of TIGHT) {
      for (const g of await G.groups(fit.map((v) => v.vec), alike)) {
        if (g.length < FEWEST) continue;
        const list = g.map((i) => fit[i]);
        if (channels(list) < 2) continue;
        const ids = list.map((v) => v.id);
        if (found.some((f) => ids.filter((id) => f.includes(id)).length > f.length / 2)) continue;
        // The ones closest to the middle of a big group, and not all from the
        // channel that's seen most. Then the same with the rest of the group.
        for (let rest = list, tries = 0; rest.length >= FEWEST && tries < 3; tries++) {
          const mid = new Float32Array(rest[0].vec.length);
          for (const v of rest) v.vec.forEach((x, d) => (mid[d] += x));
          const count = {};
          const pool = [...rest]
            .sort((a, b) => G.likeness(b.vec, mid) - G.likeness(a.vec, mid))
            .filter((v) => (count[channel(v)] = (count[channel(v)] || 0) + 1) <= FROM_ONE)
            .slice(0, POOL);
          if (pool.length >= FEWEST && channels(pool) > 1) found.push(pool.map((v) => v.id));
          rest = rest.filter((v) => !pool.includes(v));
        }
      }
    }
    return found;
  }

  const clean = (s) => String(s || "").trim().replace(/^["'*\s]+|["'*\s]+$/g, "");
  const about = (v) => `${String(v.title).slice(0, 110)}${(v.themes || []).length ? ` (${v.themes.join(", ")})` : ""}`;
  // before: the question of the chapter it follows, or null. A plant's first
  // chapter gets no story: Sage only filled the line with "These videos explore".
  function chapterRequest(s, videos, before = null, taken = []) {
    return {
      body: G.ask(
        [
          {
            role: "user",
            content: `Someone is learning about ${s.name} by watching videos.${before ? ` The chapter they have just finished asked: "${before}"` : " This is their first chapter."}\nThese are the videos for the next chapter:\n${videos.map((v, i) => `${i + 1}. ${about(v)}`).join("\n")}\nWrite that chapter. First find ONE question that most of these videos really help to answer. Then divide it into ${PARTS} parts, each a different side of the question, with 2 or ${IN_PART} of the videos in each part. Use a video once at most, and leave out the ones that don't help.\nThe question: at most 12 plain words, one a curious person would ask. Don't name a video or a channel in it.${taken.length ? ` Not one of these again: ${taken.map((q) => `"${q}"`).join(", ")}.` : ""}\n${before ? "The story: one plain sentence of at most 25 words, said to them. It says what they know from the last chapter and why this question comes next.\n" : ""}A part's name: 1 to 4 plain words.\nWrite only these lines:\nQUESTION: the question\n${before ? "STORY: the sentence\n" : ""}${Array.from({ length: PARTS }, (_, i) => `PART ${i + 1}: name | the numbers of its videos`).join("\n")}`,
          },
        ],
        220
      ),
      read(body) {
        const text = G.said(body);
        const get = (word) => clean((text.match(new RegExp(`^\\W*${word}\\W*:\\s*(.+)$`, "im")) || [])[1]);
        const used = new Set();
        const parts = [...text.matchAll(/^\W*PART\s*\d\W*:\s*(.+?)\s*\|\s*(.+)$/gim)].slice(0, PARTS).map(([, name, numbers]) => ({
          name: clean(name).slice(0, 50),
          ids: [...new Set((numbers.match(/\d+/g) || []).map((n) => (videos[n - 1] || {}).id).filter((id) => id && !used.has(id)))].slice(0, IN_PART).map((id) => (used.add(id), id)),
        }));
        const q = get("QUESTION").slice(0, 140);
        return q && parts.length ? { q, story: before ? get("STORY").slice(0, 240) : "", parts } : null;
      },
    };
  }
  // Sage's check of each video it chose, and of new ones for a question that
  // waits.
  function helps(video, q, part = "") {
    return {
      body: G.ask(
        [
          { role: "system", content: `Someone wants to find out: "${q}"${part ? `\nRight now they look at one side of it: ${part}` : ""}\nWould the YouTube video below really help them with that? Say no when it's about something else, or when you can't tell.\nAnswer yes or no only.` },
          { role: "user", content: G.line(video) },
        ],
        4
      ),
      read: (body) => /^\W*yes\b/i.test(G.said(body)),
    };
  }
  // What's left of a chapter with these videos: null when it's too little. A
  // part may have one video, but only one part.
  const idsOf = (ch) => ch.parts.flatMap((p) => p.ids);
  function trimmed(ch, keep) {
    const parts = ch.parts.map((p) => ({ ...p, ids: p.ids.filter(keep) })).filter((p) => p.ids.length);
    const out = { ...ch, parts };
    return parts.length >= PARTS - 1 && parts.filter((p) => p.ids.length < 2).length <= 1 && idsOf(out).length >= FEWEST ? out : null;
  }
  // Sage writes the chapter and is asked about each of its videos. Its yes or
  // no about one video is too strict, but how many get a yes tells a real
  // chapter from a made-up one: tried on 14 (2026-12-31), Mathematics got none
  // of 9 and Artificial intelligence all 9. So more than half must help. The
  // others go too, when enough is left. In another order, Sage often finds
  // something better, so it gets a second try.
  async function write(s, videos, sage, before = null, taken = []) {
    const byId = new Map(videos.map((v) => [v.id, v]));
    const same = (a, b) => a.toLowerCase().replace(/\W/g, "") === b.toLowerCase().replace(/\W/g, "");
    for (const seed of [1, 2]) {
      const read = await sage(chapterRequest(s, seed === 1 ? videos : G.shuffle(videos, seed), before, taken));
      const ch = read && trimmed(read, () => true);
      if (!ch || taken.some((q) => same(q, ch.q)) || channels(idsOf(ch).map((id) => byId.get(id))) < 2) continue;
      const good = new Set();
      for (const p of ch.parts) for (const id of p.ids) if ((await sage(helps(byId.get(id), ch.q, p.name))) || (await sage(helps(byId.get(id), ch.q)))) good.add(id);
      if (good.size > idsOf(ch).length / 2) return trimmed(ch, (id) => good.has(id)) || ch;
    }
    return null;
  }

  // ---------- A plant ----------
  // { id, s: the subject, name, colour, t, asleep, removed, early: [videos
  //   watched before it was planted], chapters: [chapter], next: [chapter],
  //   tried } . One that isn't planted yet (t: 0) only has next: that's a seed.
  // A chapter: { id, q, story, before, parts: [{ name, ids, skip }], vids: {
  //   <video>: { title, channel, sec, parts } }, out: ["Not for me"], t, from:
  //   the chapter it grew from, state, rounds: [{ t, ids }] }
  const GROWING = "growing"; // one at a time
  const DONE = "done"; // a ring
  const WAITING = "waiting"; // "Keep looking": it waits for new videos
  const AWAKE = 3; // plants that grow at the same time
  const COLOURS = ["#56b4e9", "#e69f00", "#3fc89a", "#f0e442", "#cc79a7", "#ff7a45", "#9b97ff", "#d9d9d9"];
  const KEEP_REMOVED = 30 * 86400000;
  const LONG_WAIT = 14 * 86400000;

  const isPlant = (p) => !!p && p.t > 0 && !p.removed;
  const isAwake = (p) => isPlant(p) && !p.asleep;
  const growing = (p) => p.chapters.find((c) => c.state === GROWING) || null;
  const shown = (ch, part) => part.ids.filter((id) => !(ch.out || []).includes(id));
  // saw: (id, chapter) => you really watched it.
  const leavesOf = (ch, saw) => idsOf(ch).filter((id) => saw(id, ch));
  // Time to say that the round could end: a leaf in every part you didn't skip.
  const ripe = (ch, saw) => leavesOf(ch, saw).length > 0 && ch.parts.every((p) => p.skip || !shown(ch, p).length || p.ids.some((id) => saw(id, ch)));
  // The one clear next video: in the first part that has no leaf yet, or in
  // the first that has something left.
  function nextVideo(ch, saw) {
    const left = ch.parts.filter((p) => !p.skip).map((p) => ({ p, open: shown(ch, p).filter((id) => !saw(id, ch)) })).filter((x) => x.open.length);
    const at = left.find(({ p }) => !p.ids.some((id) => saw(id, ch))) || left[0];
    return at ? at.open[0] : null;
  }

  // What the buttons do. Each gets the plant as it's saved and gives back the
  // new one, or null when that can't be done any more (another tab was first).
  const swap = (p, id, change) => ({ ...p, chapters: p.chapters.map((c) => (c.id === id ? { ...c, ...change(c) } : c)) });
  const start = (p, id, now) => {
    const ch = p.next.find((c) => c.id === id);
    if (!ch || growing(p)) return null;
    const last = p.chapters.filter((c) => c.state === DONE).sort((a, b) => a.doneAt - b.doneAt).pop();
    return { ...p, chapters: [...p.chapters, { ...ch, t: now, from: last ? last.id : null, state: GROWING, rounds: [] }], next: p.next.filter((c) => c.id !== id) };
  };
  const ACTS = {
    // others: the plants there are already.
    plant(p, { now, others, early = [] }) {
      if (others.filter(isAwake).length >= AWAKE || isPlant(p)) return null;
      if (p.t) return { ...p, removed: 0, asleep: false };
      const used = others.filter(isPlant).map((o) => o.colour);
      const colour = COLOURS.find((c) => !used.includes(c)) || COLOURS[0];
      return p.next.length ? start({ ...p, t: now, colour, early }, p.next[0].id, now) : null;
    },
    pick: (p, { ch, now }) => start(p, ch, now),
    skipPart: (p, { ch, part }) => swap(p, ch, (c) => ({ parts: c.parts.map((x, i) => (i === part ? { ...x, skip: !x.skip } : x)) })),
    skipVideo: (p, { ch, video }) => swap(p, ch, (c) => ({ out: [...new Set([...(c.out || []), video])] })),
    unskipVideo: (p, { ch, video }) => swap(p, ch, (c) => ({ out: (c.out || []).filter((id) => id !== video) })),
    finish(p, { ch, now, saw }) {
      const c = p.chapters.find((x) => x.id === ch);
      const ids = c && c.state === GROWING ? leavesOf(c, saw) : [];
      return ids.length ? swap(p, ch, () => ({ state: DONE, doneAt: now, rounds: [...(c.rounds || []), { t: now, ids }] })) : null;
    },
    wait(p, { ch, now }) {
      const c = growing(p);
      return c && c.id === ch ? swap(p, ch, () => ({ state: WAITING, waitAt: now, found: [] })) : null;
    },
    // Back to a question that waited, with what was found for it.
    resume(p, { ch, now }) {
      const c = p.chapters.find((x) => x.id === ch);
      if (!c || c.state !== WAITING || growing(p)) return null;
      const found = (c.found || []).filter((id) => !idsOf(c).includes(id));
      return swap(p, ch, () => ({ state: GROWING, t: now, found: [], parts: found.length ? [...c.parts, { name: "Found for you", ids: found }] : c.parts }));
    },
    sleep: (p) => ({ ...p, asleep: true }),
    wake: (p, { others }) => (others.filter(isAwake).length >= AWAKE ? null : { ...p, asleep: false }),
    remove: (p, { now }) => ({ ...p, removed: now }),
    restore: (p, { others }) => ({ ...p, removed: 0, asleep: p.asleep || others.filter(isAwake).length >= AWAKE }),
    colour: (p, { colour }) => (COLOURS.includes(colour) ? { ...p, colour } : null),
  };
  // The plants of a backup and of this library, by their chapters: nothing you
  // watched is lost. Only one of them can be growing.
  function joined(mine, theirs) {
    if (!theirs || !(theirs.t > 0)) return mine;
    if (!mine || !(mine.t > 0)) return theirs;
    const twin = new Map((theirs.chapters || []).map((c) => [c.id, c]));
    // The same chapter in both: where it got further, so a ring is never lost.
    const own = mine.chapters.map((m) => (m.state !== DONE && (twin.get(m.id) || {}).state === DONE ? twin.get(m.id) : m));
    const more = [...twin.values()].filter((c) => !own.some((m) => m.id === c.id));
    const busy = own.some((c) => c.state === GROWING);
    return { ...mine, t: Math.min(mine.t, theirs.t), early: [...new Set([...(mine.early || []), ...(theirs.early || [])])], chapters: [...more.map((c) => (busy && c.state === GROWING ? { ...c, state: WAITING, waitAt: c.t, found: [] } : c)), ...own].sort((a, b) => a.t - b.t) };
  }
  // Plants that come back from a backup, beside the ones here: no more than
  // three grow, and each has its own colour while there are enough.
  function settled(back, here) {
    const all = here.filter(isPlant);
    return [...back].sort((a, b) => a.t - b.t).map((p) => {
      if (!isPlant(p)) return p;
      const used = all.map((o) => o.colour);
      const to = { ...p, ...(all.filter(isAwake).length >= AWAKE ? { asleep: true } : {}), colour: used.includes(p.colour) ? COLOURS.find((c) => !used.includes(c)) || p.colour : p.colour };
      all.push(to);
      return to;
    });
  }
  // A record someone edited, or half of one, never breaks the page.
  function whole(p) {
    const list = (x) => (Array.isArray(x) ? x : []);
    const copies = (x) => Object.fromEntries(Object.entries(x).filter(([, v]) => v && typeof v === "object").map(([id, v]) => [id, v.parts && !Array.isArray(v.parts) ? { ...v, parts: undefined } : v]));
    const lists = (c) => Object.fromEntries(["rounds", "out", "found"].filter((k) => c[k]).map((k) => [k, k === "rounds" ? list(c[k]).filter((r) => r && Array.isArray(r.ids)) : list(c[k])]));
    const chapters = (x) => list(x).filter((c) => c && typeof c.id === "string" && typeof c.q === "string" && c.vids && Array.isArray(c.parts)).map((c) => ({ ...c, ...lists(c), vids: copies(c.vids) })).map((c) => ({ ...c, parts: c.parts.filter((q) => q && Array.isArray(q.ids)).map((q) => ({ ...q, ids: q.ids.filter((id) => c.vids[id]) })) }));
    return p && typeof p.id === "string" && typeof p.name === "string" ? { ...p, t: p.t || 0, early: list(p.early), chapters: chapters(p.chapters), next: chapters(p.next) } : null;
  }

  const api = { PLANT, FEWEST, LONGEST, GROWING, DONE, WAITING, AWAKE, COLOURS, KEEP_REMOVED, LONG_WAIT, pools, chapterRequest, helps, idsOf, trimmed, write, isPlant, isAwake, growing, shown, leavesOf, ripe, nextVideo, ACTS, joined, settled, whole };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_CHAPTERS = api;
})(globalThis);
