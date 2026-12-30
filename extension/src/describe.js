// How a video's description looks (Tom said yes, 2026-12-30): how long it is,
// whether it opens with an ad or a link, and its list of sections with times.
// Noted when a full check has the video's page open anyway, never by a visit
// of its own. It changes no score and nothing on the page: it's there to see
// whether descriptions can help sort the goals' garden. The notes (ds:<id>)
// stay in this browser and in its backup file, and are never shared.

(function (root) {
  const DESC = "ds:";
  const MAX_SECTIONS = 60;
  const MAX_TITLE = 100;
  const LINK = /https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|org|net|io|co|gg|tv|ly|pl|link|shop|store)\/\S/i;
  // An ad, or asking for something: a sponsor, a code, "subscribe", a shop.
  const AD = /\bsponsor|\bpromo\b|\b(promo|discount|coupon) ?code|\buse (my )?code\b|\bcode [A-Z0-9]{4,}\b.*%|\d ?% (off|discount|taniej)|\bfree trial\b|\bpaid (promotion|partnership)|\baffiliate|\bpatreon\b|\bmerch\b|\bsubscribe\b|\bbecome a member\b|\bjoin (this|the|my|our) channel\b|\bkod(em|u)? (rabatow|promocyjn)|\bzniżk|\brabat|\bsubskryb|współprac\S* reklamow/iu;

  const TIME = "(?:(\\d{1,2}):)?(\\d{1,2}):([0-5]\\d)";
  // "0:00 Intro", "- [1:02:03] Name", "(0:00 - 1:30) Intro", "1. 0:00 Intro"
  const FIRST = new RegExp(`^[^\\p{L}\\p{N}]*(?:\\d{1,2}[.)]\\s+)?[^\\p{L}\\p{N}]*${TIME}(?!\\d|:)(?:\\s*(?:-|–|—|to)\\s*(?:\\d{1,2}:)?\\d{1,2}:[0-5]\\d(?!\\d|:))?(.*)$`, "u");
  const LAST = new RegExp(`^(.*?[\\p{L}\\p{N}].*?)[\\s(\\[–—-]+${TIME}[\\s)\\].]*$`, "u"); // "Intro 0:00"
  const trim = (s) => s.replace(/^[^\p{L}\p{N}"'“‘¿¡#$(]+|[\s\-–—:|•·([]+$/gu, "").slice(0, MAX_TITLE);

  function timed(line) {
    let m = line.match(FIRST);
    if (m) return { at: (Number(m[1]) || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]), title: trim(m[4]) };
    m = line.match(LAST);
    if (m) return { at: (Number(m[2]) || 0) * 3600 + Number(m[3]) * 60 + Number(m[4]), title: trim(m[1]) };
    return null;
  }

  // The list of sections: three or more lines with a time, later and later,
  // with at most two other lines between them. The longest, if there are more.
  function sectionsOf(text) {
    let best = [];
    let run = [];
    let last = 0;
    let pos = 0;
    text.split("\n").forEach((line, n) => {
      const t = timed(line);
      if (t) {
        const goesOn = run.length && t.at > run[run.length - 1].at && n - last <= 3;
        run = goesOn ? run : [];
        run.push({ ...t, pos });
        last = n;
        if (run.length > best.length) best = run;
      }
      pos += line.length + 1;
    });
    return best.length >= 3 ? best : [];
  }

  // The first line that says something.
  function opening(text) {
    const line = text.split("\n").find((l) => /[\p{L}\p{N}]/u.test(l)) || "";
    return !line ? "empty" : AD.test(line) ? "ad" : LINK.test(line) ? "link" : "text";
  }

  // { len, open: "text" | "ad" | "link" | "empty", at, zero, n, sections, t }:
  // at is the place of the list's first letter, zero that it starts at 0:00
  // (only then does YouTube make chapters of it), n how many sections it has.
  function describe(description, now = Date.now()) {
    const text = String(description || "").replace(/\r\n?/g, "\n");
    const list = sectionsOf(text);
    return {
      len: text.trim().length,
      open: opening(text),
      ...(list.length ? { at: list[0].pos, zero: list[0].at === 0, n: list.length, sections: list.slice(0, MAX_SECTIONS).map((s) => s.title) } : {}),
      t: now,
    };
  }

  const middle = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
  // The totals for the log page. No titles: the log file may be passed on.
  function totals(notes) {
    const lists = notes.filter((d) => d.n && Array.isArray(d.sections)); // a damaged note mustn't stop the log page
    const count = (open) => notes.filter((d) => d.open === open).length;
    return {
      videos: notes.length,
      text: count("text"), ad: count("ad"), link: count("link"), empty: count("empty"),
      length: middle(notes.map((d) => d.len)),
      lists: lists.length,
      fromZero: lists.filter((d) => d.zero).length,
      named: lists.filter((d) => d.sections.filter(Boolean).length >= 3).length,
      sections: middle(lists.map((d) => d.n)),
      listAt: middle(lists.map((d) => d.at)),
    };
  }

  const api = { DESC, describe, totals };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BYT_DESCRIBE = api;
})(globalThis);
