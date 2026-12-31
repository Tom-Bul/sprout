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
  // Tom, 2026-12-31: a plant only offers videos of at least 10 minutes. One
  // whose length isn't known yet waits. All of them stay in the library.
  const LONG_SEC = 600;
  const isLong = (seconds) => seconds >= LONG_SEC;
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

  // Each video's five most like it: near is a Map of <video>: [[id, likeness]…],
  // most alike first. Videos without a list are new (or read again): they get
  // one, and they join the lists of others where they are closer. A list with
  // a video that's gone or new is made again. So a new video costs one look
  // at all others, not all with all. ids: every video, vec(id): its numbers.
  // Returns the videos whose list changed.
  const NEAR = 5;
  async function nearLists(ids, near, vec, rest = async () => {}) {
    const all = new Set(ids);
    const fresh = new Set(ids.filter((id) => !near.has(id)));
    const redo = new Set(ids.filter((id) => fresh.has(id) || near.get(id).some(([o]) => !all.has(o) || fresh.has(o))));
    if (!redo.size) return redo;
    const changed = new Set(redo);
    for (const id of redo) near.set(id, []);
    const vecs = ids.map(vec);
    const join = (list, id, s) => {
      if (list.length >= NEAR && s <= list[list.length - 1][1]) return false;
      let i = list.length;
      while (i && list[i - 1][1] < s) i--;
      list.splice(i, 0, [id, s]);
      if (list.length > NEAR) list.pop();
      return true;
    };
    let at = Date.now();
    for (let i = 0; i < ids.length; i++) {
      const a = ids[i];
      if (!redo.has(a)) continue;
      for (let j = 0; j < ids.length; j++) {
        const b = ids[j];
        if (i === j || (j < i && redo.has(b))) continue; // that pair is done
        const s = likeness(vecs[i], vecs[j]);
        join(near.get(a), b, s);
        if ((redo.has(b) || fresh.has(a)) && join(near.get(b), a, s)) changed.add(b);
      }
      if (Date.now() - at > 25) {
        await rest();
        at = Date.now();
      }
    }
    return changed;
  }
  // What those five belong to: the subject at least three share, or NONE.
  function agreed(labels) {
    const count = {};
    for (const s of labels) count[s] = (count[s] || 0) + 1;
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
  function letter(body, list) {
    const m = said(body).toLowerCase().match(/^["'(*]*([a-z])(?![a-z])/);
    if (!m) return null;
    if (m[1] === "x") return NONE;
    const s = list[LETTERS.indexOf(m[1])];
    return s ? s.id : null;
  }
  function which(video, subjects) {
    const list = subjects.slice(0, MOST);
    return {
      body: ask(
        [
          {
            role: "system",
            content: `Put a YouTube video into one subject. The subjects:\n${list.map((s, i) => `${LETTERS[i]} = ${s.name}: ${aboutOf(s)}`).join("\n")}\nx = None: about something else, or playing a game, jokes, ambience, clips with nothing to learn\nAnswer with the letter only.`,
          },
          { role: "user", content: line(video) },
        ],
        4
      ),
      read: (body) => letter(body, list),
    };
  }

  // Sage's part is a stricter question about that one subject. Asking which
  // one, as Scout is, let in vague titles: 78 of 92 right, with this 74 of 82
  // (the real models on the test copy, 2026-12-30).
  // Making games has its own question: "only about teaching" (Tom, 2026-12-31).
  // Sage let in half of the updates and playtests anyway, so a title that
  // says it's one has to ask or explain something too.
  const MAKING_GAMES = "Game development";
  const SHOWS_A_GAME = /\b(dev ?-?log|play ?-?test\w*|trailer|teaser|demo|tournament|gameplay|let'?s play)\b/i;
  const EXPLAINS = /\?|\b(how|why|what|learn\w*|tutorial|explain\w*|lessons?|guide|from scratch)\b/i;
  function fits(video, s) {
    const games = sameName(s.name, MAKING_GAMES);
    const showing = games && SHOWS_A_GAME.test(video.title) && !EXPLAINS.test(video.title);
    return {
      body: ask(
        [
          {
            role: "system",
            content: `Subject: ${s.name}. ${aboutOf(s)}\n${games ? "Someone wants to learn how to make video games. Would the YouTube video below teach them something they could use for their own game? Say no when it mostly presents one game, an update on how far it is, a demo, a playtest or a review." : "Someone wants to learn about this subject. Is the YouTube video below really about it, and is there something to learn from it? Say no when it only touches the subject, when you can't tell from the title and themes, or when it's playing a game, jokes, ambience or music."}\nAnswer yes or no only.`,
          },
          { role: "user", content: line(video) },
        ],
        4
      ),
      read: (body) => (/^\W*yes\b/i.test(said(body)) && !showing ? s.id : NONE),
    };
  }

  // What kind of video it is. A plant is for learning: trailers, playtests,
  // progress updates, gossip and jokes stay off, and the story of a novel or
  // a game only belongs with stories and films (Tom, 2026-12-31).
  const KINDS = [
    ["a", "it explains or teaches something about the real world, or how something is made or done"],
    ["b", "it retells or explains the story or world of a novel, film, series or game"],
    ["c", "it only shows off, plays, tests or announces a game, product or project, or says how far it is"],
    ["d", "a talk, interview or debate on a named topic"],
    ["e", "news, opinion or gossip about a company or a person"],
    ["f", "a joke, parody or sketch"],
  ];
  const GUEST = "guest"; // a talk show episode that only names its guest
  const TEACHES = ["a", "d"];
  const ABOUT_STORIES = ["Stories", "Film"];
  const welcome = (kind, s) => TEACHES.includes(kind) || (kind === "b" && ABOUT_STORIES.some((n) => sameName(n, s.name)));
  function kindOf(video) {
    const guest = guestOf(video.title);
    return {
      body: ask(
        guest
          ? [{ role: "user", content: `A talk show episode is called "${video.title}". What does the title name?\na = only the guest\nb = a topic\nAnswer with the letter only.` }]
          : [
              { role: "system", content: `What kind of YouTube video is this, going by its title, channel and themes?\n${KINDS.map(([k, text]) => `${k} = ${text}`).join("\n")}\nAnswer with the letter only.` },
              { role: "user", content: line(video) },
            ],
        4
      ),
      // An answer that can't be read keeps nothing off: the other question said yes.
      read: (body) => {
        if (guest) return /^\W*a\b/i.test(said(body)) ? GUEST : "d";
        const m = said(body).toLowerCase().match(/^["'(*]*([a-f])(?![a-z])/);
        return m ? m[1] : "a";
      },
    };
  }
  // "Some Show #123 - First Last": what's left without the show and its number,
  // when that could be just names. Sage is asked whether it is.
  const EPISODE = /\b(?:experience|podcast|show|jre|episode|ep\.?)\s*#?\s*\d+\b/i;
  function guestOf(title) {
    const parts = String(title).split(/\s*(?:\||\s[-–—]\s|:\s)\s*/).filter(Boolean);
    const rest = parts.filter((p) => !EPISODE.test(p));
    if (rest.length !== 1 || rest.length === parts.length) return null;
    const names = rest[0].split(/\s*(?:&|,|\band\b|\bwith\b|\bx\b)\s*/).filter(Boolean);
    return names.length && names.every((n) => /^(?:\p{Lu}[\p{L}.'’-]*\s*){1,4}$/u.test(n)) ? rest[0] : null;
  }

  // ---------- Series ----------
  // "Part 2", "Lecture 1", "Lesson 4", "Chapter 6", with nothing but a sign
  // after the number: "Part 3 is a good film" is about a film, and so is a "Part
  // Three" in words. Numbers without
  // such a word are mostly podcasts and updates, which stand alone. They count
  // only when a channel has three with the same words in front.
  const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];
  const PART = /(?:^|[^\p{L}])(part|pt\.?|lecture|lesson|chapter)\s*#?\s*(\d{1,3}|[ivx]+)(?=\s*(?:$|[^\p{L}\p{N}\s]|of\s+\d))/iu;
  const NUMBERED = /^(.*\p{L}.*?)\s*#(\d{1,2})(?!\d)/u;
  const SHOWS = /\b(podcast|experience|show|jre|ep|eps|episode|dev ?log|update|vlog|stream|live|news)\b/i;
  const bare = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  function partOf(v) {
    const title = String(v.title);
    const m = title.match(PART);
    if (m) {
      const said = m[2].toLowerCase();
      const n = /^\d/.test(said) ? +said : ROMAN.indexOf(said) + 1;
      if (!n) return null;
      const before = title.slice(0, m.index + m[0].search(/\p{L}/u));
      const near = bare(before.split("|").pop());
      return { key: `${bare(v.channel)}|${near || bare(before)}|${m[1].toLowerCase().slice(0, 2)}`, n, sure: true };
    }
    const h = title.match(NUMBERED);
    return h && !SHOWS.test(`${title} ${v.channel || ""}`) && +h[2] ? { key: `${bare(v.channel)}|${bare(h[1])}|#`, n: +h[2], sure: false } : null;
  }
  // A series is one thing: { <first part>: [its parts, in order] } in whole,
  // and off: parts nobody should start with, because the first one is
  // missing. One missing further on is skipped. videos: [{ id, title, channel }].
  function series(videos) {
    const found = new Map();
    for (const v of videos) {
      const p = partOf(v);
      if (!p) continue;
      if (!found.has(p.key)) found.set(p.key, { sure: p.sure, parts: new Map() });
      const { parts } = found.get(p.key);
      if (!parts.has(p.n)) parts.set(p.n, []);
      parts.get(p.n).push(v.id);
    }
    const whole = new Map();
    const off = new Set();
    for (const { sure, parts } of found.values()) {
      if (!sure && parts.size < 3) continue;
      const run = parts.has(1) ? [...parts.keys()].sort((a, b) => a - b).map((n) => parts.get(n)[0]) : [];
      if (run.length > 1) whole.set(run[0], run);
      for (const ids of parts.values()) for (const id of ids) if (!run.includes(id)) off.add(id);
    }
    return { whole, off };
  }

  // A subject is as broad as a shelf in a bookshop: History, not "ancient
  // cultures" (Tom, 2026-12-31). Narrower things are its chapters. Where one of
  // these fits it's taken, so two groups about the past become one plant.
  const SHELVES = [
    ["History", "What happened in the past, from ancient peoples to modern times."],
    ["Theology", "God, the Bible, faith and what religions teach. Not Gnostic or apocryphal texts."],
    ["Philosophy", "Thinkers and their ideas about truth, meaning and how to live."],
    ["Psychology", "How the mind works, feelings, behaviour and mental health."],
    ["Self-improvement", "Habits, discipline, learning and becoming a better person."],
    ["Health", "The body, food, sleep, training and medicine."],
    ["Society and politics", "Governments, laws, culture and how people live together."],
    ["Economics", "Money, markets, trade and why countries get rich or poor."],
    ["Business", "Starting and running a company, marketing and selling."],
    ["Mathematics", "Numbers, proofs, shapes and statistics."],
    ["Physics", "Matter, energy, forces and how the universe works."],
    ["Space", "Real planets, stars, rockets and astronomy. Not fiction."],
    ["Biology", "Living things, cells, genes and evolution."],
    ["Nature", "Animals, plants, landscapes and the climate."],
    ["Engineering", "How machines, buildings and electronics are designed and built."],
    ["Programming", "Writing software, languages, tools and how computers work."],
    ["Artificial intelligence", "How AI works, how it's used and what it changes."],
    ["Game development", "Learning how video games are designed, programmed and made. Not trailers or playing."],
    ["Design", "How things are made clear, useful and good to look at."],
    ["Art", "Drawing, painting, sculpture, animation and artists."],
    ["Film", "How films are made, and what they mean."],
    ["Stories", "Novels, science fiction, horror and myths: their worlds, characters and meaning."],
    ["Music theory", "How music works, playing an instrument and composing."],
    ["Crafts", "Making and repairing things by hand, in wood, metal or cloth."],
    ["Self-sufficiency", "Living off the land, gardening, building and survival."],
    ["Cooking", "Recipes, techniques and where food comes from."],
    ["Geography", "Countries, cities, peoples and places on the map."],
    ["Languages", "How languages work, change and are learned."],
  ].map(([name, about]) => ({ name, about }));
  const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
  // Sage's other words for the same shelves (the real one said "Religion and
  // Belief" and "Ancient History"), or there would be two plants for one thing.
  const ALSO = [
    ["Theology", /\b(religio\w*|christian\w*|bibl\w*|theolog\w*|faith|spiritual\w*)\b/i],
    ["History", /\b(history|ancient|civili[sz]ations?)\b/i],
    ["Artificial intelligence", /\b(ai|machine learning)\b/i],
    ["Game development", /\bgame (design|dev|making|creation)\b/i],
    ["Programming", /\b(coding|software)\b/i],
    // Four subjects about stories were much the same thing (2026-12-31).
    ["Stories", /\b(literature|literary|fiction|horror|fantasy|narratives?|novels?|storytelling|mytholog\w*)\b/i],
  ];
  const onShelf = (name) => {
    const also = SHELVES.some((s) => sameName(s.name, name)) ? null : ALSO.find(([, words]) => words.test(name));
    return SHELVES.find((s) => sameName(s.name, also ? also[0] : name));
  };
  // What a subject is about: the shelf's own sentence as it is now, also for a
  // subject that was saved with an older one.
  const aboutOf = (s) => (SHELVES.find((o) => sameName(o.name, s.name)) || s).about;
  // Goes up when subjects are named in another way: then those there are
  // already get looked at again.
  const NAMING = 2;

  const clean = (s) => String(s || "").trim().replace(/^["'*\s]+|["'*\s.]+$/g, "");
  const readName = (body) => {
    const [name, about] = said(body).split("\n")[0].split("|").map(clean);
    return name && about && name.length <= 40 ? { name, about: about.slice(0, 160) } : null;
  };
  function shelfRequest(videos, refused) {
    return {
      body: ask(
        [
          {
            role: "user",
            content: `A computer grouped these videos, so some don't belong:\n${videos.map((v) => `- ${short(v)}${(v.themes || []).length ? ` (${v.themes.join(", ")})` : ""}`).join("\n")}\nWhich ONE broad subject are most of them really about? Leave the odd ones out: don't look for something that covers them too.\nTake one of these when it fits most of them:\n${SHELVES.filter((s) => !refused.includes(s.name)).map((s) => `${s.name} | ${s.about}`).join("\n")}\nOnly when none does, write your own: a subject one can study, 1 to 3 plain words, as broad as those, then what belongs there in one plain sentence of at most 15 words.${refused.length ? `\nNot ${refused.join(" or ")}: too few of them are about that.` : ""}\nWrite only one line: name | sentence`,
          },
        ],
        60
      ),
      read: (body) => {
        const own = readName(body);
        const name = own ? own.name : clean(said(body).split("\n")[0].split("|")[0]);
        return onShelf(name) || own;
      },
    };
  }
  // The subject of a group: { name, about }, or null when it's about nothing in
  // particular. At least half of a sample has to be really about it. The rest
  // is voted out later, and may be a group of its own. A group that's as much
  // about one thing as about another (history and the Bible) passes for
  // neither: then the better one is taken, if a third is about it and that's
  // enough videos. Without it such a subject would disappear.
  const FEWEST = 8;
  async function shelf(inside, sage) {
    const some = shuffle(inside, inside.length * 7 + 1);
    const refused = [];
    let best = null;
    for (let round = 0; round < 2; round++) {
      const s = await sage(shelfRequest(some.slice(0, 30), refused));
      if (!s) continue;
      const sample = some.slice(0, 16);
      let yes = 0;
      for (const v of sample) if ((await sage(fits(v, { ...s, id: "yes" }))) === "yes") yes++;
      if (yes >= sample.length / 2) return { name: s.name, about: s.about };
      refused.push(s.name);
      if (!best || yes > best.yes) best = { yes, of: sample.length, s: { name: s.name, about: s.about } };
    }
    return best && best.yes >= best.of / 3 && (best.yes / best.of) * inside.length >= FEWEST ? best.s : null;
  }

  // Sage names a bud, then has to find its videos in a mix by that name. A
  // name that fails gets one more try, then the group stays without one.
  function nameRequest(inside, outside, taken, history, within) {
    return {
      body: ask(
        [
          {
            role: "user",
            content: `Someone is exploring "${within}". These videos belong together:\n${inside.slice(0, 15).map((v) => `- ${short(v)}`).join("\n")}\nThese are not part of it:\n${outside.slice(0, 10).map((v) => `- ${short(v)}`).join("\n") || "- (none)"}\nName the smaller topic the first ones share: the most exact thing they are all about, in 1 to 4 plain words. If they share one person, place, work or thing, use that. No words like journey, exploration, world of, concept. Then say in one plain sentence of at most 15 words what is in it.\nGood examples:\nWooden boats | How boats are designed, built, repaired and sailed.\nThe weather | Clouds, storms, forecasts and how the climate works.${taken.length ? `\nAlready taken: ${taken.join(", ")}.` : ""}\nWrite only: name | sentence`,
          },
          ...history,
        ],
        60
      ),
      read: readName,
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

  // ---------- Chapters ----------
  // Five questions that tell one story, each with a plain line of what
  // belongs there: with that line the models put 34 of 53 videos right in the
  // test, with the question alone 21.
  const CHAPTERS = 5;
  function chaptersRequest(s, videos) {
    return {
      body: ask(
        [
          {
            role: "user",
            content: `Someone wants to grow in this subject: ${s.name} (${s.about})\nWrite a path of exactly ${CHAPTERS} chapters. Each chapter is ONE short question (at most 10 words) in plain words. The answer to each question must make the next question come up. Together they tell a story that ends. After each question write what kind of videos belong there, in one plain line of at most 15 words. The kinds must not overlap.\nExample, for the subject "Wooden boats":\n1. Why does wood float so well? | what wood is, how hulls and water work\n2. How is a boat built? | building and repairing boats, tools and plans\n3. How do you make it go where you want? | sailing, steering, wind and knots\n4. What did boats change? | history, trade and life at sea\n5. Could I build one myself? | first projects, small boats from start to finish\nThese are videos this person has in the subject, so most questions should be answerable by some of them:\n${videos.slice(0, 40).map((v) => `- ${short(v)}`).join("\n")}\nWrite only the ${CHAPTERS} numbered lines: question | what belongs there. Don't name single videos, people or products.`,
          },
        ],
        320
      ),
      read: (body) => {
        const lines = said(body).split("\n").map((l) => l.match(/^\W*(?:\d[.)]\s*)?(.+?)\s*\|\s*(.+)$/)).filter(Boolean);
        const list = lines.map(([, q, about], i) => ({ id: `c${i + 1}`, q: clean(q).slice(0, 90), about: clean(about).slice(0, 160) }));
        return list.length === CHAPTERS && new Set(list.map((c) => c.q.toLowerCase())).size === CHAPTERS ? list : null;
      },
    };
  }
  // The same question for Scout and Sage. NONE: it stays on the plant.
  function chapterOf(video, s) {
    return {
      body: ask(
        [
          {
            role: "system",
            content: `The subject "${s.name}" has these chapters:\n${s.chapters.map((c, i) => `${LETTERS[i]} = ${c.q} (${c.about})`).join("\n")}\nx = none of them, or you can't tell\nWhich chapter does the YouTube video belong to? Answer with the letter only.`,
          },
          { role: "user", content: line(video) },
        ],
        4
      ),
      read: (body) => letter(body, s.chapters),
    };
  }

  // ---------- Buds ----------
  // A narrower topic inside a subject: at least four videos clearly closer to
  // each other than the subject's are, really different ones, from at least
  // two channels. Lists of places in videos: [{ vec, channel }].
  const BUD = { videos: 4, closer: 0.05, same: 0.85 };
  function budGroups(videos) {
    const sum = (ids) => ids.reduce((a, i) => (videos[i].vec.forEach((x, d) => (a[d] += x)), a), new Float32Array(videos[0].vec.length));
    // How alike the videos of a group are, each with each.
    const inner = (g) => (g.ids.length < 2 ? 1 : (likeness(g.sum, g.sum) - g.ids.length) / g.ids.length / (g.ids.length - 1));
    if (videos.length < BUD.videos * 2) return [];
    const all = videos.map((_, i) => i);
    const floor = inner({ ids: all, sum: sum(all) }) + BUD.closer;
    let open = all.map((i) => ({ ids: [i], sum: Float32Array.from(videos[i].vec), kids: [] }));
    while (open.length > 1) {
      let best = [-Infinity];
      for (let x = 0; x < open.length; x++) {
        for (let y = 0; y < x; y++) {
          const s = likeness(open[x].sum, open[y].sum) / open[x].ids.length / open[y].ids.length;
          if (s > best[0]) best = [s, open[x], open[y]];
        }
      }
      const [, a, b] = best;
      open = [...open.filter((g) => g !== a && g !== b), { ids: [...a.ids, ...b.ids], sum: a.sum.map((v, i) => v + b.sum[i]), kids: [a, b] }];
    }
    // Without late joiners that aren't close enough to the rest themselves.
    const core = (g) => {
      const [a, b] = g.kids[0].ids.length < g.kids[1].ids.length ? [g.kids[1], g.kids[0]] : g.kids;
      const near = likeness(a.sum, b.sum) / a.ids.length / b.ids.length;
      return near < floor && a.ids.length >= BUD.videos && b.ids.length < BUD.videos ? core(a) : g;
    };
    const found = [];
    const down = (g, top) => {
      if (g.ids.length < BUD.videos) return;
      if (!top && g.ids.length <= videos.length / 2 && inner(g) >= floor) return void found.push(core(g).ids);
      g.kids.forEach((k) => down(k, false));
    };
    down(open[0], true);
    return found
      .filter((ids) => {
        const different = ids.filter((i, n) => !ids.slice(0, n).some((j) => likeness(videos[i].vec, videos[j].vec) > BUD.same));
        return different.length >= BUD.videos && new Set(different.map((i) => videos[i].channel)).size >= 2;
      })
      .sort((a, b) => b.length - a.length);
  }

  // ---------- Which subjects still need videos ----------
  const WATCHED = 2 / 3; // really played, not skipped to the end
  const watched = (w, seconds) => !!w && seconds > 0 && (w.played || 0) >= seconds * WATCHED;
  const FINISHED = 2; // watched videos in a chapter
  const PLENTY = 3; // unopened ones waiting in the chapter that's next
  // videos: a subject's, [{ ch, watch, durationSec }]. True when the first
  // chapter that isn't finished has enough to choose from, or all are finished.
  function hasPlenty(s, videos) {
    if (!s.chapters) return false;
    const next = s.chapters.find((c) => videos.filter((v) => v.ch === c.id && watched(v.watch, v.durationSec)).length < FINISHED);
    return !next || videos.filter((v) => v.ch === next.id && !(v.watch && v.watch.opens)).length >= PLENTY;
  }
  // The subjects without plenty, the most lately watched one highest:
  // { <subject>: 1, 2, 3… }. bySubject: { <subject>: its videos }.
  function hungry(subjects, bySubject) {
    const last = (s) => Math.max(0, ...bySubject[s.id].filter((v) => watched(v.watch, v.durationSec)).map((v) => v.watch.lastOpened || 0));
    const list = subjects.filter((s) => !hasPlenty(s, bySubject[s.id])).sort((a, b) => last(a) - last(b) || b.t - a.t);
    return Object.fromEntries(list.map((s, i) => [s.id, i + 1]));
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
  async function nameGroup(inside, others, taken, sage, within) {
    const seed = inside.length * 7 + others.length + 1;
    const known = new Set(taken.map((t) => t.toLowerCase()));
    const some = shuffle(inside, seed);
    const outside = shuffle(others, seed + 1);
    let history = [];
    for (let round = 0; round < 2; round++) {
      const s = await sage(nameRequest(some, outside, taken, history, within));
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

  const api = { ask, said, line, shuffle, MODEL, VEC, SUBJECT, PLACE, ALIKE, ENOUGH, isLong, NONE, MOST, describe, pack, unpack, likeness, groups, nearLists, agreed, which, fits, kindOf, guestOf, welcome, series, NAMING, SHELVES, aboutOf, onShelf, sameName, shelf, nameGroup, chaptersRequest, chapterOf, budGroups, BUD, watched, hasPlenty, hungry };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_GARDEN = api;
})(globalThis);
