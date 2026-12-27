'use strict';
const $ = (s) => document.querySelector(s);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const base = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const join = (d, n) => (d ? d + '/' + n : n);
const enc = new TextEncoder();

async function api(method, url, body) {
  const opt = { method };
  if (body !== undefined) opt.body = typeof body === 'string' ? body : JSON.stringify(body);
  const r = await fetch(url, opt);
  if (!r.ok) throw new Error((await r.text()).trim() || r.statusText);
  return (r.headers.get('content-type') || '').includes('json') ? r.json() : r.text();
}

let toastTimer;
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg; t.className = err ? 'err' : '';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), err ? 5000 : 2200);
}

const S = { root: '', sep: '/', config: {}, configPath: '' };
function setWindowTitle() {
  const ed = Ed.active();
  const t = (ed ? base(ed.path) + ' — ' : '') + S.root + ' — Sparky Terminal';
  document.title = t;
  if (window.setTitle) window.setTitle(t);
}

/* ---------------- modal prompt ---------------- */
function promptModal(label, value = '', hints = [], secret = false) {
  return new Promise((resolve) => {
    const m = $('#modal'), inp = $('#modalInput'), hint = $('#modalHint');
    $('#modalLabel').textContent = label;
    inp.type = secret ? 'password' : 'text';
    inp.value = value; hint.innerHTML = '';
    for (const x of hints) {
      const d = h('div', 'mi', x);
      d.onmousedown = (e) => { e.preventDefault(); done(x); };
      hint.appendChild(d);
    }
    m.classList.remove('hidden');
    inp.focus();
    const dot = value.lastIndexOf('.'), sl = value.lastIndexOf('/');
    inp.setSelectionRange(sl + 1, dot > sl + 1 ? dot : value.length);
    const prevFocus = document.activeElement;
    function done(v) {
      m.classList.add('hidden'); inp.onkeydown = null; m.onmousedown = null;
      if (secret) inp.value = '';
      resolve(v); if (v == null && prevFocus) prevFocus.focus?.();
    }
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(inp.value.trim() || null); }
      if (e.key === 'Escape') { e.preventDefault(); done(null); }
    };
    m.onmousedown = (e) => { if (e.target === m) done(null); };
  });
}

/* ---------------- context menu ---------------- */
function showMenu(menu, x, y, items) {
  menu.innerHTML = '';
  for (const it of items) {
    if (it === '-') { menu.appendChild(h('div', 'sep')); continue; }
    if (it.hint) { menu.appendChild(h('div', 'hint', it.hint)); continue; }
    const d = h('div', 'mi');
    d.appendChild(h('span', '', it.label));
    if (it.key) d.appendChild(h('span', 'k', it.key));
    d.onclick = () => { hideMenus(); it.run(); };
    menu.appendChild(d);
  }
  menu.classList.remove('hidden');
  if (x != null) {
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.min(x, innerWidth - r.width - 4) + 'px';
    menu.style.top = Math.min(y, innerHeight - r.height - 4) + 'px';
  }
}
function hideMenus() { $('#ctx').classList.add('hidden'); $('#profileMenu').classList.add('hidden'); }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.menu') && !e.target.closest('#profileBtn')) hideMenus(); });

