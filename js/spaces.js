// Spaces menu, sharing, opening files/links, example, keyboard.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

function openSpacesMenu() {
  const r = $('#topbar').getBoundingClientRect();
  const canFile = !readOnly();
  const spaceItem = (id, indent) => {
    const s = store.spaces[id], c = Object.keys(s.nodes).length;
    return { text: s.name || 'Untitled space', hint: c + (c === 1 ? ' note' : ' notes'),
             current: id === space.id && !preview, indent, run: () => switchSpace(id),
             ...(canFile ? { dragSpace: id, onDrop: dragId => fileSpaceIn(dragId, store.spaceFolders[id] || null) } : {}) };
  };
  const unfiled = store.order.filter(id => !store.folders.some(f => f.id === store.spaceFolders[id]));
  const currentFolder = preview ? null : store.spaceFolders[space.id];
  showMenu([
    { label: 'Spaces', ...(canFile ? { onDrop: id => fileSpaceIn(id, null) } : {}) },
    ...unfiled.map(id => spaceItem(id, false)),
    ...store.folders.flatMap(folder => {
      const ids = store.order.filter(id => store.spaceFolders[id] === folder.id);
      const collapsed = !!store.collapsedFolders?.[folder.id];
      return [
        { text: folder.name, icon: 'tree', className: 'folder-head', expanded: !collapsed,
          hint: collapsed ? '▸ ' + ids.length : '▾',
          current: collapsed && ids.includes(space.id) && !preview,
          ...(canFile ? { onDrop: id => fileSpaceIn(id, folder.id) } : {}),
          ...(canFile ? { onContext: () => folderMenu(folder, r.left, r.bottom + 6) } : {}),
          run: () => { if (canFile) toggleFolder(folder); } },
        ...(collapsed ? [] : ids.map(id => spaceItem(id, true))),
      ];
    }),
    '-',
    { text: '＋ New space', run: () => {
      pendingEdits();
      const s = newSpace('New space');
      store.spaces[s.id] = s; store.order.push(s.id);
      if (currentFolder) store.spaceFolders[s.id] = currentFolder;
      switchSpace(s.id);
      scheduleBackup();
      nameEl.focus(); nameEl.select();
    } },
    ...(readOnly() ? [] : [{ text: '＋ New folder', run: newFolder }]),
    { text: 'Open a file', run: () => { fileInput.value = ''; fileInput.click(); } },
    ...(readOnly() ? [] : [{ text: 'Import documents', hint: '›', run: () => showMenu([
      { label: 'Import documents as a new space' },
      { text: 'Folder', hint: '.docx .gdoc .md', run: () => { docFolderInput.value = ''; docFolderInput.click(); } },
      { text: 'Files', hint: 'choose several', run: () => { docFilesInput.value = ''; docFilesInput.click(); } },
    ], r.left, r.bottom + 6) }]),
    ...(preview ? [] : [{ text: 'Version history', run: openHistory }]),
    ...(!preview && advancedOn() ? [{ text: 'Recently Deleted', run: openTrash }] : []),
    ...(advancedOn() ? [{ text: 'Space statistics', run: openStats }, { text: 'Present', run: startPresent }] : []),
    { text: 'Advanced mode', hint: advancedOn() ? 'on' : 'off', run: toggleAdvanced },
    { text: 'Export as', hint: '›', run: () => showMenu([
      { label: 'Export as' },
      { text: 'Markdown', hint: '.md', run: () => downloadBlob(new Blob([exportMarkdown()], { type: 'text/markdown' }), exportBase() + '.md') },
      { text: 'SVG', hint: '.svg', run: () => { const svg = exportSvg(); if (svg) downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), exportBase() + '.svg'); else toast('Add a note first.'); } },
      { text: 'PNG', hint: '.png', run: () => exportPng().catch(() => toast('Could not export this space as PNG.')) },
    ], r.left, r.bottom + 6) },
    ...(readOnly() ? [] : ['-', { text: 'Delete this space', danger: true, run: deleteSpace }]),
  ], r.left, r.bottom + 6);
}
$('#spacesBtn').onclick = () => {
  if (menu.classList.contains('open')) { hideMenu(); return; }
  openSpacesMenu();
};

function switchSpace(id) {
  if (!store.spaces[id]) return;
  if (id === space.id && !preview) return;
  discardFreshIfBlank();
  closePanel(true);
  if (preview) { setPreviewMode(false); clearShareHash(); }
  else saveNow();
  store.currentId = id;
  space = store.spaces[id];
  loadSpaceView();
}
async function deleteSpace() {
  if (!editable()) return;
  const c = Object.keys(space.nodes).length;
  if (!confirm(`Move “${space.name}” and its ${c} note${c === 1 ? '' : 's'} to Recently Deleted for 30 days?`)) return;
  if (!await archiveDeletion(null)) return;
  pendingEdits();
  const id = space.id;
  closePanel(true);
  delete store.spaces[id];
  store.order = store.order.filter(x => x !== id);
  delete store.views[id];
  delete store.autoTidy[id];
  delete store.spaceThemes[id];
  delete store.spaceFolders[id];
  if (!store.order.length) { const s = newSpace('First space'); store.spaces[s.id] = s; store.order.push(s.id); }
  store.currentId = store.order[0];
  space = store.spaces[store.currentId];
  loadSpaceView();
  saveNow();
  scheduleBackup();
}
function loadSpaceView() {
  if (typeof presenting !== 'undefined' && presenting) stopPresent();
  viewFolds.clear();
  closeSearch();
  focusRange.value = '1';
  focusHide.checked = false;
  applyTheme();
  cancelCut();
  chooseOpposition(null);
  for (const e of els.values()) e.g.remove();
  for (const e of edgeEls.values()) e.g.remove();
  els.clear(); edgeEls.clear(); disp.clear();
  undoStack = []; redoStack = []; editingField = null;
  selectedId = null; freshId = null;
  picked.clear(); updatePickBar();
  nameEl.value = space.name;
  document.title = (space.name || 'Untitled') + ' — Arbor';
  enterSpace();
  syncDom();
  syncPositions();
  const v = store.views[space.id];
  if (v) { view.x = v.x; view.y = v.y; view.k = v.k; draw(); } else fit();
  updateAutoTidySwitch();
  if (!preview) saveNow();
}

