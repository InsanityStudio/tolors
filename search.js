/* ==================================================================
   TOLORS search engine: parsing, indexing, matching and ranking.

   Kept separate from script.js (which only does the page UI) so the
   exact same code runs in the browser and in the Node test suite
   (tests/search.test.js). No dependencies, no build step.

   How a text query is matched:
     1. The query and every entry are normalised the same way: lowercase,
        accents removed, apostrophes dropped, other punctuation (quotes,
        hyphens, brackets...) treated as a space.
     2. The query is split into words. Every word must be found in the
        entry (ID, title or full body), in any order. Common filler words
        ("the", "of", "a"...) are optional unless they are all you typed.
     3. A query word matches an entry word when it is the same word, the
        same word in another simple form (block/blocks, censor/censoring,
        remove/removed), or the start of the word (so results appear while
        you are still typing: "clo" -> "cloud", "clone").
     4. Only if a word of 5+ letters matches nothing at all in the list is
        it treated as a typo and allowed to differ by one letter (two for
        9+ letters), e.g. "fourm" -> "forum".
     5. Results are ranked by where the words were found (title counts
        most, then the preview paragraph, then the rest of the entry),
        how exactly they matched, how rare each word is across the list,
        and whether the query appears as a whole phrase. Ties keep list
        order.
     6. If no entry contains every word, the entries matching the most
        words are shown instead and the page says so.

   Entry-number queries ("1.5", "10", "3.") keep the original behaviour:
   exact ID, then IDs starting with it, then IDs containing it, then
   entries mentioning that number in their title or text.
   ================================================================== */
