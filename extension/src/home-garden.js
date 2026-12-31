/* global BYT_ACCOUNT, BYT_DRAW, BYT_HOME, BYT_UI */
// The Garden page: your plants as a drawing (plantdraw.js), and beside it the
// story of the one you picked: where you are, one next video, the rest quieter.
// First read home-base.js. What a plant is and what the buttons do is in
// chapters.js and plants.js.
//
// Tom's rule (2026-12-31): it must not become another place to browse. So
// there's no "show me others", no list that goes on, and no numbers to raise.

(function (home) {
  const { state, saveState, h } = home;
  home.garden = null; // what plants.js says, once you look
  home.gardenThere = false; // there's something to plant: the tab shows

  async function loadGarden() {
    if (state.view !== "garden") {
      const { any } = (await BYT_ACCOUNT.send({ type: "garden", brief: true }).catch(() => null)) || {};
      home.gardenThere = !!any;
      return;
    }
    const g = await BYT_ACCOUNT.send({ type: "garden" }).catch(() => null);
    if (g && g.ok) take(g);
    else if (!home.garden) state.view = "home";
  }
  function take(g) {
    home.garden = g;
    home.gardenThere = true;
    // "": you're looking at the whole garden.
    if (state.plant === undefined && g.plants.length === 1) state.plant = g.plants[0].id;
    if (state.plant && !g.plants.some((p) => p.id === state.plant)) state.plant = "";
  }
  let working = false;
  async function act(what, undo) {
    if (working) return null;
    working = true;
    const g = await BYT_ACCOUNT.send({ type: "gardenDo", ...what }).catch(() => null);
    working = false;
    if (!g || !g.ok) {
      BYT_UI.toast("That didn't work. Reload the page and try again.");
      return null;
    }
    take(g);
    if (!g.done) BYT_UI.toast("The garden has changed since. Here it is as it is now.");
    else if (undo) BYT_UI.toast(undo.text, () => act(undo.back));
    home.render();
    return g.done;
  }
  function look(plant, top) {
    state.plant = plant;
    saveState();
    if (top && innerWidth <= 1000) home.renderTop();
    else home.render();
  }
  const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const button = (label, className, onclick, more) => h("button", { type: "button", className, onclick, ...more }, label);

  // ---------- The drawing ----------
  const NS = "http://www.w3.org/2000/svg";
  function s(tag, attrs, ...children) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
    el.append(...children.flat().filter(Boolean));
    return el;
  }
  const n1 = (x) => x.toFixed(1);
  function path(pts) {
    let d = `M${n1(pts[0][0])} ${n1(pts[0][1])}`;
    for (let i = 1; i < pts.length - 1; i++) d += `Q${n1(pts[i][0])} ${n1(pts[i][1])} ${n1((pts[i][0] + pts[i + 1][0]) / 2)} ${n1((pts[i][1] + pts[i + 1][1]) / 2)}`;
    const last = pts[pts.length - 1];
    return `${d}L${n1(last[0])} ${n1(last[1])}`;
  }
  function drawPlant(p, d) {
    const lines = d.stems.map((x) => [path(x.pts), x.w]);
    const leaves = d.leaves.map(({ x, y, a }) => {
      const [dx, dy] = [Math.cos(a), Math.sin(a)];
      return `M${n1(x)} ${n1(y)}Q${n1(x + dx * 3 - dy * 2)} ${n1(y + dy * 3 + dx * 2)} ${n1(x + dx * 6.5)} ${n1(y + dy * 6.5)}Q${n1(x + dx * 3 + dy * 2)} ${n1(y + dy * 3 - dx * 2)} ${n1(x)} ${n1(y)}Z`;
    });
    const tips = d.tips.map((t) => {
      if (t.kind === "ring") return Array.from({ length: Math.min(t.rings, 3) }, (_, i) => s("circle", { cx: n1(t.x), cy: n1(t.y), r: 3 + i * 2, class: "ring" }));
      if (t.kind === "growing") return s("circle", { cx: n1(t.x), cy: n1(t.y), r: 2, class: "tip" });
      const a = (t.a || 0) + Math.PI / 2;
      return [-1.7, 1.7].map((o) => s("circle", { cx: n1(t.x + Math.cos(a) * o), cy: n1(t.y + Math.sin(a) * o), r: 1, class: "bud" }));
    });
    return s(
      "g",
      { class: `byt-g-plant${p.asleep ? " asleep" : ""}${state.plant && state.plant !== p.id ? " far" : ""}`, transform: `translate(${n1(d.x - d.cx)} ${n1(d.y - d.cy)})`, style: `--c:${p.colour}`, "data-plant": p.id },
      s("g", { class: "patch" }, lines.map(([l]) => s("path", { d: l }))),
      lines.map(([l, w]) => s("path", { d: l, class: "stem", "stroke-width": w })),
      s("path", { d: leaves.join(""), class: "leaf" }),
      tips.flat(),
      s("circle", { cx: 0, cy: 0, r: 4.2, class: "heart" }),
      s("path", { d: "M0 -2V2", class: "heart-line" })
    );
  }
  let shownBox = null; // where the drawing was looking, for a glide to the next
  function drawing(g) {
    const drawn = BYT_DRAW.garden(g.plants);
    const box = (list) => {
      const x0 = Math.min(...list.map((d) => d.x - d.r));
      const x1 = Math.max(...list.map((d) => d.x + d.r));
      const y0 = Math.min(...list.map((d) => d.y - d.r));
      const y1 = Math.max(...list.map((d) => d.y + d.r));
      // A young plant stays small: it has room to grow.
      const w = Math.max(x1 - x0, 210);
      const t = Math.max(y1 - y0, 170) + 14;
      return [(x0 + x1 - w) / 2, (y0 + y1 + 10 - t) / 2, w, t];
    };
    const one = drawn.find((d) => d.id === state.plant);
    const to = box(one ? [one] : drawn);
    const svg = s("svg", { class: "byt-g-svg", role: "img", "aria-label": g.plants.map((p) => p.name).join(", ") }, g.plants.map((p, i) => drawPlant(p, drawn[i])));
    const names = g.plants.map((p, i) => {
      const t = s("text", { x: n1(drawn[i].x), y: n1(drawn[i].y + drawn[i].r - 6), class: `byt-g-name${state.plant && state.plant !== p.id ? " far" : ""}`, "data-plant": p.id });
      t.textContent = p.name;
      return t;
    });
    svg.append(...names);
    svg.addEventListener("click", (e) => {
      const at = e.target.closest("[data-plant]");
      if (at && at.dataset.plant !== state.plant) look(at.dataset.plant, true);
    });
    const set = (b) => {
      svg.setAttribute("viewBox", b.map(n1).join(" "));
      // Names keep their size on the screen.
      const r = svg.getBoundingClientRect();
      if (r.width) svg.style.setProperty("--px", n1(100 * Math.max(b[2] / r.width, b[3] / r.height)));
    };
    let at = shownBox || to;
    new ResizeObserver(() => set(at)).observe(svg);
    const from = shownBox;
    shownBox = to;
    set(at);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const began = performance.now();
    const step = (now) => {
      if (!svg.isConnected) return;
      const t = !from || still ? 1 : Math.min(1, Math.max(0, now - began) / 450);
      const ease = 1 - (1 - t) ** 3;
      set((at = from ? to.map((x, i) => from[i] + (x - from[i]) * ease) : to));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return h("div", { className: "byt-g-map" }, svg, state.plant ? button("Your garden", "byt-g-quiet byt-g-all", () => look("")) : null);
  }

  // ---------- Videos ----------
  const minutes = (v) => (v.sec ? `${Math.max(1, Math.round(v.sec / 60))} min` : "");
  const line = (v) => [v.of ? `part ${v.part} of ${v.of}` : "", v.channel, minutes(v)].filter(Boolean).join(" · ");
  const href = (v) => `/watch?v=${encodeURIComponent(v.go)}`;
  function nextCard(v) {
    return h(
      "div",
      { className: "byt-g-next" },
      h("a", { className: "byt-g-thumb", href: href(v), tabIndex: -1, "aria-hidden": "true" }, h("img", { src: `https://i.ytimg.com/vi/${encodeURIComponent(v.go)}/mqdefault.jpg`, alt: "", onerror: (e) => e.target.remove() })),
      h("div", null, h("div", { className: "byt-g-kick" }, "Next"), h("a", { className: "byt-g-title", href: href(v) }, v.title), h("div", { className: "byt-g-line" }, line(v)), h("a", { className: "byt-g-go", href: href(v) }, v.started ? "Go on watching" : "Watch"))
    );
  }
  function row(p, ch, v) {
    return h(
      "li",
      { className: v.watched ? "watched" : "" },
      h("i", { className: "byt-g-leaf", title: v.watched ? "You watched this" : "" }),
      h("span", { className: "byt-g-what" }, h("a", { href: href(v), title: v.title }, v.title), h("small", null, line(v))),
      v.watched ? null : button("Not for me", "byt-g-quiet byt-g-not", () => act({ do: "skipVideo", id: p.id, ch: ch.id, video: v.id }, { text: "Left out of your garden.", back: { do: "unskipVideo", id: p.id, ch: ch.id, video: v.id } }), { "aria-label": `Not for me: ${v.title}` })
    );
  }

  // ---------- The story beside the drawing ----------
  function chapterNow(p, ch) {
    const videos = ch.parts.flatMap((x) => x.videos);
    const next = videos.find((v) => v.id === ch.next);
    return [
      ch.story ? h("p", { className: "byt-g-story" }, ch.story) : null,
      h("h2", { className: "byt-g-q" }, ch.q),
      ch.ripe
        ? h("div", { className: "byt-g-ripe" }, h("p", null, next ? "You've watched something in every part. Finish this round, or stay a little longer." : "You've been through all of it. This round can end here."), button("Finish this round", "byt-g-go", () => act({ do: "finish", id: p.id, ch: ch.id })))
        : null,
      next ? nextCard(next) : null,
      !next && !ch.ripe ? h("p", { className: "byt-g-note" }, "Nothing is left to watch here. Finish the round, or let the question wait for new videos.") : null,
      ...ch.parts.map((x, i) =>
        h(
          "section",
          { className: `byt-g-part${x.skip ? " skip" : ""}` },
          h("header", null, h("h3", null, x.name), button(x.skip ? "Bring back" : "Skip this part", "byt-g-quiet", () => act({ do: "skipPart", id: p.id, ch: ch.id, part: i }))),
          x.skip ? null : h("ul", null, x.videos.map((v) => row(p, ch, v)))
        )
      ),
      h(
        "div",
        { className: "byt-g-ways" },
        ch.leaves && !ch.ripe ? button("Finish this round", "byt-g-quiet", () => act({ do: "finish", id: p.id, ch: ch.id })) : null,
        button("Keep looking", "byt-g-quiet", () => act({ do: "wait", id: p.id, ch: ch.id }), { title: "A good question, but not these videos: it waits, and Sprout keeps an eye out for better ones" })
      ),
      h("p", { className: "byt-g-note" }, "Keep looking: when the question is good but these videos aren't. It waits on the plant until Sprout comes across better ones."),
    ];
  }
  function chooseNext(p) {
    if (!p.next.length) return [h("h2", { className: "byt-g-q" }, "Nothing to do here for now"), h("p", { className: "byt-g-story" }, "The next chapter comes when enough new videos belong together. Sprout looks for them among what YouTube shows you.")];
    return [
      h("h2", { className: "byt-g-q" }, p.next.length > 1 ? "Where do you want to go next?" : "This is where it could go next"),
      h("div", { className: "byt-g-pick" }, p.next.map((c) => h("button", { type: "button", onclick: () => act({ do: "pick", id: p.id, ch: c.id }) }, h("b", null, c.q), h("small", null, c.parts.join(" · "))))),
    ];
  }
  function waitingBox(p, ch, free) {
    const found = ch.found.length > 0;
    return h(
      "div",
      { className: `byt-g-wait${found ? " found" : ""}` },
      h("div", { className: "byt-g-kick" }, found ? "You were waiting for this one" : "Waiting for videos"),
      h("b", null, ch.q),
      found ? h("ul", null, ch.found.map((v) => h("li", null, h("i", { className: "byt-g-leaf" }), h("span", { className: "byt-g-what" }, h("a", { href: href(v) }, v.title), h("small", null, line(v)))))) : null,
      !found && ch.long ? h("p", { className: "byt-g-note" }, "Nothing has come by in two weeks. A search of your own may help.") : null,
      h("div", { className: "byt-g-ways" }, free ? button("Go on with this one", "byt-g-quiet", () => act({ do: "resume", id: p.id, ch: ch.id })) : null, h("a", { className: "byt-g-quiet", href: `/results?search_query=${encodeURIComponent(ch.search)}` }, "Search YouTube"))
    );
  }
  function been(p, ch) {
    const watched = ch.parts.flatMap((x) => x.videos).filter((v) => v.watched);
    return h("details", { className: "byt-g-been" }, h("summary", null, h("i", { className: "byt-g-ring" }), ch.q), h("ul", null, watched.map((v) => h("li", { className: "watched" }, h("i", { className: "byt-g-leaf" }), h("span", { className: "byt-g-what" }, h("a", { href: href(v) }, v.title), h("small", null, line(v)))))));
  }
  function care(g, p) {
    return h(
      "footer",
      { className: "byt-g-care" },
      h("div", { className: "byt-g-colours", role: "group", "aria-label": "Colour" }, g.colours.map((c) => h("button", { type: "button", className: c === p.colour ? "on" : "", style: `background:${c}`, "aria-label": `Colour ${g.colours.indexOf(c) + 1}`, "aria-pressed": String(c === p.colour), onclick: () => act({ do: "colour", id: p.id, colour: c }) }))),
      p.asleep ? null : button("Let it sleep", "byt-g-quiet", () => act({ do: "sleep", id: p.id }, { text: `${p.name} sleeps. Everything on it stays.`, back: { do: "wake", id: p.id } })),
      button("Remove", "byt-g-quiet", () => act({ do: "remove", id: p.id }, { text: `${p.name} is out of your garden. Plant it again within 30 days and it's as you left it.`, back: { do: "restore", id: p.id } }))
    );
  }
  function story(g, p) {
    const now = p.chapters.find((c) => c.state === "growing");
    const waiting = p.chapters.filter((c) => c.state === "waiting");
    const done = p.chapters.filter((c) => c.state === "done").reverse();
    return h(
      "aside",
      { className: "byt-g-panel", style: `--c:${p.colour}` },
      h("div", { className: "byt-g-crumb" }, h("i", { className: "byt-g-dot" }), h("h1", null, p.name)),
      ...(p.asleep
        ? [
            h("h2", { className: "byt-g-q" }, "Asleep"),
            h("p", { className: "byt-g-story" }, g.awake < g.most ? "Everything on it stays as you left it." : `Everything on it stays as you left it. ${count(g.most, "plant")} grow at a time: let another one sleep to wake it.`),
            g.awake < g.most ? button("Wake it up", "byt-g-go", () => act({ do: "wake", id: p.id })) : null,
          ]
        : [...waiting.filter((c) => c.found.length).map((c) => waitingBox(p, c, !now)), ...(now ? chapterNow(p, now) : chooseNext(p)), ...waiting.filter((c) => !c.found.length).map((c) => waitingBox(p, c, !now))]),
      done.length ? h("section", { className: "byt-g-past" }, h("h3", null, "Where you've been"), done.map((c) => been(p, c))) : null,
      care(g, p)
    );
  }

  // ---------- Seeds ----------
  function seeds(g) {
    const ready = g.seeds.filter((x) => x.ready);
    const names = (list) => list.map((x) => x.name).join(", ");
    const looked = g.seeds.filter((x) => !x.ready && x.looked);
    const coming = g.seeds.filter((x) => !x.ready && !x.looked);
    return [
      h(
        "div",
        { className: "byt-g-seeds" },
        ready.map((x) =>
          h(
            "article",
            null,
            h("h3", null, x.name),
            h("p", null, x.before ? "You had this one. It comes back as you left it." : x.q),
            button("Plant it", "byt-g-go", async () => {
              state.plant = x.id;
              if (await act({ do: "plant", id: x.id })) saveState(), home.renderTop();
            }, { "aria-label": `Plant ${x.name}` })
          )
        )
      ),
      coming.length ? h("p", { className: "byt-g-note" }, `Sprout is still reading these when your computer is quiet: ${names(coming)}.`) : null,
      looked.length ? h("p", { className: "byt-g-note" }, `Not ready yet: ${names(looked)}. Their videos don't answer one question together so far.`) : null,
    ];
  }
  function empty(g) {
    const ready = g.seeds.some((x) => x.ready);
    return h(
      "div",
      { className: "byt-g-empty" },
      s("svg", { viewBox: "0 0 200 46", class: "byt-g-ground", "aria-hidden": "true" }, s("path", { d: "M4 40Q50 30 100 36T196 38" }), s("path", { d: "M100 35V24M100 26C100 19 105 15 113 14 113 21 108 26 100 26M100 29C100 24 96 20 89 20 89 26 93 29 100 29" })),
      h("h1", null, ready ? "What do you want to grow in?" : "Your garden is still empty"),
      h("p", { className: "byt-g-story" }, ready ? "Plant one to three. Each one grows only from what you really watch, one question at a time." : "Seeds show up here once Sprout has found enough good videos that belong together."),
      seeds(g)
    );
  }
  function overview(g) {
    const room = g.most - g.awake;
    return h(
      "aside",
      { className: "byt-g-panel" },
      h("h1", { className: "byt-g-q" }, "Your garden"),
      h(
        "div",
        { className: "byt-g-pick" },
        g.plants.map((p) => {
          const now = p.chapters.find((c) => c.state === "growing");
          const found = !p.asleep && p.chapters.some((c) => c.state === "waiting" && c.found.length);
          return h("button", { type: "button", style: `--c:${p.colour}`, onclick: () => look(p.id, true) }, h("b", null, h("i", { className: "byt-g-dot" }), p.name), h("small", null, p.asleep ? "Asleep" : found ? "You were waiting for this one" : now ? now.q : p.next.length ? "Ready for its next chapter" : "Resting until new videos come"));
        })
      ),
      g.seeds.length ? (room > 0 ? h("details", { className: "byt-g-more" }, h("summary", null, "Plant another"), seeds(g)) : h("p", { className: "byt-g-note" }, `${count(g.most, "plant")} grow at a time. Let one sleep to plant another.`)) : null
    );
  }
  function gardenView() {
    const g = home.garden;
    if (!g) return h("div", { className: "byt-g" }, h("p", { className: "byt-g-note" }, "Looking at your garden…"));
    if (!g.plants.length) return (shownBox = null), h("div", { className: "byt-g" }, empty(g));
    const p = g.plants.find((x) => x.id === state.plant);
    return h("div", { className: "byt-g two" }, drawing(g), p ? story(g, p) : overview(g));
  }
  // A sprout in the ground.
  const PLANT_ICON = ["M12 20v-9", "M12 11.5C12 7.5 15 5 19.5 4.6c0 4.4-3 6.9-7.5 6.9z", "M12 15c0-3.2-2.4-5.2-6.6-5.4C5.2 12.9 7.7 15 12 15z", "M5 20h14"];

  Object.assign(home, { loadGarden, gardenView, PLANT_ICON });
})(BYT_HOME);