/* =====================================================================
   Sharing by link or file
   ===================================================================== */
const shareBackdrop = $('#shareBackdrop'), protectShare = $('#protectShare');
let shareSnapshot, shareFile, shareJob = 0, protectedPreview = false;

$('#shareBtn').onclick = () => {
  discardFreshIfBlank();
  if (!Object.keys(space.nodes).length) return;
  // Both outputs describe the same moment, even if another tab edits during setup.
  shareSnapshot = SpaceCodec.encode(space).space;
  $('#shareTitle').textContent = `Share “${space.name || 'Untitled space'}”`;
  const settings = shareSnapshot.settings;
  $('#shareSettings').textContent = `Included in both · ${settings.theme === 'dark' ? 'Dark' : 'Light'} mode · Auto tidy ${settings.autoTidy ? 'on' : 'off'}`;
  if (hasCollapsed(space)) $('#shareSettings').textContent += ' · Recipients can expand collapsed branches and read all hidden notes.';
  protectShare.checked = advancedOn() && protectedPreview;
  resetShareMode();
};
function clearShareFields() {
  shareJob++;
  shareFile = null;
  $('#shareLink').value = $('#sharePassword').value = $('#confirmPassword').value = '';
  $('#downloadBtn').title = $('#protectStatus').textContent = '';
  $('#copyLinkBtn').disabled = $('#downloadBtn').disabled = true;
  $('#shareOutputs').hidden = true;
  $('#sharePassword').disabled = $('#confirmPassword').disabled = $('#encryptBtn').disabled = false;
}
function resetShareMode() {
  if (!advancedOn()) protectShare.checked = false;
  clearShareFields();
  $('#plainNotice').hidden = protectShare.checked;
  $('#protectedNotice').hidden = $('#sharePasswords').hidden = !protectShare.checked;
  if (!protectShare.checked) return prepareShare();
  showShareDialog();
  $('#sharePassword').focus();
}
function showShareDialog() {
  shareBackdrop.classList.add('open');
  if (!shareBackdrop.open) shareBackdrop.showModal();
}
protectShare.onchange = resetShareMode;
$('#encryptBtn').onclick = () => {
  if (!advancedOn()) return;
  const password = $('#sharePassword').value;
  if (!password.trim()) {
    $('#protectStatus').textContent = 'Enter a password.';
    $('#sharePassword').focus();
  } else if (password !== $('#confirmPassword').value) {
    $('#protectStatus').textContent = 'The passwords don’t match.';
    $('#confirmPassword').focus();
  } else {
    $('#protectStatus').textContent = 'Encrypting…';
    $('#sharePassword').disabled = $('#confirmPassword').disabled = $('#encryptBtn').disabled = true;
    prepareShare(password);
  }
};
$('#sharePasswords').onkeydown = e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  if (e.target === $('#sharePassword')) $('#confirmPassword').focus();
  else $('#encryptBtn').click();
};
async function prepareShare(password) {
  const snapshot = shareSnapshot, job = ++shareJob;
  const locked = password !== undefined;
  let link = '', linkError, file;
  try {
    file = locked ? await protectedFile(snapshot, password) : await SpaceCodec.toFile(snapshot);
  } catch (_) {
    if (job !== shareJob) return;
    if (!locked) { closeShare(); toast('Could not prepare this space for sharing.'); return; }
    clearShareFields();
    $('#protectStatus').textContent = 'Could not encrypt this space. Try again in a modern browser over HTTPS.';
    $('#sharePassword').focus();
    return;
  }
  if (job !== shareJob) return;
  try { link = await SpaceCodec.toLink(snapshot, shareBase(), password); }
  catch (e) { linkError = e instanceof LinkSizeError ? e.message : 'Could not make a link. Download the file instead.'; }
  if (job !== shareJob) return;
  shareFile = file;
  $('#sharePassword').value = $('#confirmPassword').value = '';
  $('#sharePasswords').hidden = true;
  $('#shareOutputs').hidden = false;
  const count = Object.keys(snapshot.nodes).length;
  const input = $('#shareLink'), meta = $('#shareMeta'), long = link.length > 8000;
  input.value = link;
  input.disabled = $('#copyLinkBtn').disabled = !link;
  meta.textContent = `${count} note${count === 1 ? '' : 's'} · ${link.length.toLocaleString()} characters` +
    (long ? ' — some chat and email apps cut off very long links. If it won’t open for someone, send it as a file instead.' : '');
  if (!link) meta.textContent = linkError;
  meta.classList.toggle('warn', long || !link);
  $('#copyLinkBtn').textContent = 'Copy link';
  $('#downloadBtn').textContent = 'Download file';
  $('#downloadBtn').disabled = false;
  $('#downloadBtn').title = 'Save as “' + file.name + '”';
  showShareDialog();
  if (link) { input.focus(); input.select(); }
  else $('#downloadBtn').focus();
}
$('#copyLinkBtn').onclick = async () => {
  const input = $('#shareLink'), job = shareJob;
  try { await navigator.clipboard.writeText(input.value); }
  catch (_) {
    if (job !== shareJob) return;
    input.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch (_) {}
    if (!copied) {
      $('#shareMeta').textContent = 'Could not copy. Copy the selected link manually.';
      $('#shareMeta').classList.add('warn');
      return;
    }
  }
  if (job === shareJob) $('#copyLinkBtn').textContent = 'Copied';
};
$('#downloadBtn').onclick = () => {
  if (!shareFile) return;
  const { blob, name } = shareFile;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $('#downloadBtn').textContent = 'Downloaded';
};
function closeShare() {
  shareBackdrop.close();
  shareBackdrop.classList.remove('open');
  shareSnapshot = null;
  clearShareFields();
}
$('#shareClose').onclick = closeShare;
shareBackdrop.oncancel = e => { e.preventDefault(); closeShare(); };
shareBackdrop.addEventListener('pointerdown', e => { if (e.target === shareBackdrop) closeShare(); });