/* ---------------- file tree ---------------- */
const Tree = {
  expanded: new Set(['']),
  cache: new Map(),
  sel: '',
  async load(dir) {
    try { this.cache.set(dir, await api('GET', '/api/list?path=' + encodeURIComponent(dir))); }
    catch { this.cache.delete(dir); this.expanded.delete(dir); }
  },
  async toggle(dir) {
    if (this.expanded.has(dir)) this.expanded.delete(dir);
    else { this.expanded.add(dir); if (!this.cache.has(dir)) await this.load(dir); }
    this.render();
  },
  async refresh(full) {
    let changed = false;
    const dirs = [...this.expanded];
    await Promise.all(dirs.map(async (d) => {
      const before = JSON.stringify(this.cache.get(d));
      await this.load(d);
      if (JSON.stringify(this.cache.get(d)) !== before) changed = true;
    }));
    if (changed || full) this.render();
  },
  async reveal(path) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      if (!this.expanded.has(d)) { this.expanded.add(d); if (!this.cache.has(d)) await this.load(d); }
    }
    this.sel = path; this.render();
    const row = $('#tree').querySelector(`[data-path="${CSS.escape(path)}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  },
  render() {
    const el = $('#tree'), st = el.scrollTop, frag = document.createDocumentFragment();
    const openSet = new Set(Ed.list.map((e) => e.path));
    const walk = (dir, depth) => {
      for (const e of this.cache.get(dir) || []) {
        const p = join(dir, e.name);
        const row = h('div', 'row' + (e.dir ? ' dir' : '') + (p === this.sel ? ' sel' : '') + (openSet.has(p) ? ' open' : ''));
        row.dataset.path = p; row.dataset.dir = e.dir ? '1' : '';
        row.style.paddingLeft = 6 + depth * 14 + 'px';
        const open = e.dir && this.expanded.has(p);
        row.appendChild(h('span', 'tw', e.dir ? (open ? '▾' : '▸') : ''));
        row.appendChild(h('span', 'nm', e.name));
        frag.appendChild(row);
        if (open) walk(p, depth + 1);
      }
    };
    walk('', 0);
    el.innerHTML = ''; el.appendChild(frag); el.scrollTop = st;
  },
  rows() { return [...$('#tree').querySelectorAll('.row')]; },
};

$('#tree').addEventListener('click', (e) => {
  const row = e.target.closest('.row'); if (!row) return;
  const p = row.dataset.path;
  Tree.sel = p;
  if (row.dataset.dir) Tree.toggle(p);
  else { Tree.render(); Ed.open(p); }
});
$('#tree').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const row = e.target.closest('.row');
  const p = row ? row.dataset.path : '';
  const isDir = row ? !!row.dataset.dir : true;
  const dir = isDir ? p : dirOf(p);
  if (row) { Tree.sel = p; Tree.render(); }
  const abs = S.root + (p ? S.sep + p.split('/').join(S.sep) : '');
  const items = [
    { label: 'New File…', run: () => fsNew('newfile', dir) },
    { label: 'New Folder…', run: () => fsNew('mkdir', dir) },
    { label: 'Open Terminal Here', run: () => Terms.create(0, { cwd: dir }) },
    '-',
    ...Projects.agents().map((a) => ({ label: a.name + ' Here', key: a.run, run: () => Terms.create(a.i, { cwd: dir }) })),
    { label: 'Custom Command Here…', run: () => Projects.custom({ cwd: dir }) },
  ];
  if (row) items.push('-',
    { label: 'Rename…', key: 'F2', run: () => fsRename(p) },
    { label: 'Delete', key: 'Del', run: () => fsDelete(p) },
    '-',
    { label: 'Copy Path', run: () => navigator.clipboard.writeText(abs) },
    { label: 'Copy Relative Path', run: () => navigator.clipboard.writeText(p) },
    { label: 'Paste Path into Terminal', run: () => Terms.paste(abs) });
  showMenu($('#ctx'), e.clientX, e.clientY, items);
});
$('#tree').addEventListener('keydown', (e) => {
  const rows = Tree.rows(); if (!rows.length) return;
  let i = rows.findIndex((r) => r.dataset.path === Tree.sel);
  const row = rows[i];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    i = Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    Tree.sel = rows[i].dataset.path; Tree.render();
    $('#tree').querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  } else if (row && e.key === 'Enter') {
    row.dataset.dir ? Tree.toggle(Tree.sel) : Ed.open(Tree.sel);
  } else if (row && e.key === 'ArrowRight' && row.dataset.dir && !Tree.expanded.has(Tree.sel)) Tree.toggle(Tree.sel);
  else if (row && e.key === 'ArrowLeft') {
    if (row.dataset.dir && Tree.expanded.has(Tree.sel)) Tree.toggle(Tree.sel);
    else if (dirOf(Tree.sel)) { Tree.sel = dirOf(Tree.sel); Tree.render(); }
  } else if (row && e.key === 'F2') fsRename(Tree.sel);
  else if (row && e.key === 'Delete') fsDelete(Tree.sel);
  else return;
  e.preventDefault();
});

async function fsNew(op, dir) {
  const name = await promptModal(op === 'mkdir' ? 'New folder in /' + dir : 'New file in /' + dir + '  (use a/b/c.txt for nested)', '');
  if (!name) return;
  const p = join(dir, name.replace(/\\/g, '/'));
  try {
    await api('POST', '/api/fs', { op, path: p });
    if (dir) Tree.expanded.add(dir);
    await Tree.refresh(true); await Tree.reveal(p);
    if (op === 'newfile') Ed.open(p);
  } catch (err) { toast(err.message, true); }
}
async function fsRename(p) {
  const to = await promptModal('Rename / move', p);
  if (!to || to === p) return;
  try {
    await api('POST', '/api/fs', { op: 'rename', path: p, to: to.replace(/\\/g, '/') });
    for (const ed of Ed.list) {
      if (ed.path === p || ed.path.startsWith(p + '/')) { ed.path = to + ed.path.slice(p.length); Ed.renderTabs(); }
    }
    await Tree.refresh(true); await Tree.reveal(to);
  } catch (err) { toast(err.message, true); }
}
async function fsDelete(p) {
  if (!confirm('Delete ' + p + ' ?')) return;
  try {
    await api('POST', '/api/fs', { op: 'delete', path: p });
    for (const ed of [...Ed.list]) if (ed.path === p || ed.path.startsWith(p + '/')) Ed.close(ed, true);
    await Tree.refresh(true);
  } catch (err) { toast(err.message, true); }
}

/* ---------------- search (files / text) ---------------- */
const Search = {
  mode: 'files', caseS: false, regex: false, files: null, filesAt: 0, items: [], sel: 0, timer: 0, seq: 0,
  setMode(m) {
    this.mode = m;
    $('#modeFiles').classList.toggle('on', m === 'files');
    $('#modeText').classList.toggle('on', m === 'text');
    $('#search').placeholder = m === 'files' ? 'Search files  (Ctrl+P)' : 'Search in files  (Ctrl+Shift+F)';
    this.run(true);
  },
  focus(m) {
    if (m) this.setMode(m);
    $('#app').classList.remove('noside');
    const s = $('#search'); s.focus(); s.select();
  },
  async getFiles() {
    if (!this.files || Date.now() - this.filesAt > 5000) {
      this.files = await api('GET', '/api/files'); this.filesAt = Date.now();
    }
    return this.files;
  },
  schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), this.mode === 'files' ? 40 : 250); },
  async run(now) {
    const q = $('#search').value;
    const showTree = !q.trim();
    $('#tree').classList.toggle('hidden', !showTree);
    $('#results').classList.toggle('hidden', showTree);
    if (showTree) return;
    const seq = ++this.seq;
    if (this.mode === 'files') {
      const files = await this.getFiles();
      if (seq !== this.seq) return;
      this.items = fuzzyFilter(q.trim(), files, 300);
      this.renderFiles(q.trim());
    } else {
      $('#results').innerHTML = '<div class="res-info">Searching…</div>';
      let res;
      try { res = await api('GET', `/api/grep?q=${encodeURIComponent(q)}&case=${this.caseS ? 1 : 0}&regex=${this.regex ? 1 : 0}`); }
      catch (err) { if (seq === this.seq) $('#results').innerHTML = `<div class="res-info">${esc(err.message)}</div>`; return; }
      if (seq !== this.seq) return;
      this.items = res.matches;
      this.renderText(q, res.truncated);
    }
  },
  renderFiles(q) {
    const el = $('#results'); el.innerHTML = '';
    if (!this.items.length) { el.innerHTML = '<div class="res-info">No matching files</div>'; return; }
    this.sel = 0;
    this.items.forEach((it, i) => {
      const row = h('div', 'row' + (i === 0 ? ' sel' : ''));
      row.style.paddingLeft = '10px';
      const nm = h('span', 'nm'), b = base(it.path), off = it.path.length - b.length;
      nm.innerHTML = highlightIdx(b, it.idx.filter((x) => x >= off).map((x) => x - off));
      row.appendChild(nm);
      row.appendChild(h('span', 'dirpart', dirOf(it.path)));
      row.onclick = () => { this.sel = i; this.open(); };
      el.appendChild(row);
    });
  },
  renderText(q, truncated) {
    const el = $('#results'); el.innerHTML = '';
    if (!this.items.length) { el.innerHTML = '<div class="res-info">No results</div>'; return; }
    let re;
    try { re = new RegExp(this.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), this.caseS ? 'g' : 'gi'); } catch { re = null; }
    const files = new Set(this.items.map((m) => m.path));
    el.appendChild(h('div', 'res-info', `${this.items.length}${truncated ? '+' : ''} results in ${files.size} files`));
    let last = null; this.sel = 0;
    this.items.forEach((m, i) => {
      if (m.path !== last) {
        last = m.path;
        const f = h('div', 'res-file', base(m.path));
        f.appendChild(h('span', 'dirpart', dirOf(m.path)));
        f.onclick = () => Ed.open(m.path);
        el.appendChild(f);
      }
      const row = h('div', 'res-line' + (i === 0 ? ' sel' : ''));
      row.appendChild(h('span', 'ln', String(m.line)));
      const tx = h('span', 'tx');
      const text = m.text.replace(/^\s+/, ''), trimmed = m.text.length - text.length;
      tx.innerHTML = markAll(text, re);
      row.appendChild(tx);
      row.dataset.trim = trimmed;
      row.onclick = () => { this.sel = i; this.open(); };
      el.appendChild(row);
    });
  },
  move(d) {
    const rows = $('#results').querySelectorAll(this.mode === 'files' ? '.row' : '.res-line');
    if (!rows.length) return;
    rows[this.sel]?.classList.remove('sel');
    this.sel = Math.max(0, Math.min(rows.length - 1, this.sel + d));
    rows[this.sel].classList.add('sel');
    rows[this.sel].scrollIntoView({ block: 'nearest' });
  },
  open() {
    const it = this.items[this.sel]; if (!it) return;
    if (this.mode === 'files') Ed.open(it.path);
    else Ed.open(it.path, it.line, it.col);
  },
};

function markAll(text, re) {
  if (!re) return esc(text);
  let out = '', last = 0, m;
  re.lastIndex = 0;
  while ((m = re.exec(text))) {
    if (!m[0].length) { re.lastIndex++; continue; }
    out += esc(text.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}
function highlightIdx(s, idx) {
  const set = new Set(idx); let out = '';
  for (let i = 0; i < s.length; i++) out += set.has(i) ? `<mark>${esc(s[i])}</mark>` : esc(s[i]);
  return out;
}
// Subsequence fuzzy match with bonuses for word starts, consecutive runs and basename hits.
function fuzzyScore(q, s) {
  const sl = s.toLowerCase(), bstart = s.lastIndexOf('/') + 1;
  // prefer matching inside the basename: try from the basename first
  let idx = [], score = 0, si = 0, prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const c = q[qi];
    if (c === ' ') continue;
    let found = sl.indexOf(c, si);
    if (found < 0) return null;
    // look for a better (word-start) occurrence nearby
    const ws = findWordStart(sl, s, c, si);
    if (ws >= 0 && ws !== found && (found !== prev + 1)) found = ws;
    let sc = 1;
    if (found === prev + 1) sc += 5;
    if (found === 0 || '/_-. '.includes(s[found - 1]) || (s[found] !== sl[found] && s[found - 1] === sl[found - 1])) sc += 4;
    if (found >= bstart) sc += 2;
    score += sc; idx.push(found); prev = found; si = found + 1;
  }
  score -= s.length * 0.02;
  if (sl.slice(bstart).startsWith(q)) score += 10;
  return { score, idx };
}
function findWordStart(sl, s, c, from) {
  for (let i = from; i < sl.length; i++) {
    if (sl[i] === c && (i === 0 || '/_-. '.includes(s[i - 1]) || (s[i] !== sl[i] && s[i - 1] === sl[i - 1]))) return i;
  }
  return -1;
}
function fuzzyFilter(q, files, limit) {
  q = q.toLowerCase().replace(/\\/g, '/');
  const out = [];
  for (const f of files) {
    const r = fuzzyScore(q, f);
    if (r) out.push({ path: f, score: r.score, idx: r.idx });
  }
  out.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  return out.slice(0, limit);
}

$('#search').addEventListener('input', () => Search.schedule());
$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); Search.move(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); Search.move(-1); }
  else if (e.key === 'PageDown') { e.preventDefault(); Search.move(15); }
  else if (e.key === 'PageUp') { e.preventDefault(); Search.move(-15); }
  else if (e.key === 'Enter') { e.preventDefault(); if (Search.mode === 'text' && !Search.items.length) Search.run(true); else Search.open(); }
  else if (e.key === 'Escape') { e.preventDefault(); $('#search').value = ''; Search.run(); Focus.back(); }
});
$('#modeFiles').onclick = () => Search.focus('files');
$('#modeText').onclick = () => Search.focus('text');
$('#optCase').onclick = () => { Search.caseS = !Search.caseS; $('#optCase').classList.toggle('on', Search.caseS); Search.run(); };
$('#optRegex').onclick = () => { Search.regex = !Search.regex; $('#optRegex').classList.toggle('on', Search.regex); Search.run(); };

/* ---------------- editor ---------------- */
const MODES = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'text/typescript', tsx: 'text/typescript-jsx', json: 'application/json',
  go: 'go', py: 'python', css: 'css', scss: 'text/x-scss', less: 'text/x-less', html: 'htmlmixed', htm: 'htmlmixed', vue: 'htmlmixed', svelte: 'htmlmixed',
  xml: 'xml', svg: 'xml', csproj: 'xml', md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml', sh: 'shell', bash: 'shell', zsh: 'shell',
  c: 'text/x-csrc', h: 'text/x-csrc', cpp: 'text/x-c++src', cc: 'text/x-c++src', hpp: 'text/x-c++src', cs: 'text/x-csharp', java: 'text/x-java',
  kt: 'text/x-kotlin', zig: 'text/x-csrc', sql: 'sql', rs: 'rust', ps1: 'powershell', psm1: 'powershell', toml: 'toml', tf: 'text/x-csrc', dart: 'text/x-java',
};
function modeFor(path) {
  const b = base(path).toLowerCase();
  if (b === 'dockerfile' || b.endsWith('.dockerfile')) return 'dockerfile';
  if (b === 'makefile') return 'shell';
  return MODES[b.slice(b.lastIndexOf('.') + 1)] || null;
}

const Ed = {
  list: [], cur: null, pct: 55,
  active() { return this.cur; },
  async open(path, line, col) {
    let ed = this.list.find((e) => e.path === path);
    if (!ed) {
      let r;
      try { r = await api('GET', '/api/file?path=' + encodeURIComponent(path)); }
      catch (err) { toast(err.message, true); return; }
      ed = this.list.find((e) => e.path === path); // opened meanwhile
      if (!ed) {
        ed = { path, el: h('div', 'ed'), mtime: r.mtime || 0, dirty: false };
        $('#editors').appendChild(ed.el);
        if (r.binary || r.tooLarge) {
          ed.el.appendChild(h('div', 'msg', r.binary ? `Binary file (${r.size} bytes) — not shown.` : `File too large (${r.size} bytes).`));
        } else {
          const tabs = /^\t/m.test(r.content) && !/^ {2,}\S/m.test(r.content);
          ed.cm = CodeMirror(ed.el, {
            value: r.content, mode: modeFor(path), theme: 'material-darker', lineNumbers: true, indentUnit: tabs ? 4 : 2, tabSize: 4,
            indentWithTabs: tabs, matchBrackets: true, autoCloseBrackets: true, lineWrapping: false, viewportMargin: 50,
            extraKeys: {
              'Ctrl-S': () => this.save(ed), 'Cmd-S': () => this.save(ed),
              Tab: (cm) => (cm.somethingSelected() ? cm.indentSelection('add') : cm.replaceSelection(cm.getOption('indentWithTabs') ? '\t' : ' '.repeat(cm.getOption('indentUnit')))),
              'Shift-Tab': (cm) => cm.indentSelection('subtract'),
              'Ctrl-G': 'jumpToLine', 'Ctrl-H': 'replace',
            },
          });
          ed.gen = ed.cm.changeGeneration();
          ed.cm.on('change', () => { const d = !ed.cm.isClean(ed.gen); if (d !== ed.dirty) { ed.dirty = d; this.renderTabs(); } });
          ed.cm.on('focus', () => { Focus.last = 'editor'; });
        }
        this.list.push(ed);
      }
    }
    this.activate(ed);
    if (line && ed.cm) {
      const pos = { line: line - 1, ch: col || 0 };
      ed.cm.setCursor(pos);
      ed.cm.scrollIntoView(pos, 120);
      const lh = ed.cm.addLineClass(pos.line, 'background', 'flash-line');
      setTimeout(() => ed.cm.removeLineClass(lh, 'background', 'flash-line'), 1200);
    }
    ed.cm?.focus();
  },
  activate(ed) {
    this.cur = ed;
    for (const e of this.list) e.el.style.display = e === ed ? '' : 'none';
    this.showPane(true);
    ed.cm?.refresh();
    this.renderTabs();
    Tree.render();
    setWindowTitle();
  },
  showPane(on) {
    $('#editorPane').classList.toggle('hidden', !on);
    $('#mainSplit').classList.toggle('hidden', !on);
    $('#editorPane').style.height = this.pct + '%';
    if (on) $('#app').classList.remove('termmax');
    Terms.fitSoon();
  },
  renderTabs() {
    const el = $('#edTabs'); el.innerHTML = '';
    for (const ed of this.list) {
      const t = h('div', 'tab' + (ed === this.cur ? ' on' : '') + (ed.dirty ? ' dirty' : ''));
      t.title = ed.path;
      t.appendChild(h('span', '', base(ed.path)));
      const x = h('span', 'x'); x.appendChild(h('span', '', '×'));
      x.onclick = (e) => { e.stopPropagation(); this.close(ed); };
      t.appendChild(x);
      t.onclick = () => { this.activate(ed); ed.cm?.focus(); };
      t.onauxclick = (e) => { if (e.button === 1) this.close(ed); };
      el.appendChild(t);
      if (ed === this.cur) requestAnimationFrame(() => t.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    }
  },
  async save(ed) {
    ed = ed || this.cur; if (!ed?.cm) return;
    try {
      const r = await api('PUT', '/api/file?path=' + encodeURIComponent(ed.path), ed.cm.getValue());
      ed.mtime = r.mtime; ed.gen = ed.cm.changeGeneration(); ed.dirty = false;
      this.renderTabs(); Search.files = null; Tree.refresh();
    } catch (err) { toast('Save failed: ' + err.message, true); }
  },
  close(ed, force) {
    ed = ed || this.cur; if (!ed) return;
    if (ed.dirty && !force && !confirm(`${ed.path} has unsaved changes. Close anyway?`)) return;
    const i = this.list.indexOf(ed);
    this.list.splice(i, 1); ed.el.remove();
    if (this.cur === ed) {
      const next = this.list[Math.min(i, this.list.length - 1)];
      if (next) this.activate(next);
      else { this.cur = null; this.showPane(false); this.renderTabs(); Tree.render(); setWindowTitle(); Terms.focus(); }
    } else this.renderTabs();
  },
  // Pick up changes agents make on disk. Clean buffers reload silently.
  async poll() {
    const eds = this.list.filter((e) => e.cm);
    if (!eds.length) return;
    let st;
    try { st = await api('POST', '/api/stat', eds.map((e) => e.path)); } catch { return; }
    for (const ed of eds) {
      const m = st[ed.path];
      if (m == null || m === ed.mtime) continue;
      if (m === -1) { if (!ed.gone) { ed.gone = true; toast(ed.path + ' was deleted on disk'); } continue; }
      ed.gone = false;
      if (ed.dirty) { if (ed.warned !== m) { ed.warned = m; toast(ed.path + ' changed on disk (you have unsaved edits)', true); } continue; }
      try {
        const r = await api('GET', '/api/file?path=' + encodeURIComponent(ed.path));
        if (r.content == null || ed.dirty) continue;
        const cur = ed.cm.getCursor(), si = ed.cm.getScrollInfo();
        ed.cm.operation(() => {
          ed.cm.setValue(r.content);
          ed.cm.setCursor(cur);
          ed.cm.scrollTo(si.left, si.top);
        });
        ed.mtime = r.mtime; ed.gen = ed.cm.changeGeneration(); ed.dirty = false;
        this.renderTabs();
      } catch {}
    }
  },
};

/* ---------------- sessions (agent projects) ---------------- */
const Projects = {
  list: [], error: '', sig: '',
  profiles() { return (S.config.profiles || []).map((p, i) => ({ ...p, i })); },
  agents() { return this.profiles().filter((p) => p.run); },
  get(id) { return this.list.find((p) => p.id === id); },
  live(id) { return Terms.list.filter((t) => t.project === id && !t.exited); },
  async load() {
    try { this.list = (await api('GET', '/api/projects')).projects; this.error = ''; }
    catch (err) { this.error = err.message; }
    Terms.renderTabs(); // also renders this list
  },
  ago(sec) {
    const m = Math.floor((Date.now() / 1000 - sec) / 60);
    return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd';
  },
  render() {
    // One row per running terminal, so agents sharing a folder are all listed. Folders with nothing running get one row.
    const rows = this.list.flatMap((p) => {
      const live = this.live(p.id);
      if (!live.length) return [{ p, agent: p.agent, on: Terms.cur?.project === p.id, ago: this.ago(p.lastUsed) }];
      return live.map((t) => ({ p, term: t.id, agent: t.name, on: Terms.cur === t, ago: this.ago(t.created) }));
    });
    // Terminal titles change constantly; only touch the DOM when something here did.
    const sig = JSON.stringify([rows, this.error]);
    if (sig === this.sig) return;
    this.sig = sig;
    const el = $('#sessions'), st = el.scrollTop; el.innerHTML = '';
    if (this.error) el.appendChild(h('div', 'none', this.error));
    else if (!rows.length) el.appendChild(h('div', 'none', 'Start an agent with + and it appears here.'));
    for (const { p, term, agent, on, ago } of rows) {
      const row = h('div', 'row' + (term ? ' live' : '') + (on ? ' sel' : '') + (p.missing ? ' missing' : ''));
      row.dataset.id = p.id;
      if (term) row.dataset.term = term;
      row.title = p.path + (p.missing ? '\n(folder not found)' : '') + '\nRight-click to launch an agent here';
      row.append(h('span', 'dot'), h('span', 'nm', p.name), h('span', 'meta', `${agent} · ${ago}`));
      el.appendChild(row);
    }
    el.scrollTop = st;
  },
  // Focus a running terminal of the project; repeated clicks step through them.
  show(p) {
    const live = this.live(p.id);
    if (live.length) Terms.activate(live[(live.indexOf(Terms.cur) + 1) % live.length]);
    return live.length > 0;
  },
  menu(p, x, y) {
    const at = { project: p.id }, items = [];
    if (p.missing) items.push({ hint: 'Folder not found: ' + p.path });
    else {
      for (const a of this.agents()) items.push({ label: a.name, key: a.run, run: () => Terms.create(a.i, at) });
      items.push(...OpenRouter.items(at, true), { label: 'Custom Command…', run: () => this.custom(at) }, '-');
      for (const s of this.profiles().filter((q) => !q.run)) items.push({ label: s.name, key: 'shell', run: () => Terms.create(s.i, at) });
      if (this.live(p.id).length) items.push({ label: 'Go to Running Session', run: () => this.show(p) });
      items.push({ label: 'Show Files in Sidebar', run: () => switchRoot(p.path) });
    }
    items.push({ label: 'Copy Path', run: () => navigator.clipboard.writeText(p.path) }, '-',
      { label: 'Rename…', run: () => this.rename(p) },
      { label: 'Remove from List', key: 'keeps files', run: () => this.remove(p) });
    showMenu($('#ctx'), x, y, items);
  },
  // Ask where to start an agent. It runs in exactly this folder; nothing is added to the path.
  async askFolder(agent) {
    const answer = promptModal(`Folder to open ${agent} in`, S.root, (S.config.recent || []).filter((r) => r !== S.root));
    $('#modalInput').select();
    const typed = await answer;
    if (!typed) { Focus.back(); return; }
    try {
      const f = await api('GET', '/api/folder?path=' + encodeURIComponent(typed));
      if (f.exists) return { folder: f.path };
      if (confirm(`This folder does not exist:\n${f.path}\n\nCreate it?`)) return { folder: f.path, create: true };
    } catch (err) { toast(err.message, true); }
    Focus.back();
  },
  async custom(at) {
    const run = await promptModal('Command to run (for example: codex, or aider --model x)', '', S.config.customCommands || []);
    if (!run) { Focus.back(); return; }
    if (!at) {
      at = await this.askFolder(run.split(/\s+/)[0].split(/[\\/]/).pop().replace(/"/g, '') || 'custom');
      if (!at) return;
    }
    const t = await Terms.create(-1, { ...at, run });
    if (t) S.config.customCommands = [run, ...(S.config.customCommands || []).filter((c) => c !== run)].slice(0, 10);
  },
  async rename(p) {
    const name = await promptModal('Rename session (the folder keeps its name)', p.name);
    if (!name || name === p.name) return;
    try { await api('PATCH', '/api/projects', { id: p.id, name }); } catch (err) { toast(err.message, true); }
    this.load();
  },
  async remove(p) {
    try { await api('DELETE', '/api/projects?id=' + p.id); toast('Removed from the list. Files are still in ' + p.path); }
    catch (err) { toast(err.message, true); }
    this.load();
  },
  // Menu for starting an agent in a folder that is asked for.
  newItems() {
    const items = this.agents().filter((a) => !a.resume).map((a) => ({ label: a.name, key: a.run, run: () => Terms.launch(a.i) }));
    items.push(...OpenRouter.items(), { label: 'Custom Command…', run: () => this.custom() });
    return items;
  },
};
$('#sessions').addEventListener('click', (e) => {
  const row = e.target.closest('.row'), p = Projects.get(row?.dataset.id);
  const t = Terms.list.find((x) => String(x.id) === row?.dataset.term);
  if (t) Terms.activate(t);
  else if (p) Projects.menu(p, e.clientX, e.clientY);
});
$('#sessions').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const p = Projects.get(e.target.closest('.row')?.dataset.id);
  if (p) Projects.menu(p, e.clientX, e.clientY);
});
$('#newSessBtn').onclick = (e) => showMenu($('#ctx'), e.clientX, e.clientY, [...Projects.newItems(), '-', ImageModels.item()]);

/* ---------------- OpenRouter (Pi in a sandbox) ---------------- */
const OpenRouter = {
  name: 'OpenRouter (Pi)', login: 0,
  // at: where to start, as for Terms.create; asked for when missing. Only folders that exist can be continued.
  items(at, resume) {
    const items = [{ label: this.name, key: 'sandboxed', run: () => this.start(at) }];
    if (resume) items.push({ label: this.name.replace(')', ', continue)'), key: 'sandboxed', run: () => this.start(at, true) });
    return items;
  },
  async start(at, resume = false) {
    const key = await this.pickKey();
    if (!key) { Focus.back(); return; }
    at = at || await Projects.askFolder(this.name);
    if (at) return Terms.create(-1, { ...at, key, resume });
  },
  left(k) {
    if (k.status === 'rejected') return 'expired or deleted';
    if (k.status !== 'ok') return '';
    return k.limit == null ? 'no limit' : `$${(k.remaining ?? 0).toFixed(2)} of $${k.limit.toFixed(2)} left`;
  },
  // Resolves to the id of a saved key, or nothing when cancelled.
  async pickKey() {
    let keys;
    try { keys = await api('GET', '/api/openrouter/keys'); }
    catch (err) { toast(err.message, true); return; }
    return new Promise((resolve) => {
      const items = [{ hint: 'OpenRouter key to use' }];
      for (const k of keys) items.push({ label: 'Key ' + k.label, key: this.left(k), run: () => resolve(k.id) });
      if (keys.length) items.push('-');
      items.push({ label: 'Create New Key…', key: 'set a budget in the browser', run: () => resolve(this.create()) },
        { label: 'Paste Existing Key…', run: () => resolve(this.paste()) });
      if (keys.length) items.push({ label: 'Remove a Saved Key…', run: () => resolve(this.remove(keys)) });
      this.menu(items);
    });
  },
  menu(items) {
    const m = $('#ctx');
    showMenu(m, 0, 0, items);
    const r = m.getBoundingClientRect();
    m.style.left = (innerWidth - r.width) / 2 + 'px'; m.style.top = Math.max(4, (innerHeight - r.height) / 3) + 'px';
  },
  async paste() {
    const key = await promptModal('OpenRouter key (starts with sk-or-)', '', [], true);
    if (!key) return;
    try { return (await api('POST', '/api/openrouter/keys', { key })).key; }
    catch (err) { toast(err.message, true); }
  },
  remove(keys) {
    this.menu([{ hint: 'Remove from Sparky (it stays valid on openrouter.ai)' }, ...keys.map((k) => ({
      label: 'Key ' + k.label, key: this.left(k),
      run: () => api('DELETE', '/api/openrouter/keys?id=' + k.id).then(() => toast('Key removed from Sparky'), (err) => toast(err.message, true)),
    }))]);
  },
  // The user signs in and sets the budget and expiry on OpenRouter's page, which then sends the key to Sparky.
  async create() {
    const run = ++this.login; // starting again replaces a login that was given up on
    try {
      const l = await api('POST', '/api/openrouter/login');
      if (window.openExternal) window.openExternal(l.url); else window.open(l.url, '_blank');
      toast('Create the key in your browser. Sparky continues when it arrives.');
      while (run === this.login) {
        await new Promise((r) => setTimeout(r, 1000));
        const s = await api('GET', '/api/openrouter/login?state=' + l.state);
        if (run !== this.login) return;
        if (s.error) throw new Error(s.error);
        if (s.key) { toast('OpenRouter key added'); return s.key; }
      }
    } catch (err) { toast(err.message, true); }
  },
};

/* ---------------- image models, for agents to use through sparky-media ---------------- */
const ImageModels = {
  item() { return { label: 'Image Models…', key: 'for agents', run: () => this.open() }; },
  async open() {
    let set;
    try { set = await api('GET', '/api/media'); } catch (err) { toast(err.message, true); return; }
    if (!set.key) {
      OpenRouter.menu([{ hint: 'Agents can make images with an OpenRouter key you choose' },
        { label: 'Turn On…', key: `$${set.limit.toFixed(2)} for each session`, run: () => this.pickKey(set) }]);
      return;
    }
    OpenRouter.menu([{ hint: 'Agents can make images: ask for one in any session' },
      { label: 'Allowed Models…', key: String(set.models.length), run: () => this.models(set) },
      { label: 'Limit for Each Session…', key: '$' + set.limit.toFixed(2), run: () => this.limit(set) },
      { label: 'Use Another Key…', run: () => this.pickKey(set) }, '-',
      { label: 'Turn Off', run: () => this.save({ ...set, key: '' }, 'Agents can no longer make images') }]);
  },
  async save(set, done) {
    try { await api('POST', '/api/media', set); toast(done); } catch (err) { toast(err.message, true); }
    Focus.back();
  },
  async pickKey(set) {
    const key = await OpenRouter.pickKey();
    if (key) await this.save({ ...set, key }, 'Agents can make images. Restart ones that are already running');
    else Focus.back();
  },
  async models(set) {
    const list = await promptModal('Image models from openrouter.ai, separated by commas. The first is the default', set.models.join(', '));
    if (list) await this.save({ ...set, models: list.split(',') }, 'Allowed models saved');
    else Focus.back();
  },
  async limit(set) {
    const dollars = await promptModal('US dollars that each session may spend on images', String(set.limit));
    if (dollars) await this.save({ ...set, limit: Number(dollars.replace('$', '')) || 0 }, 'Limit saved');
    else Focus.back();
  },
};

/* ---------------- terminals ---------------- */
const THEME = {
  background: '#16181d', foreground: '#d4d7de', cursor: '#6aa7ff', cursorAccent: '#16181d', selectionBackground: '#2f4a7599',
  black: '#1c1f26', red: '#e5675a', green: '#6cc38a', yellow: '#e5b45a', blue: '#6aa7ff', magenta: '#c58af9', cyan: '#5fc6d6', white: '#d4d7de',
  brightBlack: '#5c6370', brightRed: '#ff7b72', brightGreen: '#8ee0a8', brightYellow: '#f2cc60', brightBlue: '#8cbcff', brightMagenta: '#d8a8ff', brightCyan: '#7ee0ee', brightWhite: '#ffffff',
};

const Terms = {
  list: [], cur: null, grid: false,
  // Start a profile the way the + menu does: agents ask for a folder, shells open in the current folder.
  async launch(profile = 0) {
    const prof = (S.config.profiles || [])[profile];
    if (!prof?.run || prof.resume) return this.create(profile);
    const at = await Projects.askFolder(prof.name);
    if (at) return this.create(profile, at);
  },
  // at: { cwd } (relative to the open folder), { folder } (absolute, with { create } to make it) or { project }, plus an optional custom { run }
  async create(profile = 0, at = {}) {
    const prof = (S.config.profiles || [])[profile];
    const dims = this.estimate();
    // Only when no place is asked for, start in the focused session's folder. A cwd of '' asks for the open folder itself.
    const body = { profile, ...at, cols: dims.cols, rows: dims.rows };
    if (!at.project && at.cwd === undefined && !at.folder && this.cur?.cwd) body.folder = this.cur.cwd;
    let info;
    try { info = await api('POST', '/api/term', body); }
    catch (err) { toast('Could not start terminal: ' + err.message, true); return; }
    const t = this.attach(info, prof?.name);
    this.activate(t);
    if (t.project) Projects.load();
    return t;
  },
  estimate() {
    const r = $('#terms').getBoundingClientRect(), fs = S.config.fontSize || 14;
    return { cols: Math.max(40, Math.floor((r.width - 16) / (fs * 0.6))), rows: Math.max(10, Math.floor((r.height - 8) / (fs * 1.2))) };
  },
  attach(info, profileName) {
    const t = { id: info.id, name: info.name || profileName || 'Shell', title: '', exited: !!info.exited, project: info.project || '', run: info.run || '', key: info.key || '', cwd: info.cwd || '', created: info.created || Date.now() / 1000 };
    t.el = h('div', 'term');
    t.label = h('div', 'label');
    t.box = h('div', 'xt');
    t.el.append(t.label, t.box);
    t.el.addEventListener('mousedown', () => { if (this.cur !== t) this.activate(t, true); });
    $('#terms').appendChild(t.el);

    const term = new Terminal({
      fontFamily: S.config.fontFamily, fontSize: S.config.fontSize || 14, lineHeight: 1.1, cursorBlink: true, scrollback: 20000,
      allowProposedApi: true, theme: THEME, macOptionIsMeta: true, rightClickSelectsWord: false, drawBoldTextInBrightColors: false,
    });
    t.term = term;
    t.fit = new FitAddon.FitAddon();
    t.search = new SearchAddon.SearchAddon();
    term.loadAddon(t.fit); term.loadAddon(t.search);
    term.loadAddon(new WebLinksAddon.WebLinksAddon((e, uri) => { if (window.openExternal) window.openExternal(uri); else window.open(uri, '_blank'); }));
    try { term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11'; } catch {}
    term.open(t.box);
    try { const gl = new WebglAddon.WebglAddon(); gl.onContextLoss(() => gl.dispose()); term.loadAddon(gl); } catch {}

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      if (isAppShortcut(e)) return false;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && !e.altKey && k === 'c' && term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()); term.clearSelection(); e.preventDefault(); return false;
      }
      if (e.ctrlKey && e.shiftKey && k === 'c') { if (term.hasSelection()) navigator.clipboard.writeText(term.getSelection()); e.preventDefault(); return false; }
      if (e.ctrlKey && !e.altKey && k === 'v') return false; // let the browser fire a paste event
      if (e.shiftKey && !e.ctrlKey && !e.altKey && e.key === 'Enter') { this.send(t, '\x1b\r'); e.preventDefault(); return false; } // newline in Claude Code
      return true;
    });
    // right-click: copy selection if any, otherwise paste (Windows Terminal style)
    t.box.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      if (term.hasSelection()) { navigator.clipboard.writeText(term.getSelection()); term.clearSelection(); }
      else { try { term.paste(await navigator.clipboard.readText()); } catch {} }
    });
    term.textarea?.addEventListener('focus', () => { Focus.last = 'term'; if (this.cur !== t) this.activate(t, true); });

    term.onData((d) => {
      if (t.exited) {
        if (d === '\r') this.restart(t); else if (d === '\x1b') this.close(t);
        return;
      }
      this.send(t, d);
    });
    term.onBinary((d) => { const b = new Uint8Array(d.length); for (let i = 0; i < d.length; i++) b[i] = d.charCodeAt(i) & 255; t.ws?.readyState === 1 && t.ws.send(b); });
    term.onResize(({ cols, rows }) => { if (t.ws?.readyState === 1) t.ws.send(JSON.stringify({ type: 'resize', cols, rows })); });
    term.onTitleChange((title) => { t.title = title; this.renderTabs(); });
    term.onBell(() => { if (t !== this.cur || document.hidden) { t.bell = true; this.renderTabs(); } });

    this.connect(t);
    this.list.push(t);
    this.renderTabs();
    this.layout();
    return t;
  },
  connect(t) {
    const ws = new WebSocket(`ws://${location.host}/ws/term?id=${t.id}`);
    ws.binaryType = 'arraybuffer';
    t.ws = ws;
    ws.onopen = () => { this.fitOne(t, true); };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const m = JSON.parse(ev.data);
        if (m.type === 'exit') {
          t.exited = true;
          t.term.write(`\r\n\x1b[90m[process exited with code ${m.code} — Enter: restart · Esc: close]\x1b[0m\r\n`);
          this.renderTabs();
        }
        return;
      }
      t.term.write(new Uint8Array(ev.data));
      if ((t !== this.cur && !this.grid) && !t.activity) { t.activity = true; this.renderTabs(); }
    };
    ws.onclose = () => { if (!t.exited && !t.closed) setTimeout(() => { if (!t.closed && !t.exited) this.connect(t); }, 1000); };
  },
  send(t, d) { if (t.ws?.readyState === 1) t.ws.send(enc.encode(d)); },
  paste(text) { if (this.cur) { this.cur.term.paste(text); this.cur.term.focus(); } },
  activate(t, keepFocus) {
    this.cur = t; t.activity = false; t.bell = false;
    for (const x of this.list) x.el.classList.toggle('on', x === t);
    this.renderTabs();
    this.fitSoon();
    if (!keepFocus) requestAnimationFrame(() => t.term.focus());
  },
  focus() { if (this.cur) this.cur.term.focus(); },
  async restart(t) {
    const i = this.list.indexOf(t);
    const profIdx = (S.config.profiles || []).findIndex((p) => p.name === t.name);
    const at = {};
    if (t.project) {
      if (!Projects.get(t.project)) { toast('This session was removed from the list, so it can\'t be restarted.', true); return; }
      at.project = t.project;
    }
    else if (t.cwd) at.folder = t.cwd; // closing t focuses another tab, whose folder must not be used
    if (t.run) at.run = t.run;
    if (t.key) at.key = t.key;
    this.close(t);
    const n = await this.create(t.run || t.key ? profIdx : Math.max(0, profIdx), at);
    if (n && i >= 0) { this.list.splice(this.list.indexOf(n), 1); this.list.splice(i, 0, n); this.layout(); this.renderTabs(); }
  },
  close(t) {
    t = t || this.cur; if (!t) return;
    t.closed = true;
    try { t.ws?.close(); } catch {}
    api('DELETE', '/api/term?id=' + t.id).catch(() => {});
    t.term.dispose(); t.el.remove();
    const i = this.list.indexOf(t); this.list.splice(i, 1);
    if (this.cur === t) {
      this.cur = null;
      const next = this.list[Math.min(i, this.list.length - 1)];
      if (next) this.activate(next);
    }
    this.layout(); this.renderTabs();
  },
  cycle(d) {
    if (!this.list.length) return;
    const i = (this.list.indexOf(this.cur) + d + this.list.length) % this.list.length;
    this.activate(this.list[i]);
  },
  toggleGrid() { this.grid = !this.grid; $('#gridBtn').classList.toggle('on', this.grid); this.layout(); this.focus(); },
  layout() {
    const box = $('#terms');
    box.classList.toggle('grid', this.grid && this.list.length > 1);
    if (this.grid && this.list.length > 1) {
      const n = this.list.length, r = box.getBoundingClientRect();
      const cols = Math.ceil(Math.sqrt(n * (r.width / Math.max(1, r.height)) / 2.2)) || 1;
      const c = Math.min(n, Math.max(1, cols)), rows = Math.ceil(n / c);
      box.style.gridTemplateColumns = `repeat(${c}, minmax(0, 1fr))`;
      box.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    } else { box.style.gridTemplateColumns = box.style.gridTemplateRows = ''; }
    this.renderEmpty();
    this.fitSoon();
  },
  renderTabs() {
    const el = $('#termTabList'); el.innerHTML = '';
    this.list.forEach((t, i) => {
      const proj = Projects.get(t.project);
      const label = t.customName || (proj ? `${proj.name} · ${t.name}` : t.title && t.title.length < 40 ? `${t.name}: ${t.title}` : t.name);
      const tab = h('div', 'tab' + (t === this.cur ? ' on' : '') + (t.activity ? ' activity' : '') + (t.bell ? ' bell' : '') + (t.exited ? ' exited' : ''));
      tab.title = `${label}  (Alt+${i + 1})` + (proj ? `\n${t.title ? t.title + '\n' : ''}${proj.path}` : '');
      tab.appendChild(h('span', 'dot'));
      const nm = h('span', '', label); tab.appendChild(nm);
      const x = h('span', 'x', '×'); x.onclick = (e) => { e.stopPropagation(); this.close(t); }; tab.appendChild(x);
      tab.onclick = () => this.activate(t);
      tab.onauxclick = (e) => { if (e.button === 1) this.close(t); };
      tab.ondblclick = () => {
        const inp = h('input', 'rename'); inp.value = label; nm.replaceWith(inp); inp.focus(); inp.select();
        const done = (ok) => { if (ok && inp.value.trim()) t.customName = inp.value.trim(); this.renderTabs(); t.term.focus(); };
        inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
        inp.onblur = () => done(true);
      };
      el.appendChild(tab);
      t.label.textContent = `${i + 1}  ${label}`;
    });
    this.renderEmpty();
    Projects.render();
  },
  renderEmpty() {
    let e = $('#terms .empty');
    if (this.list.length) { e?.remove(); return; }
    if (e) return;
    e = h('div', 'empty');
    e.appendChild(h('div', '', 'No terminals'));
    Projects.profiles().filter((p) => !p.resume).forEach((p) => { const b = h('button', '', p.name); b.onclick = () => this.launch(p.i); e.appendChild(b); });
    const or = h('button', '', OpenRouter.name); or.onclick = () => OpenRouter.start(); e.appendChild(or);
    const k = h('div'); k.innerHTML = '<kbd>Ctrl+Shift+T</kbd> new terminal · <kbd>Ctrl+P</kbd> files · <kbd>Ctrl+Shift+F</kbd> search';
    e.appendChild(k);
    $('#terms').appendChild(e);
  },
  fitOne(t, force) {
    if (!t.el.offsetWidth || !t.el.offsetHeight) return;
    try { t.fit.fit(); } catch {}
    if (force && t.ws?.readyState === 1) t.ws.send(JSON.stringify({ type: 'resize', cols: t.term.cols, rows: t.term.rows }));
  },
  fitSoon() {
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(() => { for (const t of this.list) this.fitOne(t); });
  },
  showProfiles() {
    const items = Projects.profiles().filter((p) => !p.run).map((p) => ({ label: p.name, key: 'shell', run: () => this.create(p.i) }));
    items.push('-', { hint: 'New agent session' }, ...Projects.newItems(), '-', ImageModels.item(), { hint: 'Edit profiles in ' + S.configPath });
    showMenu($('#profileMenu'), null, null, items);
  },
};
new ResizeObserver(() => { if (Terms.grid) Terms.layout(); else Terms.fitSoon(); }).observe($('#terms'));

