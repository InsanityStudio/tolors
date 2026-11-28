let suggestionsData = [];

const headerSearchInput = document.getElementById('headerSearchInput');
const appSearchInput = document.getElementById('appSearchInput');
const resultsList = document.getElementById('resultsList');
const resultsCount = document.getElementById('resultsCount');
const themeToggle = document.getElementById('themeToggle');
const toast = document.getElementById('copyToast');

/* ==================================================================
   THEME TOGGLE LOGIC
   ================================================================== */
function applyTheme(isDark) {
  if (isDark) {
    document.body.classList.add('dark-mode');
    themeToggle.textContent = 'Theme: Dark';
    try { localStorage.setItem('theme', 'dark'); } catch (e) {}
  } else {
    document.body.classList.remove('dark-mode');
    themeToggle.textContent = 'Theme: Light';
    try { localStorage.setItem('theme', 'light'); } catch (e) {}
  }
}

// The saved theme is applied by a tiny inline script in index.html before
// first paint (no light->dark flash), so nothing to do on boot here.

themeToggle.addEventListener('click', () => {
  const isDark = document.body.classList.contains('dark-mode');
  applyTheme(!isDark);
});

/* ==================================================================
   CTRL+F / CMD+F -> focus main search box, select text, jump to top
   (absorbs trackpad/wheel momentum so the page doesn't glide back down)
   ================================================================== */
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault();

    // Absorb trackpad/scroll-wheel momentum so the page doesn't keep
    // gliding downward after we jump to the top.
    const root = document.documentElement;
    const prevOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });

    setTimeout(() => {
      root.style.overflow = prevOverflow;
    }, 60);

    appSearchInput.focus();
    appSearchInput.select();
  }
});

/* ==================================================================
   Rendering & Sync
   ================================================================== */
const BADGES = {
  exact: '<span class="match-badge badge-exact">Exact ID</span>',
  id: '<span class="match-badge badge-id">ID match</span>',
  title: '<span class="match-badge badge-title">Title match</span>',
  '': ''
};

let searchIndex = null;    // built once from suggestionsData (see search.js)
let lastQuery = null;      // last query actually rendered
let defaultHtml = null;    // cached markup for the empty query
let shown = suggestionsData; // entries currently in the DOM (click lookup)

function renderResults(filterText = '') {
  const query = filterText.toLowerCase().trim();
  if (query === lastQuery) return;   // e.g. only a trailing space was typed
  lastQuery = query;

  let html;
  let total;
  let partial = false;

  if (query === '') {
    if (defaultHtml === null) {
      let h = '';
      for (let i = 0; i < suggestionsData.length; i++) {
        const it = suggestionsData[i];
        h += '<div class="suggestion-item" data-i="' + i + '"><div class="suggestion-id">' + it.id +
             '</div><div class="suggestion-title">' + it._titleHtml +
             '</div><div class="suggestion-text">' + it._textHtml + '</div></div>';
      }
      defaultHtml = h;
    }
    html = defaultHtml;
    shown = suggestionsData;
    total = suggestionsData.length;
  } else {
    const res = TolorsSearch.search(searchIndex, query);
    const hl = res.highlight;
    partial = res.partial;
    html = '';
    shown = [];
    for (let k = 0; k < res.results.length; k++) {
      const r = res.results[k];
      const it = r.entry;
      // ID is intentionally NOT highlighted; only title and text are.
      html += '<div class="suggestion-item" data-i="' + shown.length + '"><div class="suggestion-id">' + it.id + BADGES[r.badge] +
              '</div><div class="suggestion-title">' + TolorsSearch.highlight(it.title, hl) +
              '</div><div class="suggestion-text">' + TolorsSearch.highlight(it.text, hl) + '</div></div>';
      shown.push(it);
    }
    total = shown.length;
  }

  resultsCount.textContent = partial
    ? 'No entry contains every word. Showing ' + total + ' closest match' + (total === 1 ? '' : 'es')
    : total + ' entr' + (total === 1 ? 'y' : 'ies') + ' found';
  resultsList.innerHTML = html;   // one DOM write instead of N createElement/appendChild
}

// One delegated click listener instead of one per result (rebuilt every keystroke).
resultsList.addEventListener('click', (e) => {
  const el = e.target.closest('.suggestion-item');
  if (!el) return;
  const item = shown[+el.dataset.i];
  if (!item) return;
  navigator.clipboard.writeText(item.bbcode).then(() => {
    toast.style.display = 'block';
    setTimeout(() => {
      toast.style.display = 'none';
    }, 2000);
  }).catch(err => {
    console.error('Could not copy text: ', err);
  });
});

// Keeps both search bars identical. The inputs mirror instantly; the (heavier)
// result render is coalesced to at most once per frame so fast typing never
// queues up redundant DOM rebuilds.
let pendingVal = '';
let rafId = 0;
function syncSearch(val, immediate) {
  if (headerSearchInput.value !== val) headerSearchInput.value = val;
  if (appSearchInput.value !== val) appSearchInput.value = val;
  pendingVal = val;
  if (immediate) {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    renderResults(val);
    return;
  }
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    renderResults(pendingVal);
  });
}

headerSearchInput.addEventListener('input', (e) => syncSearch(e.target.value));
appSearchInput.addEventListener('input', (e) => syncSearch(e.target.value));

/* ==================================================================
   Boot
   ================================================================== */
async function init() {
  try {
    // The request was already fired from an inline script in <head>, so it has
    // been in flight since before this file even downloaded.
    const response = await (window.__tolorsData || fetch('scratch.mit.edu.txt'));
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const text = await response.text();

    suggestionsData = TolorsSearch.parseSuggestions(text);
    searchIndex = TolorsSearch.buildIndex(suggestionsData);

    if (suggestionsData.length === 0) {
      resultsCount.textContent = 'No entries found in scratch.mit.edu.txt';
      return;
    }

    // Honour anything typed while the data was loading, otherwise show the full list.
    syncSearch(appSearchInput.value || headerSearchInput.value || '', true);
  } catch (err) {
    resultsCount.textContent = 'Error loading data';
    resultsList.innerHTML = `<div style="padding:20px;color:#c00;line-height:1.6;font-size:13px;">
      <b>Could not load scratch.mit.edu.txt.</b><br><br>
      If you opened this page directly from your disk (<code>file://</code>), the browser blocks local <code>fetch()</code> requests. Serve it via a web server (GitHub Pages, <code>python -m http.server</code>, etc.).
      <br><br>
      <small style="color:#999;">Error: ${err.message}</small>
    </div>`;
  }
}

init();