const unlockDialog = $('#unlockDialog'), unlockPassword = $('#unlockPassword');
let pendingUnlock = null;
function finishUnlock(bytes = null) {
  if (!pendingUnlock) return;
  const { resolve } = pendingUnlock;
  pendingUnlock = null;
  unlockPassword.value = '';
  unlockDialog.close();
  resolve(bytes);
}
function requestUnlock(bytes, type) {
  requireCrypto();
  if (bytes.length <= SEALED_OVERHEAD) throw new Error('This protected share is incomplete.');
  if (bytes[0] !== 1) throw new Error('Unknown protected share version.');
  closeShare();
  finishUnlock();
  return new Promise(resolve => {
    pendingUnlock = { bytes, type, resolve };
    $('#unlockStatus').textContent = '';
    unlockPassword.disabled = $('#unlockBtn').disabled = false;
    unlockDialog.showModal();
    unlockPassword.focus();
  });
}
$('#cancelUnlock').onclick = () => finishUnlock();
unlockDialog.oncancel = e => { e.preventDefault(); finishUnlock(); };
unlockPassword.onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing) $('#unlockBtn').click();
};
$('#unlockBtn').onclick = async () => {
  const task = pendingUnlock, password = unlockPassword.value;
  if (!password) { unlockPassword.focus(); return; }
  unlockPassword.value = '';
  unlockPassword.disabled = $('#unlockBtn').disabled = true;
  $('#unlockStatus').textContent = 'Unlocking…';
  try {
    const { key, params } = await shareCipher(task.bytes, password, task.type);
    const plain = await crypto.subtle.decrypt(params, key, task.bytes.subarray(SEALED_HEADER));
    if (pendingUnlock === task) finishUnlock(new Uint8Array(plain));
  } catch (_) {
    if (pendingUnlock !== task) return;
    $('#unlockStatus').textContent = 'Incorrect password or damaged share. Try again.';
    unlockPassword.disabled = $('#unlockBtn').disabled = false;
    unlockPassword.focus();
  }
};

let historyPreview = false;
function setPreviewMode(on, kind = 'space', locked = false) {
  cancelPanelDrag?.();
  previewPanel = on ? { panelPos: store.panelPos, panelSizes: { ...store.panelSizes } } : null;
  preview = on;
  protectedPreview = on && locked;
  historyPreview = on && kind === 'history';
  $('#saveCopyBtn').textContent = historyPreview ? 'Restore copy' : 'Save a copy';
  document.body.classList.toggle('previewing', on);
  placePanel();
  nameEl.readOnly = on;
  $('#previewKind').textContent = historyPreview ? 'Earlier version:' : kind === 'file' ? 'Opened file:' : 'Shared space:';
  $('#previewName').textContent = on ? (space.name || 'Untitled space') : '';
  updateBackupStatus();
}
function clearShareHash() {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}
/** Show a shared space (from a link or a file) as a read-only preview. */
function showShared(shared, kind, locked = false) {
  closeShare();
  discardFreshIfBlank();
  closePanel(true);
  if (!preview) saveNow();
  space = shared;
  if (shared.needsTidy) for (const n of Object.values(shared.nodes)) if (!n.parents.length) tidyPositions(n.id);
  setPreviewMode(true, kind, locked);
  loadSpaceView();
}
async function openSharedLink(url) {
  let shared;
  try { shared = await SpaceCodec.fromLink(url, requestUnlock); }
  catch (e) { toast(e.message); }
  if (url !== location.hash || recovery) return false;
  if (!shared) { clearShareHash(); return false; }
  showShared(shared, 'link', url.startsWith('#s=e'));
  return true;
}
async function openSharedFile(file) {
  let shared, locked = false;
  try {
    let obj = await SpaceCodec.readFile(file);
    if (obj && obj.format === BACKUP_FORMAT) { restoreBackup(obj); return; }
    if (obj?.format === SEALED_FILE) {
      locked = true;
      let bytes = obj.bytes;
      if (!bytes) {
        try { bytes = unb64url(obj.data); }   // older JSON envelope
        catch (_) { throw new Error('This protected file is damaged.'); }
      }
      const plain = await requestUnlock(bytes, 'file');
      if (!plain) return;
      try {
        if (plain[0] === 0x42) {   // 'B': protected backup
          const payload = plain[1] ? await expandBytes(plain.subarray(2), 64 * 1024 * 1024) : plain.subarray(2);
          restoreBackup(decodeBackupPayload(payload));
          return;
        }
        obj = plain[0] === 0x7b ? JSON.parse(new TextDecoder().decode(plain))   // older JSON payload
          : decodeSpacePayload(plain[0] ? await expandBytes(plain.subarray(1), 64 * 1024 * 1024) : plain.subarray(1));
      } catch (_) { throw new Error('This protected file is damaged.'); }
    }
    shared = SpaceCodec.importSpace(obj);
  }
  catch (e) { toast(`Could not open “${file.name}”: ${e.message}`); return; }
  clearShareHash();
  showShared(shared, 'file', locked);
}
/* ---------- Importing documents ----------
   A folder (or several files) of documents becomes one new space:
   one note per document, laid out in a grid, with no connections.
   Everything is read locally; .docx/.odt are unzipped and their XML
   reduced to plain text here, so no dependency or upload is involved.
   A .gdoc file is only a shortcut to Google Docs, so it becomes a
   note holding the link instead of the document text. */