$('#newTermBtn').onclick = () => Terms.launch(0);
$('#profileBtn').onclick = () => ($('#profileMenu').classList.contains('hidden') ? Terms.showProfiles() : hideMenus());
$('#gridBtn').onclick = () => Terms.toggleGrid();

/* ---------------- focus + shortcuts ---------------- */
const Focus = {
  last: 'term',
  back() { if (this.last === 'editor' && Ed.cur?.cm) Ed.cur.cm.focus(); else Terms.focus(); },
};

function isAppShortcut(e) {
  const k = e.key.toLowerCase(), c = e.ctrlKey || e.metaKey;
  if (c && !e.shiftKey && !e.altKey && (k === 'p' || k === '`' || k === 'tab' || k === 'pagedown' || k === 'pageup')) return true;
  if (c && e.shiftKey && ['f', 't', 'w', 'e', 'g', 'o', 'j', 'p', '~', '`', 'tab'].includes(k)) return true;
  if (e.altKey && !c && !e.shiftKey && /^[1-9]$/.test(e.key)) return true;
  return false;
}

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase(), c = e.ctrlKey || e.metaKey, inEditor = !!e.target.closest?.('.CodeMirror');
  let handled = true;
  if (c && !e.shiftKey && k === 'p') Search.focus('files');
  else if (c && e.shiftKey && k === 'f') Search.focus('text');
  else if (c && e.shiftKey && (k === 't' || k === '`' || k === '~')) Terms.launch(0);
  else if (c && e.shiftKey && k === 'w') Terms.close();
  else if (c && e.shiftKey && k === 'e') { $('#app').classList.toggle('noside'); Terms.fitSoon(); if (!$('#app').classList.contains('noside')) $('#tree').focus(); }
  else if (c && e.shiftKey && k === 'g') Terms.toggleGrid();
  else if (c && e.shiftKey && k === 'o') openFolder();
  else if (c && e.shiftKey && k === 'j') { $('#app').classList.toggle('termmax'); Terms.fitSoon(); Terms.focus(); }
  else if (c && e.shiftKey && k === 'p') Terms.showProfiles();
  else if (c && !e.shiftKey && k === '`') { if (inEditor || !Ed.cur) Terms.focus(); else Ed.cur.cm?.focus(); }
  else if (c && (k === 'pagedown' || (k === 'tab' && !e.shiftKey))) Terms.cycle(1);
  else if (c && (k === 'pageup' || (k === 'tab' && e.shiftKey))) Terms.cycle(-1);
  else if (e.altKey && !c && !e.shiftKey && /^[1-9]$/.test(e.key)) { const t = Terms.list[+e.key - 1]; if (t) Terms.activate(t); }
  else if (c && !e.shiftKey && k === 's') { if (Ed.cur) Ed.save(); }
  else if (c && !e.shiftKey && k === 'w' && inEditor) Ed.close();
  else if (k === 'escape' && !$('#ctx').classList.contains('hidden')) hideMenus();
  else handled = false;
  if (handled) { e.preventDefault(); e.stopPropagation(); }
  // swallow browser accelerators that make no sense here
  else if (c && ['r', 'f5', 'u', 'j', 'n', 'o'].includes(k) && !e.target.closest?.('.xterm')) {
    if (!(inEditor && k === 'f')) e.preventDefault();
  }
}, true);
window.addEventListener('keydown', (e) => { if (e.key === 'F5') e.preventDefault(); });

