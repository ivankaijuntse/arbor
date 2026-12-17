// Search, folders, exports, minimap, presentation, privacy.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* ---------- Search ---------- */
const searchPanel = $('#searchPanel'), searchInput = $('#searchInput'), searchScope = $('#searchScope');
const searchBtn = $('#searchBtn'), results = $('#searchResults');
let matches = [], activeMatch = -1, priorFocus = null;

function openSearch() {
  if (gesture || recovery || shareBackdrop.open || unlockDialog.open) return;
  hideMenu();
  if (searchPanel.hidden) {
    priorFocus = document.activeElement;
    searchPanel.hidden = false;
    syncFocus();
    searchBtn.setAttribute('aria-expanded', 'true');
    searchScope.hidden = preview;
    $('#previewScope').hidden = !preview;
    searchScope.value = 'all';
    findNotes();
  }
  searchInput.focus();
  searchInput.select();
}
function closeSearch(restoreFocus = false) {
  if (searchPanel.hidden) return;
  searchPanel.hidden = true;
  syncFocus();
  searchBtn.setAttribute('aria-expanded', 'false');
  searchInput.value = '';
  findNotes();
  if (restoreFocus) (priorFocus && priorFocus !== document.body ? priorFocus : searchBtn).focus({ preventScroll: true });
  priorFocus = null;
}

// Keep snippets as text, including any markup in imported notes.
function searchLine(row, className, text, index = -1) {
  const line = document.createElement('span');
  line.className = className;
  if (index < 0) line.textContent = text.slice(0, 120);
  else {
    const start = Math.max(0, index - 18), end = index + searchInput.value.trim().length;
    const mark = document.createElement('mark');
    mark.textContent = text.slice(index, end);
    line.append((start ? '…' : '') + text.slice(start, index), mark, text.slice(end, end + 90));
  }
  row.append(line);
}

// Render long result lists in batches. All matches still count for canvas highlighting.
function moreResults() {
  const limit = Math.min(matches.length, results.childElementCount + 40);
  for (let i = results.childElementCount; i < limit; i++) {
    const { owner, note, title, body } = matches[i];
    const row = document.createElement('div');
    row.id = 'result-' + i;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', 'false');
    row.setAttribute('aria-posinset', i + 1);
    row.setAttribute('aria-setsize', matches.length);
    searchLine(row, 'result-space', owner.name || 'Untitled space');
    searchLine(row, 'result-title', note.title.trim() ? note.title : 'Untitled', title);
    if (body >= 0) searchLine(row, 'result-text', note.text, body);
    row.onclick = () => openMatch(matches[i]);
    results.append(row);
  }
}
function highlightMatch(i) {
  if (!matches.length) return;
  if (activeMatch >= 0) {
    results.children[activeMatch].setAttribute('aria-selected', 'false');
    const old = matches[activeMatch];
    if (old.owner === space) els.get(old.note.id)?.g.classList.remove('current-match');
  }
  activeMatch = (i + matches.length) % matches.length;
  while (results.childElementCount <= activeMatch) moreResults();
  const row = results.children[activeMatch], hit = matches[activeMatch];
  row.setAttribute('aria-selected', 'true');
  searchInput.setAttribute('aria-activedescendant', row.id);
  if (hit.owner === space) els.get(hit.note.id)?.g.classList.add('current-match');
  row.scrollIntoView({ block: 'nearest' });
}
function findNotes(previous) {
  const query = searchInput.value.trim();
  const local = new Set();
  matches = [];
  activeMatch = -1;
  results.replaceChildren();
  searchInput.removeAttribute('aria-activedescendant');
  if (query) {
    const spaces = [space];
    if (!preview && searchScope.value === 'all') {
      for (const id of store.order) if (id !== space.id) spaces.push(store.spaces[id]);
    }
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
    for (const owner of spaces) for (const note of Object.values(owner.nodes)) {
      const title = note.title.search(pattern), body = note.text.search(pattern);
      if (title < 0 && body < 0) continue;
      matches.push({ owner, note, title, body });
      if (owner === space) local.add(note.id);
    }
  }
  svg.classList.toggle('searching', !!query);
  for (const [id, { g }] of els) {
    g.classList.toggle('match', local.has(id));
    g.classList.remove('current-match');
  }
  const count = matches.length;
  $('#searchStatus').textContent = !query ? 'Type to search' : !count ? 'No matches' : count + (count === 1 ? ' match' : ' matches');
  searchInput.setAttribute('aria-expanded', String(count > 0));
  moreResults();
  const index = previous ? matches.findIndex(hit =>
    hit.owner.id === previous.owner.id && hit.note.id === previous.note.id) : -1;
  highlightMatch(Math.max(0, index));
}
async function openMatch(hit) {
  if (!hit || searchPanel.hidden) return;
  const from = space, target = hit.owner.id, id = hit.note.id;
  closeSearch();
  if (target !== space.id) {
    // Finish the outgoing save before releasing its editing lock.
    if (preview || !await saveNow() || space !== from) return;
    if (!store.spaces[target]?.nodes[id]) { toast('That note is no longer available.'); return; }
    switchSpace(target);
  }
  if (!N(id)) return;
  chooseOpposition(null);
  if (picked.size) setPicked([]);
  select(id);
}
searchBtn.onclick = () => searchPanel.hidden ? openSearch() : closeSearch();
$('#searchClose').onclick = () => closeSearch(true);
searchInput.oninput = () => findNotes();
searchScope.onchange = () => { findNotes(); searchInput.focus(); };
results.onscroll = () => {
  if (results.scrollTop + results.clientHeight >= results.scrollHeight - 80) moreResults();
};
searchInput.onkeydown = e => {
  if (e.isComposing) return;
  if (e.key === 'Enter') openMatch(matches[activeMatch]);
  else if (e.key === 'ArrowDown') highlightMatch(activeMatch + 1);
  else if (e.key === 'ArrowUp') highlightMatch(activeMatch - 1);
  else return;
  e.preventDefault();
};
function dismissSearch(e) {
  if (!searchPanel.hidden && !searchPanel.contains(e.target) && !searchBtn.contains(e.target)) closeSearch();
}
document.addEventListener('pointerdown', dismissSearch);
document.addEventListener('focusin', dismissSearch);