const DOC_EXTS = new Set(['docx', 'odt', 'gdoc', 'md', 'markdown', 'txt', 'text', 'html', 'htm', 'rtf']);
const docExt = name => (String(name || '').match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
const isDocFile = file => DOC_EXTS.has(docExt(file.name)) && !file.name.startsWith('.') && !file.name.startsWith('~$');
const cleanDocLines = lines => lines.map(line => line.replace(/[ \t]+$/g, ''))
  .join('\n').replace(/\n{3,}/g, '\n\n').trim();

async function unzipEntry(bytes, wanted) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This file is not a readable document.');
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  for (let k = 0; k < count; k++) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const flags = view.getUint16(at + 8, true), method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true), extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true), local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    if (name === wanted) {
      if (flags & 1) throw new Error('This document is password-protected.');
      if (packed === 0xffffffff || size === 0xffffffff) throw new Error('This document is too large to import.');
      if (size > 64 * 1024 * 1024) throw new Error('This document is too large to import.');
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + packed);
      if (method === 0) return data;
      if (method !== 8 || typeof DecompressionStream !== 'function') {
        throw new Error('This browser cannot unpack this document.');
      }
      try { return await expandBytes(data, 64 * 1024 * 1024); }
      catch (_) { throw new Error('This document is damaged or too large to import.'); }
    }
    at += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('This file is not a readable document.');
}
function parseDocXml(bytes) {
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('This document is damaged.');
  return doc;
}
const xmlAttr = (el, name) => [...el.attributes].find(a => a.localName === name)?.value || '';
function docxParagraph(p) {
  let text = '';
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      const kind = child.localName;
      if (kind === 't') text += child.textContent;
      else if (kind === 'tab') text += '\t';
      else if (kind === 'br' || kind === 'cr') text += '\n';
      else if (kind === 'del' || kind === 'instrText' || kind === 'txbxContent') continue;
      else walk(child);
    }
  };
  walk(p);
  const style = [...p.getElementsByTagNameNS('*', 'pStyle')].map(el => xmlAttr(el, 'val')).join(' ');
  if (p.getElementsByTagNameNS('*', 'numPr').length && text.trim()) text = '• ' + text.trimStart();
  return /^(Title|Heading)/i.test(style) && text.trim() ? '\n' + text + '\n' : text;
}
async function docxText(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = parseDocXml(await unzipEntry(bytes, 'word/document.xml'));
  const lines = [];
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      if (child.localName === 'p') lines.push(docxParagraph(child));
      else if (child.localName === 'tbl') {
        for (const row of child.childNodes) {
          if (row.localName !== 'tr') continue;
          const cells = [...row.childNodes].filter(c => c.localName === 'tc')
            .map(cell => [...cell.getElementsByTagNameNS('*', 'p')].map(docxParagraph).join('\n').trim());
          lines.push(cells.join(' | '));
        }
      } else if (child.localName !== 'sectPr') walk(child);
    }
  };
  walk(doc.documentElement);
  return cleanDocLines(lines.flatMap(line => line.split('\n')));
}
function odtInline(node) {
  let text = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) { text += child.textContent; continue; }
    if (child.nodeType !== 1) continue;
    const kind = child.localName;
    if (kind === 's') text += ' '.repeat(Math.min(100, Number(xmlAttr(child, 'c')) || 1));
    else if (kind === 'tab') text += '\t';
    else if (kind === 'line-break') text += '\n';
    else if (kind === 'note') continue;
    else text += odtInline(child);
  }
  return text;
}
async function odtText(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = parseDocXml(await unzipEntry(bytes, 'content.xml'));
  const lines = [];
  const walk = (node, inList) => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      const kind = child.localName;
      if (kind === 'p' || kind === 'h') {
        const text = odtInline(child);
        lines.push(kind === 'h' && text.trim() ? '\n' + text + '\n' : inList && text.trim() ? '• ' + text.trimStart() : text);
      } else if (kind === 'table') {
        for (const row of child.getElementsByTagNameNS('*', 'table-row')) {
          const cells = [...row.childNodes].filter(c => c.localName === 'table-cell')
            .map(cell => [...cell.getElementsByTagNameNS('*', 'p')].map(p => odtInline(p).trim()).join('\n'));
          lines.push(cells.join(' | '));
        }
      } else if (kind !== 'automatic-styles' && kind !== 'styles' && kind !== 'font-face-decls') {
        walk(child, inList || kind === 'list');
      }
    }
  };
  walk(doc.documentElement, false);
  return cleanDocLines(lines.flatMap(line => line.split('\n')));
}
function htmlText(source) {
  const doc = new DOMParser().parseFromString(source, 'text/html');
  doc.querySelectorAll('script, style, noscript, svg').forEach(el => el.remove());
  const lines = [];
  const inline = node => {
    let text = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3) text += child.textContent;
      else if (child.nodeType === 1) text += child.localName === 'br' ? '\n' : inline(child);
    }
    return text;
  };
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      const kind = child.localName;
      if (/^h[1-6]$/.test(kind)) lines.push('', inline(child).trim(), '');
      else if (kind === 'li') lines.push('• ' + inline(child).trim());
      else if (kind === 'tr') {
        lines.push([...child.children].map(cell => inline(cell).trim()).join(' | '));
      } else if (['p', 'blockquote', 'pre', 'figcaption'].includes(kind)) lines.push(inline(child).trim());
      else walk(child);
    }
  };
  walk(doc.body);
  return cleanDocLines(lines.length ? lines : [doc.body.textContent || '']);
}
function rtfText(source) {
  const skipKinds = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object',
    'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'themedata', 'colorschememapping',
    'latentstyles', 'datastore', 'generator', 'filetbl', 'listtable', 'listoverridetable', 'rsidtbl']);
  const symbols = { bullet: '• ', endash: '–', emdash: '—', lquote: '‘', rquote: '’',
    ldblquote: '“', rdblquote: '”', ellipsis: '…', tab: '\t', cell: ' | ' };
  let out = '', fallback = 0;
  const stack = [{ skip: false, uc: 1, seen: false }];
  const top = () => stack[stack.length - 1];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') { stack.push({ ...top(), seen: false }); continue; }
    if (ch === '}') { if (stack.length > 1) stack.pop(); continue; }
    if (ch === '\\') {
      const rest = source.slice(i + 1);
      const hex = rest.match(/^'([0-9a-f]{2})/i);
      if (hex) {
        if (!top().skip && !fallback) out += new TextDecoder('windows-1252').decode(Uint8Array.of(parseInt(hex[1], 16)));
        if (fallback) fallback--;
        top().seen = true; i += 3; continue;
      }
      const word = rest.match(/^([a-z]+)(-?\d+)? ?/i);
      if (word) {
        const [, name, arg] = word;
        if (!top().seen && skipKinds.has(name)) top().skip = true;
        top().seen = true;
        i += word[0].length;
        if (top().skip) continue;
        if (name === 'uc') top().uc = Number(arg) || 0;
        else if (name === 'u') {
          const code = Number(arg);
          out += String.fromCharCode(code < 0 ? code + 65536 : code);
          fallback = top().uc;
        } else if (['par', 'line', 'sect', 'row'].includes(name)) out += '\n';
        else if (symbols[name]) out += symbols[name];
        continue;
      }
      const symbol = rest[0] || '';
      if (symbol === '*' && !top().seen) top().skip = true;
      top().seen = true;
      if (!top().skip && '{}~\\'.includes(symbol)) out += symbol === '~' ? '\u00a0' : symbol;
      i += 1; continue;
    }
    if (ch === '\r' || ch === '\n') continue;
    top().seen = true;
    if (fallback) { fallback--; continue; }
    if (!top().skip) out += ch;
  }
  return cleanDocLines(out.split('\n'));
}
async function documentText(file) {
  const ext = docExt(file.name);
  if (ext === 'docx') return docxText(file);
  if (ext === 'odt') return odtText(file);
  const source = (await file.text()).replace(/^\ufeff/, '');
  if (ext === 'html' || ext === 'htm') return htmlText(source);
  if (ext === 'rtf') return rtfText(source);
  if (ext === 'gdoc') {
    let url = '';
    try {
      const data = JSON.parse(source);
      url = String(data.url || (data.doc_id ? `https://docs.google.com/document/d/${data.doc_id}/edit` : ''));
    } catch (_) { /* A damaged shortcut still becomes a note naming the file. */ }
    return 'Google Doc shortcut — the document text is not in this .gdoc file. '
      + 'Export it from Google Docs as .docx to import the text.'
      + (url ? `\n\n${url}` : '');
  }
  return source.replace(/\r\n?/g, '\n').trim();
}
/* Suggest connections between imported notes from their text alone, locally:
   a note mentioning another's title stems from it, and notes sharing rare
   keywords (TF-IDF cosine) link broader -> narrower. No oppositions are
   guessed. Returns [parentIndex, childIndex] pairs, acyclic, at most two
   parents per note. The caller asks before applying any of them. */
