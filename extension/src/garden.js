// The garden's sorting, the parts without storage or requests (Tom said yes
// to step 1 on 2026-12-30: sort first, show nothing yet). A small model turns
// each good video into numbers that say what it's about. Videos with much the
// same numbers make a subject; Sage names it. A video belongs to a subject
// only when the videos most like it, Scout and Sage agree. The rest waits.

(function (root) {
  const MODEL = "embeddinggemma:300m-qat-q8_0";
  const VEC = "gv:"; // gv:<video>: { v, t }, made again when lost
  const SUBJECT = "gs:"; // gs:<n>: { id, name, about, core: [video ids], t }
  const PLACE = "gp:"; // gp:<video>: { with, near, scout, sage, s, t }: with is the
  // list of subjects it was asked about, s the one it belongs to, or null
  const ALIKE = 0.48; // how alike the videos of a subject are, on average
  const ENOUGH = 15; // good videos for a subject
  const NONE = "x"; // belongs to no subject

  const describe = (v) => `title: ${v.title} | text: ${v.channel || ""}, ${(v.themes || []).join(", ")}`;

  // One byte a number: 1 KB a video, and as good as the whole numbers in the
  // test (the first 256 numbers alone found the subjects less well).
  function pack(v) {
    const top = v.reduce((m, x) => Math.max(m, Math.abs(x)), 0) || 1;
    return btoa(String.fromCharCode(...v.map((x) => Math.round((x / top) * 127) + 128)));
  }
  function unpack(text) {
    const raw = atob(text);
    const v = new Float32Array(raw.length);
    let sum = 0;
    for (let i = 0; i < raw.length; i++) {
      v[i] = raw.charCodeAt(i) - 128;
      sum += v[i] * v[i];
    }
    const length = Math.sqrt(sum) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= length;
    return v;
  }
  function likeness(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  // Groups of videos that are at least this alike on average, biggest first,
  // as lists of places in vecs. The two groups most alike join, again and
  // again. A group follows its closest neighbour until two are each other's
  // closest: that gives the same groups as comparing all pairs each time.
  // rest: lets other work through, now and then.
  async function groups(vecs, alike = ALIKE, rest = async () => {}) {
    const open = vecs.map((v, i) => ({ ids: [i], sum: Float32Array.from(v) }));
    const done = [];
    const chain = [];
    let steps = 0;
    const drop = (g) => open.splice(open.indexOf(g), 1);
    while (open.length) {
      if (!chain.length) chain.push(open[0]);
      const g = chain[chain.length - 1];
      const before = chain[chain.length - 2];
      let best = before || null; // on a tie the one before, or it never ends
      let most = before ? likeness(g.sum, before.sum) / g.ids.length / before.ids.length : -Infinity;
      for (const o of open) {
        if (o === g || o === before) continue;
        const s = likeness(g.sum, o.sum) / g.ids.length / o.ids.length;
        if (s > most) [best, most] = [o, s];
      }
      if (!best || most < alike) {
        // Nothing is near enough, and others joining won't change that.
        done.push(g.ids);
        drop(g);
        chain.pop();
      } else if (best === before) {
        chain.length -= 2;
        drop(g);
        drop(before);
        open.push({ ids: [...before.ids, ...g.ids], sum: g.sum.map((x, i) => x + before.sum[i]) });
      } else chain.push(best);
      if (++steps % 40 === 0) await rest();
    }
    return done.sort((a, b) => b.length - a.length);
  }

  // What the five videos most like this one belong to: the subject at least
  // three of them share, or NONE. others: [{ vec, s }].
  function nearest(vec, others) {
    const top = others.map((o) => [likeness(vec, o.vec), o.s]).sort((a, b) => b[0] - a[0]).slice(0, 5);
    const count = {};
    for (const [, s] of top) count[s] = (count[s] || 0) + 1;
    const [s, n] = Object.entries(count).sort((a, b) => b[1] - a[1])[0] || [NONE, 0];
    return n >= 3 ? s : NONE;
  }

  // ---------- Questions to Scout and Sage ----------
  const ask = (messages, num_predict) => (model) => ({
    model,
    stream: false,
    think: false,
    keep_alive: "10m",
    options: { temperature: 0, num_ctx: 4096, num_predict },
    messages,
  });
  const said = (body) => String((body && body.message && body.message.content) || "").trim();
  const line = (v) => `"${v.title}" by ${v.channel || "?"}, ${v.durationText || "?"}${(v.themes || []).length ? `, themes: ${v.themes.join(", ")}` : ""}`;
  const short = (v) => String(v.title).slice(0, 90);

  // Which subject a video belongs to: its place in the list as a letter. The
  // subjects come first, so the model reads them once for many videos.
  const LETTERS = "abcdefghijklmnopqrstuvwyz"; // x is "none"
  const MOST = LETTERS.length;
  function which(video, subjects) {
    const list = subjects.slice(0, MOST);
    return {
      body: ask(
        [
          {
            role: "system",
            content: `Put a YouTube video into one subject. The subjects:\n${list.map((s, i) => `${LETTERS[i]} = ${s.name}: ${s.about}`).join("\n")}\nx = None: about something else, or playing a game, jokes, ambience, clips with nothing to learn\nAnswer with the letter only.`,
          },
          { role: "user", content: line(video) },
        ],
        4
      ),
      read: (body) => {
        const m = said(body).toLowerCase().match(/^["'(*]*([a-z])(?![a-z])/);
        if (!m) return null;
        if (m[1] === "x") return NONE;
        const s = list[LETTERS.indexOf(m[1])];
        return s ? s.id : null;
      },
    };
  }

  // Sage's part is a stricter question about that one subject. Asking which
  // one, as Scout is, let in vague titles: 78 of 92 right, with this 74 of 82
  // (the real models on the test copy, 2026-12-30).
  function fits(video, s) {
    return {
      body: ask(
        [
          {
            role: "system",
            content: `Subject: ${s.name}. ${s.about}\nSomeone wants to learn about this subject. Is the YouTube video below really about it, and is there something to learn from it? Say no when it only touches the subject, when you can't tell from the title and themes, or when it's playing a game, jokes, ambience or music.\nAnswer yes or no only.`,
          },
          { role: "user", content: line(video) },
        ],
        4
      ),
      read: (body) => (/^\W*yes\b/i.test(said(body)) ? s.id : NONE),
    };
  }

  // Sage names a group, then has to find its videos in a mix by that name. A
  // name that fails gets one more try, then the group stays without one.
  const clean = (s) => String(s || "").trim().replace(/^["'*\s]+|["'*\s.]+$/g, "");
  function nameRequest(inside, outside, taken, history = []) {
    return {
      body: ask(
        [
          {
            role: "user",
            content: `These videos belong together:\n${inside.slice(0, 15).map((v) => `- ${short(v)}`).join("\n")}\nThese are not part of it:\n${outside.slice(0, 10).map((v) => `- ${short(v)}`).join("\n") || "- (none)"}\nName the subject the first ones share, in 1 to 4 plain words, as you would name a shelf in a library: wide enough for all of them, too narrow for the others. No words like journey, exploration, world of, concept. Then say in one plain sentence of at most 15 words what is in it.\nGood examples:\nWooden boats | How boats are designed, built, repaired and sailed.\nThe weather | Clouds, storms, forecasts and how the climate works.${taken.length ? `\nAlready taken: ${taken.join(", ")}.` : ""}\nWrite only: name | sentence`,
          },
          ...history,
        ],
        60
      ),
      read: (body) => {
        const [name, about] = said(body).split("\n")[0].split("|").map(clean);
        return name && about && name.length <= 40 ? { name, about: about.slice(0, 160) } : null;
      },
    };
  }
  function pickRequest(subject, mix) {
    return {
      body: ask(
        [
          {
            role: "user",
            content: `Subject: ${subject.name}. ${subject.about}\nVideos:\n${mix.map((v, i) => `${i + 1}. ${short(v)}`).join("\n")}\nWhich of these videos are really about this subject? Write only their numbers, separated by commas.`,
          },
        ],
        60
      ),
      read: (body) => [...new Set((said(body).match(/\d+/g) || []).map((n) => mix[n - 1]).filter(Boolean))],
    };
  }

  // The same order for the same videos, so a run can be looked at again.
  function shuffle(list, seed) {
    const a = [...list];
    let s = seed;
    for (let i = a.length - 1; i > 0; i--) {
      s = (s * 1103515245 + 12345) % 2147483648;
      const j = s % (i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // sage: (request) => what its read() made of the answer. Returns
  // { name, about } or null.
  async function nameGroup(inside, others, taken, sage) {
    const seed = inside.length * 7 + others.length + 1;
    const known = new Set(taken.map((t) => t.toLowerCase()));
    const some = shuffle(inside, seed);
    const outside = shuffle(others, seed + 1);
    let history = [];
    for (let round = 0; round < 2; round++) {
      const s = await sage(nameRequest(some, outside, taken, history));
      if (!s) continue;
      const inMix = shuffle(inside, seed + 2 + round).slice(0, 8);
      const outMix = outside.slice(0, 8);
      const picked = await sage(pickRequest(s, shuffle([...inMix, ...outMix], seed + 5 + round)));
      const missed = inMix.filter((v) => !picked.includes(v));
      const wrong = outMix.filter((v) => picked.includes(v));
      if (!known.has(s.name.toLowerCase()) && missed.length <= inMix.length * 0.3 && wrong.length <= outMix.length * 0.25) return s;
      const list = (vs) => vs.slice(0, 3).map(short).join("; ");
      history = [
        { role: "assistant", content: `${s.name} | ${s.about}` },
        {
          role: "user",
          content: `That doesn't fit well.${known.has(s.name.toLowerCase()) ? " The name is already taken." : ""}${missed.length ? ` It leaves out: ${list(missed)}.` : ""}${wrong.length ? ` It wrongly lets in: ${list(wrong)}.` : ""} Try another name and sentence. Write only: name | sentence`,
        },
      ];
    }
    return null;
  }

  const api = { MODEL, VEC, SUBJECT, PLACE, ALIKE, ENOUGH, NONE, MOST, describe, pack, unpack, likeness, groups, nearest, which, fits, nameGroup };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_GARDEN = api;
})(globalThis);