function folderNameTaken(name, exceptId) {
  return store.folders.some(f => f.id !== exceptId && f.name.toLowerCase() === name.toLowerCase());
}
function newFolder() {
  const name = (prompt('Folder name') || '').trim();
  if (!name) return;
  if (folderNameTaken(name)) { toast(`There is already a folder called “${name}”.`); return; }
  store.folders.push({ id: uid(), name });
  pendingEdits();
  saveNow();
  toast(`Folder “${name}” created. Drag spaces onto it to file them.`);
  openSpacesMenu();
}
function fileSpaceIn(id, folderId) {
  if (!store.spaces[id] || readOnly()) return;
  if (folderId && !store.folders.some(f => f.id === folderId)) folderId = null;
  if ((store.spaceFolders[id] || null) === folderId) { openSpacesMenu(); return; }
  if (folderId) store.spaceFolders[id] = folderId;
  else delete store.spaceFolders[id];
  pendingEdits();
  saveNow();
  openSpacesMenu();
}
function folderMenu(folder, x, y) {
  showMenu([
    { label: folder.name },
    { text: 'Rename folder', run: () => {
      const name = (prompt('Folder name', folder.name) || '').trim();
      if (!name || name === folder.name) { openSpacesMenu(); return; }
      if (folderNameTaken(name, folder.id)) { toast(`There is already a folder called “${name}”.`); openSpacesMenu(); return; }
      folder.name = name;
      pendingEdits();
      saveNow();
      openSpacesMenu();
    } },
    { text: 'Delete folder', danger: true, run: () => {
      const count = store.order.filter(id => store.spaceFolders[id] === folder.id).length;
      if (!confirm(`Delete the folder “${folder.name}”? Its ${count === 1 ? 'space stays' : count + ' spaces stay'} in Arbor, just unfiled.`)) { openSpacesMenu(); return; }
      store.folders = store.folders.filter(f => f.id !== folder.id);
      for (const id of Object.keys(store.spaceFolders)) {
        if (store.spaceFolders[id] === folder.id) delete store.spaceFolders[id];
      }
      pendingEdits();
      saveNow();
      openSpacesMenu();
    } },
  ], x, y);
}
/* ---------- Exports ---------- */
const xmlEscape = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function exportSvg() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const paper = dark ? '#1d1a16' : '#f7f2e7', bubble = dark ? '#27231f' : '#fffdf8';
  const ink = dark ? '#ece4d4' : '#2b2419', line = dark ? '#8a7d68' : '#a08e6f', danger = dark ? '#e08a7a' : '#b3402e';
  const nodes = Object.values(space.nodes);
  if (!nodes.length) return null;
  const pad = 40;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    const r = radius(n.id);
    minX = Math.min(minX, n.x - r); maxX = Math.max(maxX, n.x + r);
    minY = Math.min(minY, n.y - r); maxY = Math.max(maxY, n.y + r);
  }
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(maxX - minX)}" height="${Math.ceil(maxY - minY)}" viewBox="${minX} ${minY} ${maxX - minX} ${maxY - minY}">`,
    `<rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" fill="${paper}"/>`,
    `<title>${xmlEscape(space.name)}</title>`];
  const edge = (a, b, opposition) => {
    const note = space.tieNotes?.[tieKey(a.id, b.id, opposition)];
    // Match the canvas: a branch and opposition on one pair sit side by side.
    let ox = 0, oy = 0;
    if (opposition && (a.parents.includes(b.id) || b.parents.includes(a.id))) {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      ox = -dy / len * 6; oy = dx / len * 6;
    }
    parts.push(`<line x1="${a.x + ox}" y1="${a.y + oy}" x2="${b.x + ox}" y2="${b.y + oy}" stroke="${opposition ? danger : line}" stroke-width="1.6"${opposition ? ' stroke-dasharray="6 5"' : ''}>${note ? `<title>${xmlEscape(note)}</title>` : ''}</line>`);
  };
  for (const n of nodes) for (const p of n.parents) edge(N(p), n, false);
  for (const [a, b] of space.oppositions) edge(N(a), N(b), true);
  for (const n of nodes) {
    const m = metrics(n.title), c = NOTE_COLORS[(n.color || 0) - 1];
    parts.push(`<circle cx="${n.x}" cy="${n.y}" r="${m.r}" fill="${c ? c[dark ? 'dark' : 'light'] : bubble}" stroke="${ink}" stroke-width="1.4"/>`);
    m.lines.forEach((text, i) => {
      parts.push(`<text x="${n.x}" y="${n.y + (i - (m.lines.length - 1) / 2) * LINE_H}" font-family="Georgia, serif" font-size="15" fill="${ink}" text-anchor="middle" dominant-baseline="central">${xmlEscape(text)}</text>`);
    });
    if (n.pinned) parts.push(`<text x="${n.x + m.r - 4}" y="${n.y - m.r + 6}" font-size="11" text-anchor="middle">📌</text>`);
  }
  parts.push('</svg>');
  return parts.join('\n');
}
function exportMarkdown() {
  const lines = ['# ' + (space.name || 'Untitled space'), ''];
  const seen = new Set();
  const roots = Object.values(space.nodes).filter(n => !n.parents.length);
  roots.sort((a, b) => (b.id === space.rootId) - (a.id === space.rootId));
  // Iterative: deep trees must not overflow. A shared note's body is emitted
  // once; later parents get a reference line so no relationship is lost.
  const stack = [...roots.map(n => [n.id, 0, null]), ...Object.values(space.nodes).map(n => [n.id, 0, null])].reverse();
  while (stack.length) {
    const [id, depth, via] = stack.pop();
    const n = N(id);
    if (!n) continue;
    const indent = '  '.repeat(depth);
    if (seen.has(id)) {
      if (via) {
        const note = space.tieNotes?.[tieKey(via, id, false)];
        lines.push(`${indent}- **${(n.title || 'Untitled').replace(/\n/g, ' ')}** _(also stems from ${N(via).title || 'Untitled'}${note ? ': ' + note : ''}; see above)_`);
      }
      continue;
    }
    seen.add(id);
    lines.push(`${indent}- **${(n.title || 'Untitled').replace(/\n/g, ' ')}**${n.pinned ? ' 📌' : ''}`);
    for (const p of n.parents) {
      const note = space.tieNotes?.[tieKey(p, id, false)];
      if (note) lines.push(`${indent}  - _Stems from ${N(p).title || 'Untitled'}: ${note}_`);
    }
    if (n.text.trim()) for (const row of n.text.trim().split('\n')) lines.push(`${indent}  ${row}`);
    for (let i = n.children.length - 1; i >= 0; i--) stack.push([n.children[i], depth + 1, id]);
  }
  if (space.oppositions.length) {
    lines.push('', '## Oppositions', '');
    for (const [a, b] of space.oppositions) {
      const note = space.tieNotes?.[tieKey(a, b, true)];
      lines.push(`- **${N(a).title || 'Untitled'}** opposes **${N(b).title || 'Untitled'}**${note ? ': ' + note : ''}`);
    }
  }
  return lines.join('\n') + '\n';
}
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const exportBase = () => ((space.name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Arbor space');
async function exportPng() {
  const svg = exportSvg();
  if (!svg) { toast('Add a note first.'); return; }
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
  });
  const scale = Math.min(2, 4096 / Math.max(img.width, img.height) || 1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(img.width * scale));
  canvas.height = Math.max(1, Math.ceil(img.height * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  canvas.toBlob(blob => blob ? downloadBlob(blob, exportBase() + '.png') : toast('Could not create the PNG.'), 'image/png');
}

/* ---------- Minimap, presentation, privacy ---------- */
let minimapOn = false;
try { minimapOn = localStorage.getItem('arbor.minimap') === '1'; } catch (_) {}
function drawMinimap() {
  const canvas = $('#minimap');
  canvas.hidden = !minimapOn;
  if (!minimapOn || !space) return;
  const nodes = Object.values(space.nodes);
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if (!nodes.length) { canvas._map = null; return; }
  const pad = 30;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const n of nodes) { x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x); y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y); }
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  const k = Math.min(W / (x1 - x0), H / (y1 - y0));
  const px = x => (x - x0) * k + (W - (x1 - x0) * k) / 2;
  const py = y => (y - y0) * k + (H - (y1 - y0) * k) / 2;
  canvas._map = { x0, y0, k, ox: (W - (x1 - x0) * k) / 2, oy: (H - (y1 - y0) * k) / 2 };
  const dark = document.documentElement.dataset.theme === 'dark';
  ctx.strokeStyle = dark ? '#8a7d68' : '#a08e6f';
  ctx.lineWidth = 1;
  for (const n of nodes) for (const p of n.parents) {
    ctx.beginPath(); ctx.moveTo(px(N(p).x), py(N(p).y)); ctx.lineTo(px(n.x), py(n.y)); ctx.stroke();
  }
  ctx.strokeStyle = dark ? '#e08a7a' : '#b3402e';
  ctx.setLineDash([3, 3]);
  for (const [a, b] of space.oppositions) {
    ctx.beginPath(); ctx.moveTo(px(N(a).x), py(N(a).y)); ctx.lineTo(px(N(b).x), py(N(b).y)); ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const n of nodes) {
    const c = NOTE_COLORS[(n.color || 0) - 1];
    ctx.fillStyle = c ? c[dark ? 'dark' : 'light'] : (dark ? '#ece4d4' : '#2b2419');
    ctx.beginPath();
    ctx.arc(px(n.x), py(n.y), Math.max(2, radius(n.id) * k), 0, TAU);
    ctx.fill();
  }
  const tl = toWorld(0, 0), br = toWorld(visibleWidth(), innerHeight);
  ctx.strokeStyle = dark ? '#ece4d4' : '#2b2419';
  ctx.strokeRect(px(tl.x), py(tl.y), (br.x - tl.x) * k, (br.y - tl.y) * k);
}
function minimapGo(e) {
  const canvas = $('#minimap'), m = canvas._map;
  if (!m) return;
  const r = canvas.getBoundingClientRect();
  const wx = (e.clientX - r.left - m.ox) / m.k + m.x0;
  const wy = (e.clientY - r.top - m.oy) / m.k + m.y0;
  view.x = visibleWidth() / 2 - wx * view.k;
  view.y = innerHeight / 2 - wy * view.k;
  draw(); save();
}
let presenting = null;
function presentOrder() {
  const order = [], seen = new Set();
  const hidden = typeof foldHidden !== 'undefined' ? foldHidden : new Set();
  const queue = Object.values(space.nodes).filter(n => !n.parents.length)
    .sort((a, b) => (b.id === space.rootId) - (a.id === space.rootId)).map(n => n.id);
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id) || !N(id) || hidden.has(id)) continue;
    seen.add(id);
    order.push(id);
    queue.push(...N(id).children);
  }
  for (const n of Object.values(space.nodes)) if (!seen.has(n.id) && !hidden.has(n.id)) order.push(n.id);
  return order;
}
function showPresent() {
  const bar = $('#presentBar');
  if (!presenting) { bar.hidden = true; return; }
  presenting.order = presenting.order.filter(id => N(id));
  if (!presenting.order.length) { stopPresent(); return; }
  presenting.at = Math.min(presenting.at, presenting.order.length - 1);
  const n = N(presenting.order[presenting.at]);
  if (!n) { presenting = null; bar.hidden = true; return; }
  bar.hidden = false;
  $('#presentTitle').textContent = n.title || 'Untitled';
  $('#presentText').textContent = n.text || '';
  $('#presentCount').textContent = (presenting.at + 1) + ' / ' + presenting.order.length;
  view.k = Math.max(view.k, 0.9);
  view.x = visibleWidth() / 2 - n.x * view.k;
  view.y = innerHeight / 2 - n.y * view.k;
  draw();
}
function startPresent() {
  const order = presentOrder();
  if (!order.length) { toast('Add a note first.'); return; }
  presenting = { order, at: Math.max(0, order.indexOf(selectedId)), fullscreen: false, camera: { ...view } };
  document.documentElement.requestFullscreen?.().then(() => { if (presenting) presenting.fullscreen = true; }).catch(() => {});
  showPresent();
}
function stopPresent() {
  const camera = presenting?.camera;
  presenting = null;
  $('#presentBar').hidden = true;
  $('#presentTitle').textContent = '';
  $('#presentText').textContent = '';
  if (camera) { view.x = camera.x; view.y = camera.y; view.k = camera.k; draw(); }
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
function stepPresent(delta) {
  if (!presenting) return;
  presenting.at = Math.min(presenting.order.length - 1, Math.max(0, presenting.at + delta));
  showPresent();
}
var privacyOn = false;
function setPrivacy(on) {
  privacyOn = on;
  document.body.classList.toggle('privacy', on);
  document.title = on ? 'Arbor' : (space.name || 'Untitled') + ' — Arbor';
  syncDom();   // edge tooltips must drop descriptions while concealed
  toast(on ? 'Privacy mode on. Note contents are concealed.' : 'Privacy mode off.');
}

let minimapQueued = false;
function drawMinimapSoon() {
  if (!minimapOn || minimapQueued) return;
  minimapQueued = true;
  requestAnimationFrame(() => { minimapQueued = false; drawMinimap(); });
}
$('#minimap').addEventListener('pointerdown', e => {
  minimapGo(e);
  const move = ev => minimapGo(ev);
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
});
$('#presentPrev').onclick = () => stepPresent(-1);
$('#presentNext').onclick = () => stepPresent(1);
$('#presentClose').onclick = stopPresent;
addEventListener('keydown', e => {
  if (!presenting || e.isComposing) return;
  const t = e.target;
  if (t.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
  if (e.key === 'ArrowRight' || (e.key === ' ' && !t.closest?.('button'))) { e.preventDefault(); stepPresent(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); stepPresent(-1); }
  else if (e.key === 'Escape') stopPresent();
}, true);
document.addEventListener('fullscreenchange', () => {
  if (presenting && !document.fullscreenElement && presenting.fullscreen) stopPresent();
});