const IMPORT_STOP = new Set(('the and for with that this from are was were has have had not but all can '
  + 'will would there their what when where which while about into than then them they been being '
  + 'also more most other some such only over under between through after before because should '
  + 'could upon per via etc one two first second new use used using way ways make made like just').split(' '));
function suggestImportLinks(notes) {
  if (notes.length < 2) return [];
  const words = notes.map(note => {
    const counts = new Map();
    for (const w of (note.title + ' ' + note.text).toLowerCase().match(/[a-z][a-z'-]{3,}/g) || [])
      if (!IMPORT_STOP.has(w)) counts.set(w, (counts.get(w) || 0) + 1);
    return counts;
  });
  const df = new Map();
  for (const counts of words) for (const w of counts.keys()) df.set(w, (df.get(w) || 0) + 1);
  const vectors = words.map(counts => {
    const v = new Map(); let norm = 0;
    for (const [w, c] of counts) {
      const weight = Math.min(c, 3) * Math.log(1 + notes.length / df.get(w));
      v.set(w, weight); norm += weight * weight;
    }
    return { v, norm: Math.sqrt(norm) };
  });
  const candidates = [];
  // Title mentions, indexed by normalized title (and by the basename after
  // the last " / ", since subfolder imports title notes "Sub / Name" but
  // other notes mention just "Name"). Scan each text's word n-grams.
  const byTitle = new Map();
  notes.forEach((note, j) => {
    for (const raw of [note.title, note.title.split(' / ').pop()]) {
      const title = raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (title.length < 4 || IMPORT_STOP.has(title)) continue;
      const single = !title.includes(' ');
      if (single && (df.get(title) || 0) > Math.max(2, notes.length / 4)) continue;
      if (!byTitle.has(title)) byTitle.set(title, []);
      byTitle.get(title).push({ j, score: single ? 1.2 : 2 });
    }
  });
  const byFirstWord = new Map();
  for (const [title, hits] of byTitle) {
    const titleWords = title.split(' ');
    if (!byFirstWord.has(titleWords[0])) byFirstWord.set(titleWords[0], []);
    byFirstWord.get(titleWords[0]).push({ titleWords, hits });
  }
  notes.forEach((note, i) => {
    const textWords = note.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ');
    const seen = new Set();
    for (let a = 0; a < textWords.length; a++) {
      const options = byFirstWord.get(textWords[a]);
      if (!options) continue;
      for (const { titleWords, hits } of options) {
        if (a + titleWords.length > textWords.length) continue;
        let match = true;
        for (let k = 1; k < titleWords.length; k++)
          if (textWords[a + k] !== titleWords[k]) { match = false; break; }
        if (match) for (const { j, score } of hits)
          if (j !== i && !seen.has(j)) { seen.add(j); candidates.push({ parent: j, child: i, score }); }
      }
    }
  });
  // Keyword similarity via an inverted index over terms that are not too
  // common to be distinctive, so large imports stay fast instead of O(n^2).
  const dots = new Map();
  const postings = new Map();
  vectors.forEach(({ v }, i) => {
    for (const [w, weight] of v) {
      if (df.get(w) > Math.max(20, notes.length / 4)) continue;
      if (!postings.has(w)) postings.set(w, []);
      postings.get(w).push([i, weight]);
    }
  });
  for (const list of postings.values())
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const key = list[a][0] * notes.length + list[b][0];
      dots.set(key, (dots.get(key) || 0) + list[a][1] * list[b][1]);
    }
  for (const [key, dot] of dots) {
    const i = Math.floor(key / notes.length), j = key % notes.length;
    const a = vectors[i], b = vectors[j];
    if (!a.norm || !b.norm) continue;
    const score = dot / (a.norm * b.norm);
    if (score < 0.35) continue;
    // Broader note (more distinct terms) becomes the parent.
    const [parent, child] = words[i].size >= words[j].size ? [i, j] : [j, i];
    candidates.push({ parent, child, score });
  }
  candidates.sort((x, y) => y.score - x.score);
  const links = [], parentsOf = notes.map(() => []), childrenOf = notes.map(() => []);
  // Incremental topological order: a link parent->child can only close a
  // cycle when child already precedes parent, and then only nodes between
  // them need checking (iteratively, so long chains cannot overflow).
  const position = notes.map((_, i) => i);
  const order = notes.map((_, i) => i);
  const wouldCycle = (parent, child) => {
    if (position[parent] < position[child]) return false;
    const seen = new Set([child]), stack = [child], reached = [];
    while (stack.length) {
      const node = stack.pop();
      reached.push(node);
      for (const next of childrenOf[node])
        if (!seen.has(next) && position[next] <= position[parent]) { seen.add(next); stack.push(next); }
    }
    if (seen.has(parent)) return true;
    // Move reached nodes after parent, keeping their relative order;
    // only the slice between child and parent changes.
    const from = position[child], to = position[parent];
    const slice = order.slice(from, to + 1);
    const moved = reached.sort((a, b) => position[a] - position[b]);
    const kept = slice.filter(node => !seen.has(node));
    [...kept, ...moved].forEach((node, i) => { order[from + i] = node; position[node] = from + i; });
    return false;
  };
  // Very large imports keep one parent per note and use union-find, so a
  // long mention chain stays linear instead of quadratic.
  const maxParents = notes.length > 3000 ? 1 : 2;
  const component = notes.map((_, i) => i);
  // Iterative find with path halving: a recursive find overflows the
  // stack on a long mention chain, which is the case this path exists for.
  const find = x => {
    while (component[x] !== x) { component[x] = component[component[x]]; x = component[x]; }
    return x;
  };
  for (const { parent, child } of candidates) {
    if (parentsOf[child].length >= maxParents || parentsOf[child].includes(parent)) continue;
    if (maxParents === 1) {
      if (find(parent) === find(child)) continue;
      component[find(parent)] = find(child);
    } else if (wouldCycle(parent, child)) continue;
    parentsOf[child].push(parent); childrenOf[parent].push(child);
    links.push([parent, child]);
  }
  return links;
}
async function importDocuments(entries) {
  if (!editable()) return;
  const docs = entries.filter(entry => isDocFile(entry.file));
  const skipped = entries.filter(entry => !isDocFile(entry.file)
    && !entry.file.name.startsWith('.') && !entry.file.name.startsWith('~$')).length;
  if (!docs.length) {
    toast('No supported documents found. Arbor imports .docx, .odt, .gdoc, .md, .txt, .html and .rtf files.');
    return;
  }
  const total = docs.reduce((sum, entry) => sum + entry.file.size, 0);
  if (total > LINK_BYTES && !confirm(`These ${docs.length} documents total ${(total / 1048576).toFixed(1)} MiB. `
      + 'Importing them may slow down this tab and may exceed local storage. Continue only if you trust the files.')) return;
  docs.sort((a, b) => (a.path || a.file.name).localeCompare(b.path || b.file.name, undefined,
    { numeric: true, sensitivity: 'base' }));
  const roots = docs.map(entry => (entry.path || '').split('/').filter(Boolean));
  const folder = roots.every(parts => parts.length > 1 && parts[0] === roots[0][0]) ? roots[0][0] : '';
  const notes = [], failed = [];
  let shortcuts = 0;
  for (const entry of docs) {
    try {
      const text = await documentText(entry.file);
      if (docExt(entry.file.name) === 'gdoc') shortcuts++;
      const parts = (entry.path || '').split('/').filter(Boolean);
      const base = entry.file.name.replace(/\.[^.]+$/, '').trim() || 'Untitled';
      const title = (parts.length > 2 ? parts.slice(1, -1).join(' / ') + ' / ' : '') + base;
      notes.push({ title: title.slice(0, 200), text, created: entry.file.lastModified || Date.now() });
    } catch (e) { failed.push(entry.file.name); }
  }
  if (!notes.length) {
    toast(`Could not import ${failed.length === 1 ? `“${failed[0]}”` : 'those documents'}.`);
    return;
  }
  if (advancedOn()) {
    await refreshStorageEstimate();
    const extra = JSON.stringify(notes).length * 2 + notes.length * 200;
    const projected = storageUsage(extra);
    if (projected && projected.fraction >= STORAGE_WARN && !confirm(
      `Importing these notes would use an estimated ${formatBytes(extra)} more, bringing browser storage `
      + `to about ${storageEstimateText(extra)} of the browser quota. Continue?`)) return;
  }
  const links = suggestImportLinks(notes);
  const connect = links.length > 0 && confirm(
    `Arbor found ${links.length} likely connection${links.length === 1 ? '' : 's'} between these notes `
    + 'from their text (title mentions and shared keywords). Connect them? '
    + 'Cancel imports them unconnected; either way you can edit links afterward.');
  pendingEdits();
  const imported = newSpace(folder || (notes.length === 1 ? notes[0].title : 'Imported documents'));
  const columns = Math.max(1, Math.ceil(Math.sqrt(notes.length * 1.6)));
  const ids = notes.map(note => {
    const id = uid();
    imported.nodes[id] = { id, title: note.title, text: note.text, parents: [], children: [],
      x: 0, y: 0, created: note.created };
    return id;
  });
  if (connect) for (const [parent, child] of links) {
    imported.nodes[ids[child]].parents.push(ids[parent]);
    imported.nodes[ids[parent]].children.push(ids[child]);
  }
  notes.forEach((note, i) => {
    const node = imported.nodes[ids[i]];
    node.x = (i % columns - (columns - 1) / 2) * 190;
    node.y = (Math.floor(i / columns) - (Math.ceil(notes.length / columns) - 1) / 2) * 190;
  });
  // Start from a root with the most descendants when connections were made.
  imported.rootId = ids.reduce((best, id) =>
    imported.nodes[id].children.length > imported.nodes[best].children.length ? id : best, ids[0]);
  const currentFolder = store.spaceFolders[space.id];
  store.spaces[imported.id] = imported;
  store.order.push(imported.id);
  if (currentFolder) store.spaceFolders[imported.id] = currentFolder;
  switchSpace(imported.id);
  scheduleBackup();
  const extra = [
    shortcuts ? `${shortcuts} .gdoc shortcut${shortcuts === 1 ? '' : 's'} imported as link${shortcuts === 1 ? '' : 's'}` : '',
    skipped ? `${skipped} unsupported file${skipped === 1 ? '' : 's'} skipped` : '',
    failed.length ? `could not read ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}` : '',
  ].filter(Boolean).join('; ');
  toast(`Imported ${notes.length} note${notes.length === 1 ? '' : 's'} into “${imported.name}”`
    + (connect ? `, with ${links.length} connection${links.length === 1 ? '' : 's'} from their text.` : ', with no connections.')
    + (extra ? ` ${extra[0].toUpperCase() + extra.slice(1)}.` : ''));
}
const fileInput = $('#fileInput'), docFolderInput = $('#docFolderInput'), docFilesInput = $('#docFilesInput');
fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (file) openSharedFile(file);
});
for (const input of [docFolderInput, docFilesInput]) {
  input.addEventListener('change', () => {
    const entries = [...input.files].map(file => ({ file, path: file.webkitRelativePath || '' }));
    input.value = '';
    if (entries.length) importDocuments(entries);
  });
}
async function droppedEntries(dataTransfer) {
  const entries = [...dataTransfer.items].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dataTransfer.files].map(file => ({ file, path: '' }));
  const found = [];
  const walk = async entry => {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject)).catch(() => null);
      if (file) found.push({ file, path: entry.fullPath.replace(/^\//, '') });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject)).catch(() => []);
        if (!batch.length) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const entry of entries) await walk(entry);
  return found;
}

// Drop a file anywhere on the page to open it, or documents/a folder to import them.
let dragDepth = 0;
const draggingFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', e => { if (!draggingFiles(e)) return; e.preventDefault(); dragDepth++; document.body.classList.add('file-over'); });
addEventListener('dragover', e => { if (draggingFiles(e)) e.preventDefault(); });
addEventListener('dragleave', e => { if (!draggingFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('file-over'); } });
addEventListener('drop', async e => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('file-over');
  if (recovery || historyDialog.open || trashDialog.open || unlockDialog.open) return;
  const entries = await droppedEntries(e.dataTransfer);
  if (entries.some(entry => isDocFile(entry.file))) importDocuments(entries);
  else if (entries.length === 1) openSharedFile(entries[0].file);
  else if (entries.length) toast('No supported documents found. Arbor imports .docx, .odt, .gdoc, .md, .txt, .html and .rtf files.');
});