(function (root) {
  'use strict';

  /* ----------------------------- BBCode ----------------------------- */
  function stripBBCode(text) {
    return text
      .replace(/\[scratchblocks\][\s\S]*?\[\/scratchblocks\]/g, '')
      .replace(/\[url(?:=[^\]]*)?\]/gi, '')
      .replace(/\[\/url\]/gi, '')
      .replace(/\[img\][\s\S]*?\[\/img\]/gi, '')
      .replace(/\[\/?b\]/gi, '')
      .replace(/\[\/?i\]/gi, '')
      .replace(/\[\/?u\]/gi, '')
      .replace(/\[\/?small\]/gi, '')
      .replace(/\[color=[^\]]*\]/gi, '')
      .replace(/\[\/color\]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeHtml(s) {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ------------------------------ Parser ---------------------------- */
  function parseSuggestions(text) {
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    text = text.replace(/\n*\[URL's content end\]\s*$/, '');

    const startMarker = 'THE REJECTED SUGGESTIONS';
    const startIdx = text.indexOf(startMarker);
    if (startIdx === -1) return [];
    const relevant = text.slice(startIdx);

    const headerRegex = /\[b\](\d+\.\d+)\s+([\s\S]*?)\[\/b\]/g;
    const headers = [];
    let m;
    while ((m = headerRegex.exec(relevant)) !== null) {
      headers.push({
        id: m[1],
        title: stripBBCode(m[2].trim()),
        headerStart: m.index,
        headerLength: m[0].length
      });
    }

    const entries = [];
    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      const nextStart = (i + 1 < headers.length) ? headers[i + 1].headerStart : relevant.length;

      let rawBlock = relevant.slice(h.headerStart, nextStart).trimEnd();
      rawBlock = rawBlock.replace(/\s+\[big\]\[b\]\[u\][\s\S]*$/i, '').trimEnd();

      const content = rawBlock.slice(h.headerLength).trim();
      const paragraphs = content.split(/\n\s*\n/);
      const preview = stripBBCode(paragraphs[0] || '');
      const rest = stripBBCode(paragraphs.slice(1).join('\n\n'));

      const bbcode =
        '[quote=The Informal and Unofficial List of Rejected Suggestions]' +
        rawBlock +
        ' [p][url=https://scratch.mit.edu/discuss/topic/896403/][small][b]View source[/b][/small][/url][small][/p][/quote]';

      entries.push({
        id: h.id,
        title: h.title,
        text: preview,
        rest: rest,
        bbcode: bbcode,
        _titleHtml: escapeHtml(h.title),
        _textHtml: escapeHtml(preview)
      });
    }

    return entries;
  }

  /* -------------------------- Normalisation ------------------------- */
  // A token is a dotted number ("1.4", "2.0") or a run of letters/digits.
  const TOKEN_RE = /\d+(?:\.\d+)+|[\p{L}\p{N}]+/gu;
  // Hyphenated words are also indexed joined ("short-form" -> "shortform").
  const HYPHEN_RE = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+/gu;
  const APOSTROPHES = /['‘’ʼ`]/g;

  function normalize(s) {
    return s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(APOSTROPHES, '');
  }

  function tokenize(s) {
    return normalize(s).match(TOKEN_RE) || [];
  }

  function hyphenJoins(s) {
    const out = [];
    const m = normalize(s).match(HYPHEN_RE);
    if (m) for (const w of m) out.push(w.replace(/-/g, ''));
    return out;
  }

  // Light, symmetric suffix stripping. It does not need to produce real
  // words, only to map simple variants of a word to the same key.
  function stem(w) {
    if (w.length <= 3 || /\d/.test(w)) return w;
    let s = w;
    if (s.endsWith('ies') && s.length > 4) s = s.slice(0, -3) + 'y';
    else if (/(?:ss|x|z|ch|sh)es$/.test(s)) s = s.slice(0, -2);
    else if (s.endsWith('s') && !/(?:ss|us|is)$/.test(s)) s = s.slice(0, -1);

    let cut = false;
    if (s.endsWith('ing') && s.length >= 6) { s = s.slice(0, -3); cut = true; }
    else if (s.endsWith('ed') && s.length >= 5) { s = s.slice(0, -2); cut = true; }
    if (cut && /([^aeiouylsz])\1$/.test(s)) s = s.slice(0, -1);   // banned -> ban
    if (s.length >= 4 && s.endsWith('e')) s = s.slice(0, -1);      // remove -> remov
    return s;
  }

  const STOPWORDS = new Set((
    'a an the and or of to in on at for by with from as is are be been was were it its ' +
    'this that these those i you me my your we our they their them he she his her ' +
    'can could would should will do does did not no so if than then there here ' +
    'about into over what which who how why when where'
  ).split(' '));

  const isNumberQuery = (q) => /^\d+(?:\.\d*)?$/.test(q);

  /* ---------------------------- Indexing ---------------------------- */
  // Adds token sets to each entry and returns an index object.
  function buildIndex(entries) {
    const vocab = new Map(); // token -> stem
    const addAll = (set, tokens) => {
      for (const t of tokens) {
        set.add(t);
        if (!vocab.has(t)) vocab.set(t, stem(t));
      }
    };
    for (const e of entries) {
      e._idLower = e.id.toLowerCase();
      e._title = new Set(); e._text = new Set(); e._rest = new Set();
      addAll(e._title, tokenize(e.title).concat(hyphenJoins(e.title)));
      addAll(e._text, tokenize(e.text).concat(hyphenJoins(e.text)));
      addAll(e._rest, tokenize(e.rest || '').concat(hyphenJoins(e.rest || '')));
      e._titleSeq = ' ' + tokenize(e.title).join(' ') + ' ';
      e._bodySeq = ' ' + tokenize(e.text + ' ' + (e.rest || '')).join(' ') + ' ';
    }
    return { entries: entries, vocab: vocab };
  }

  /* ---------------------------- Matching ---------------------------- */
  // Damerau-Levenshtein (optimal string alignment), stops early past max.
  function editDistance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const n = a.length, m = b.length;
    let prev2 = null, prev = new Array(m + 1), cur;
    for (let j = 0; j <= m; j++) prev[j] = j;
    for (let i = 1; i <= n; i++) {
      cur = new Array(m + 1);
      cur[0] = i;
      let rowMin = i;
      for (let j = 1; j <= m; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          v = Math.min(v, prev2[j - 2] + 1);
        }
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) return max + 1;
      prev2 = prev; prev = cur;
    }
    return prev[m];
  }

  const Q_EXACT = 3, Q_STEM = 2.6, Q_PREFIX = 2, Q_TYPO = 1;

  // For one query word: Map of matching vocabulary token -> match quality.
  function termMatches(term, vocab) {
    const out = new Map();
    const hasDigit = /\d/.test(term);
    const st = stem(term);
    for (const [tok, tokStem] of vocab) {
      let q = 0;
      if (tok === term) q = Q_EXACT;
      else if (!hasDigit && tokStem === st) q = Q_STEM;
      else if (tok.startsWith(term)) q = Q_PREFIX;
      if (q) out.set(tok, q);
    }
    if (out.size === 0 && !hasDigit && term.length >= 5) {
      const max = term.length >= 9 ? 2 : 1;
      for (const tok of vocab.keys()) {
        if (/\d/.test(tok)) continue;
        if (editDistance(term, tok, max) <= max) out.set(tok, Q_TYPO);
      }
    }
    return out;
  }

  function bestIn(set, matches) {
    let best = 0;
    if (set.size < matches.size) {
      for (const t of set) { const q = matches.get(t); if (q > best) best = q; }
    } else {
      for (const [t, q] of matches) if (q > best && set.has(t)) best = q;
    }
    return best;
  }

  const W_TITLE = 4, W_TEXT = 1.5, W_REST = 1;

  /* ---------------------------- Searching --------------------------- */
  // Returns { results: [{ entry, badge }], partial, highlight }.
  //   badge: 'exact' | 'id' | 'title' | ''
  //   partial: true when no entry matched every word (closest shown)
  //   highlight: Set of normalised tokens to highlight in title/text
  function search(index, rawQuery) {
    const entries = index.entries;
    let query = rawQuery.toLowerCase().trim();
    if (query.startsWith('#')) query = query.slice(1).trim();
    if (query === '') {
      return { results: entries.map((e) => ({ entry: e, badge: '' })), partial: false, highlight: new Set() };
    }

    if (isNumberQuery(query)) return searchNumber(index, query);

    const words = [];
    for (const t of tokenize(query)) if (!words.includes(t)) words.push(t);
    if (words.length === 0) return { results: [], partial: false, highlight: new Set() };
    // Joined hyphen forms ("shortform" from "short-form") are bonus words only.
    const joined = hyphenJoins(query).filter((t) => !words.includes(t));

    const content = words.filter((t) => !STOPWORDS.has(t));
    const reqWords = content.length ? content : words;
    const optWords = (content.length ? words.filter((t) => STOPWORDS.has(t)) : []).concat(joined);

    const req = reqWords.map((t) => ({ t, m: termMatches(t, index.vocab) }));
    const opt = optWords.map((t) => ({ t, m: termMatches(t, index.vocab) }));

    const phrase = ' ' + tokenize(query).join(' ') + ' ';
    const multiWord = tokenize(query).length > 1;

    // Pass 1: best weighted match of every required word in every entry.
    const hits = [];
    const df = new Array(req.length).fill(0);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const best = new Array(req.length);
      const titleHit = new Array(req.length);
      let any = false;
      for (let k = 0; k < req.length; k++) {
        const m = req[k].m;
        const qt = e._idLower === req[k].t ? Q_EXACT : bestIn(e._title, m);
        best[k] = Math.max(qt * W_TITLE, bestIn(e._text, m) * W_TEXT, bestIn(e._rest, m) * W_REST);
        titleHit[k] = qt > 0;
        if (best[k] > 0) { df[k]++; any = true; }
      }
      if (any) hits.push({ i, e, best, titleHit });
    }

    // Rarer words say more about which entry is meant ("ban vpn": "vpn"
    // appears in one entry, "ban" in many), so they weigh more.
    const N = entries.length;
    const idf = df.map((d) => 1 + Math.log((N + 1) / (d + 1)));

    // Pass 2: score.
    const scored = [];
    for (const { i, e, best, titleHit } of hits) {
      let score = 0, matched = 0, inTitle = 0;
      for (let k = 0; k < req.length; k++) {
        if (best[k] > 0) { matched++; score += best[k] * idf[k]; if (titleHit[k]) inTitle++; }
      }
      for (const { m } of opt) {
        score += 0.25 * Math.max(bestIn(e._title, m) * W_TITLE, bestIn(e._text, m) * W_TEXT, bestIn(e._rest, m) * W_REST);
      }
      const allInTitle = inTitle === req.length && req.length > 0;
      if (multiWord && e._titleSeq.includes(phrase)) score += 8;
      else if (multiWord && e._bodySeq.includes(phrase)) score += 3;
      if (allInTitle) score += 4;
      if (e._titleSeq === phrase) score += 10;
      scored.push({ i, e, score, matched, allInTitle });
    }

    let pool = scored.filter((s) => s.matched === req.length);
    let partial = false;
    if (pool.length === 0 && req.length > 1 && scored.length > 0) {
      pool = scored;
      partial = true;
    }
    // Full matches all have matched === req.length, so this only orders the
    // partial fallback by how many words matched before score.
    pool.sort((a, b) => (b.matched - a.matched) || (b.score - a.score) || (a.i - b.i));

    const highlight = new Set();
    for (const { m } of req.concat(opt)) for (const t of m.keys()) highlight.add(t);

    return {
      results: pool.map((s) => ({ entry: s.e, badge: s.allInTitle ? 'title' : '' })),
      partial: partial,
      highlight: highlight
    };
  }

  function hasPrefix(set, p) {
    for (const t of set) if (t.startsWith(p)) return true;
    return false;
  }

  // Entry-number queries: same tiers and order as the original quoter.
  // Title/text hits are numbers starting with the query ("30" -> "300").
  function searchNumber(index, query) {
    const entries = index.entries;
    const tiers = [[], [], [], [], []];
    const num = query.replace(/\.$/, '');
    for (const e of entries) {
      const id = e._idLower;
      let t = -1;
      if (id === query) t = 0;
      else if (id.startsWith(query)) t = 1;
      else if (id.includes(query)) t = 2;
      else if (hasPrefix(e._title, num)) t = 3;
      else if (hasPrefix(e._text, num) || hasPrefix(e._rest, num)) t = 4;
      if (t >= 0) tiers[t].push(e);
    }
    const badges = ['exact', 'id', 'id', 'title', ''];
    const results = [];
    tiers.forEach((list, t) => { for (const e of list) results.push({ entry: e, badge: badges[t] }); });
    const hl = new Set();
    for (const tok of index.vocab.keys()) if (tok.startsWith(num)) hl.add(tok);
    return { results: results, partial: false, highlight: hl };
  }

  /* --------------------------- Highlighting ------------------------- */
  const DISPLAY_WORD_RE = /\d+(?:\.\d+)+|[\p{L}\p{N}\p{M}'‘’ʼ`]+/gu;

  // Escapes text and wraps every word whose normalised form is in `set`.
  function highlight(text, set) {
    if (!set || set.size === 0) return escapeHtml(text);
    let out = '', last = 0, m;
    DISPLAY_WORD_RE.lastIndex = 0;
    while ((m = DISPLAY_WORD_RE.exec(text)) !== null) {
      const toks = tokenize(m[0]);
      if (toks.some((t) => set.has(t))) {
        out += escapeHtml(text.slice(last, m.index)) +
               '<mark class="search-highlight">' + escapeHtml(m[0]) + '</mark>';
        last = m.index + m[0].length;
      }
    }
    return out + escapeHtml(text.slice(last));
  }

  const api = {
    stripBBCode, escapeHtml, parseSuggestions, normalize, tokenize, stem,
    editDistance, buildIndex, search, highlight
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TolorsSearch = api;
})(typeof self !== 'undefined' ? self : this);