/* ---------------- splitters ---------------- */
function dragSplit(handle, onMove) {
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault(); handle.classList.add('dragging');
    const mv = (ev) => onMove(ev), up = () => { handle.classList.remove('dragging'); removeEventListener('mousemove', mv); removeEventListener('mouseup', up); Terms.fitSoon(); localStorage.setItem('layout', JSON.stringify({ side: $('#sidebar').style.width, ed: Ed.pct })); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });
}
dragSplit($('#sideSplit'), (e) => { $('#sidebar').style.width = Math.max(160, Math.min(innerWidth - 300, e.clientX)) + 'px'; Terms.fitSoon(); });
dragSplit($('#mainSplit'), (e) => {
  const r = $('#main').getBoundingClientRect();
  Ed.pct = Math.max(10, Math.min(90, ((e.clientY - r.top) / r.height) * 100));
  $('#editorPane').style.height = Ed.pct + '%'; Terms.fitSoon(); Ed.cur?.cm?.refresh();
});
try { const l = JSON.parse(localStorage.getItem('layout')); if (l?.side) $('#sidebar').style.width = l.side; if (l?.ed) Ed.pct = l.ed; } catch {}

/* ---------------- workspace ---------------- */
async function openFolder() {
  const p = await promptModal('Open folder (absolute path, or relative to current)', S.root, (S.config.recent || []).filter((r) => r !== S.root));
  if (p && await switchRoot(p)) Terms.create(0, { cwd: '' });
}
async function switchRoot(p) {
  if (Ed.list.some((e) => e.dirty) && !confirm('Unsaved editor changes will be discarded. Continue?')) return false;
  try {
    const r = await api('POST', '/api/root', { path: p });
    for (const ed of [...Ed.list]) Ed.close(ed, true);
    await loadRoot(r.root);
    return true;
  } catch (err) { toast(err.message, true); return false; }
}
async function loadRoot(root) {
  const st = await api('GET', '/api/state');
  Object.assign(S, { root: st.root, sep: st.sep, config: st.config, configPath: st.configPath });
  const name = S.root.split(/[\\/]/).filter(Boolean).pop() || S.root;
  $('#rootBtn').textContent = name; $('#rootBtn').title = S.root + '\n(click to change folder — Ctrl+Shift+O)';
  Tree.expanded = new Set(['']); Tree.cache.clear(); Tree.sel = '';
  Search.files = null; $('#search').value = ''; Search.run();
  await Tree.load(''); Tree.render();
  setWindowTitle();
  return st;
}
$('#rootBtn').onclick = openFolder;
$('#refreshBtn').onclick = () => { Search.files = null; Tree.refresh(true); };
$('#newFileBtn').onclick = () => {
  const sel = Tree.sel, row = sel && $('#tree').querySelector(`[data-path="${CSS.escape(sel)}"]`);
  fsNew('newfile', row ? (row.dataset.dir ? sel : dirOf(sel)) : '');
};

// Keep the tree and open files in sync with what agents do on disk.
setInterval(() => { if (!document.hidden) { Tree.refresh(); Ed.poll(); } }, 2000);
window.addEventListener('focus', () => { Tree.refresh(); Ed.poll(); Projects.load(); });
setInterval(() => Projects.render(), 60000); // keep the relative times current
window.addEventListener('beforeunload', (e) => { if (Ed.list.some((x) => x.dirty)) { e.preventDefault(); e.returnValue = ''; } });

(async function init() {
  const st = await loadRoot();
  await Projects.load();
  // re-attach sessions that survived a page reload
  for (const s of st.terms || []) Terms.attach(s);
  if (Terms.list.length) Terms.activate(Terms.list[Terms.list.length - 1]);
  else Terms.create(0);
  Terms.layout();
})();