$('#saveCopyBtn').onclick = () => {
  pendingEdits();
  const copy = normalizeSpace(JSON.parse(JSON.stringify(space)));
  copy.id = uid();
  copy.created = copy.updated = Date.now();
  if (historyPreview) copy.name += ' (restored)';
  else if (Object.values(store.spaces).some(s => s.name === copy.name)) copy.name += ' (shared copy)';
  store.spaces[copy.id] = copy;
  importSettings(copy.id, space.settings);
  store.order.push(copy.id);
  store.currentId = copy.id;
  store.views[copy.id] = { x: view.x, y: view.y, k: view.k };
  closePanel(true);
  setPreviewMode(false);
  clearShareHash();
  space = copy;
  loadSpaceView();
  scheduleBackup();
  saveNow().then(ok => { if (ok) toast(`Saved “${copy.name}” to your spaces. It's yours to edit now.`); });
};
$('#closePreviewBtn').onclick = () => {
  closePanel(true);
  setPreviewMode(false);
  clearShareHash();
  space = store.spaces[store.currentId];
  loadSpaceView();
};
addEventListener('hashchange', () => {
  if (starting || recovery) return;
  finishUnlock();
  if (location.hash.startsWith(SpaceCodec.LINK_PREFIX)) openSharedLink(location.hash);
});

/* =====================================================================
   Example
   ===================================================================== */
$('#loadExample').onclick = () => {
  if (!editable()) return;
  checkpoint();
  const add = (title, text, ...parents) => {
    const n = { id: uid(), title, text, parents, children: [], x: 0, y: 0, created: Date.now() };
    space.nodes[n.id] = n;
    for (const p of parents) N(p).children.push(n.id);
    return n.id;
  };
  const root = add('What is knowledge?', 'The guiding question. What separates knowing that p from merely believing it, or from guessing correctly?');
  space.rootId = root;
  const jtb = add('Justified true belief', 'The classical analysis: S knows that p if and only if p is true, S believes p, and S is justified in believing p.', root);
  const g = add('Gettier cases', 'Counterexamples in which someone has a justified true belief that is true only by luck. Intuitively, that is not knowledge.', jtb);
  add('No false lemmas', 'Add a fourth condition: the justification must not rest on any false belief.', g);
  const rel = add('Reliabilism', 'Swap internal justification for belief formed by a reliable process.', g);
  const vir = add('Virtue epistemology', 'Knowledge is true belief whose truth comes from the believer’s cognitive competence.', g);
  add('Safety condition', 'A belief is safe if it could not easily have been false. Both reliabilists and virtue theorists lean on some such modal condition.', rel, vir);
  space.oppositions.push([rel, vir]);   // rival accounts of the same condition
  add('Infallibilism', 'Raise the bar: justification must guarantee truth. The worry is that this leaves us knowing almost nothing.', jtb);
  add('Knowledge first', 'Perhaps knowledge cannot be analysed at all. Treat it as basic, and explain belief and evidence in terms of it.', root);
  add('Pragmatist account', 'Knowledge as warranted assertibility: whatever survives inquiry and guides successful action.', root);
  const sk = add('Skepticism', 'We cannot rule out radical deception, so perhaps we know nothing about the external world.', root);
  add('“Here is one hand”', 'Moore: I am more certain that I have hands than I am of any premise in the skeptic’s argument.', sk);
  add('Contextualism', '“Knows” shifts with conversational standards. The skeptic raises the standards without refuting everyday knowledge.', sk);
  // The example button only shows in an empty space, so lay the example
  // out the way Auto tidy would: turning Auto tidy on must not move it.
  freshTidy();
  commit();
  fit();
};

/* =====================================================================
   Keyboard, help, toast
   ===================================================================== */
document.addEventListener('keydown', e => {
  if (recovery || historyDialog.open || trashDialog.open || unlockDialog.open || shareBackdrop.open) return;
  if (cancelPanelDrag && e.key === 'Escape') { e.preventDefault(); cancelPanelDrag(); return; }
  if (gesture?.mode === 'cut') {
    if (e.key === 'Escape') cancelCut();
    return;
  }
  const typing = e.target instanceof Element && e.target.matches('input, textarea, select');
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openSearch();
    return;
  }
  if (!searchPanel.hidden) {
    if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); closeSearch(true); }
    return;
  }
  if (e.key === 'Escape') {
    if (menu.classList.contains('open')) hideMenu();
    else if (opposeSource) chooseOpposition(null);
    else if (picked.size) setPicked([]);
    else if (selectedId) closePanel();
    return;
  }
  if (typing) return;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && (picked.size || selectedId)) { e.preventDefault(); deleteNotes(actingOn()); }
  else if (mod && e.key.toLowerCase() === 'c' && actingOn().length && !String(getSelection())) {
    e.preventDefault();
    const k = actingOn().length;
    copyNotes(actingOn());
    toast((k === 1 ? 'Copied the note.' : `Copied ${k} notes.`) + ' Paste with Ctrl+V where the pointer is.');
  }
  else if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); paste(); }
  else if (!mod && e.key.toLowerCase() === 'f') fit();
  else if (!mod && (e.key === '+' || e.key === '=')) zoomAt(visibleWidth() / 2, innerHeight / 2, 1.25);
  else if (!mod && e.key === '-') zoomAt(visibleWidth() / 2, innerHeight / 2, 0.8);
});

/* Advanced mode toggle (board #321). Turning it off closes any gated
   surface already open and re-renders folds expanded, without touching
   collapsed flags, trash contents or protected files. It is a local UI
   setting, so it persists even from a read-only preview (the store
   merge is field-scoped and never writes the preview space). */
function applyAdvanced(refresh = true) {
  document.body.classList.toggle('advanced', advancedOn());
  if (!advancedOn()) {
    cancelCut();
    if (typeof presenting !== 'undefined' && presenting) stopPresent();
    focusTools.hidden = true;
    for (const id of ['#statsDialog', '#trashDialog', '#protectBackupDialog']) {
      const d = $(id);
      if (d.open) d.close();
    }
    if (protectShare.checked) {
      protectShare.checked = false;
      if (shareBackdrop.open) resetShareMode();
    }
  }
  if (!refresh) return;   // boot: loadSpaceView renders next
  syncDom();
  syncFocus();
  if (selectedId && N(selectedId)) refreshPanel();
}
function toggleAdvanced() {
  store.advanced = !advancedOn();
  applyAdvanced();
  toast(store.advanced
    ? 'Advanced mode is on: collapse, focus, presenting, statistics, Recently Deleted and password protection are available.'
    : 'Advanced mode is off. Your notes, collapsed branches and deleted items are unchanged.');
  saveNow();
}
function setHelp(hidden) {
  store.helpHidden = hidden;
  $('#help').style.display = hidden ? 'none' : '';
  $('#helpToggle').style.display = hidden ? 'inline-flex' : 'none';
  save();
}
$('#autoTidyBtn').onclick = () => {
  if (!editable()) return;
  pendingEdits();
  if (store.autoTidy[space.id]) {
    delete store.autoTidy[space.id];
    toast('Auto tidy is off. Notes stay where you put them.');
  } else {
    checkpoint();
    store.autoTidy[space.id] = true;
    discardFreshIfBlank();
    freshTidy();
    commit();
    toast('Auto tidy is on for this space: it re-tidies after every change.');
  }
  updateAutoTidySwitch();
  saveNow();
  scheduleBackup();
};
