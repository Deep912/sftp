let currentPath = '/';
let currentItems = [];
let maxUploadBytes = Infinity;

// Default: most recently edited first. Clicking a column header changes it
// until the page is reloaded.
let sortState = { key: 'modified', dir: 'desc' };

// ---------- Helpers ----------
function fmtSize(bytes) {
  if (bytes === undefined || bytes === null) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  return (bytes / 1024 / 1024 / 1024).toFixed(1) + ' GB';
}

function fmtDay(ts) {
  const d = new Date(ts);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  let day = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  if (d.toDateString() === new Date().toDateString()) day = 'Today';
  else if (d.toDateString() === yesterday.toDateString()) day = 'Yesterday';

  return day;
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Toasts ----------
function toast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, 3500);
}

// ---------- Confirm dialog ----------
// Resolves true only if the action button is pressed. Cancel, Esc and clicking
// outside the box all count as "no".
function confirmDialog({ title, body, okLabel, cancelLabel = 'Cancel' }) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('confirmOverlay');
    const okBtn = document.getElementById('confirmOk');
    const cancelBtn = document.getElementById('confirmCancel');
    const previousFocus = document.activeElement;

    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmBody').textContent = body;
    okBtn.textContent = okLabel;
    cancelBtn.textContent = cancelLabel;
    overlay.style.display = 'flex';
    cancelBtn.focus();

    const close = (result) => {
      overlay.style.display = 'none';
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      overlay.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
      if (previousFocus) previousFocus.focus();
      resolve(result);
    };
    const onOk = () => close(true);
    const onCancel = () => close(false);
    const onOutside = (e) => { if (e.target === overlay) close(false); };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Tab') {
        // Only two buttons, so Tab just swaps between them.
        e.preventDefault();
        (document.activeElement === cancelBtn ? okBtn : cancelBtn).focus();
      }
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    overlay.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
  });
}

// ---------- Icons ----------
const glyph = (paths) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">${paths}</svg>`;
const line = (d) => `<path d="${d}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;

// Coloured tile for each kind of item. The colours are the .kind-* classes in style.css.
const KIND_ICONS = {
  folder: glyph('<path d="M3 7.5a2.5 2.5 0 0 1 2.5-2.5h3.7a2 2 0 0 1 1.4.6L12 7h6.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9Z" fill="currentColor"/>'),
  image: glyph(line('M4 17l4.5-5 3.5 4 2.5-2.5L20 18M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM15.5 8.5h.01')),
  pdf: '<span class="kind-label" aria-hidden="true">PDF</span>',
  document: glyph(line('M6 6h12M6 10h12M6 14h12M6 18h7')),
  sheet: glyph(line('M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM4 9.5h16M4 14.7h16M10 9.5V20')),
  slides: glyph(line('M4 5h16v10H4zM12 15v4M8.5 19h7')),
  archive: glyph(line('M4 8h16v11H4zM4 8l2-3h12l2 3M10 12h4')),
  audio: glyph(line('M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z')),
  video: glyph('<path d="M8 5.5v13a1 1 0 0 0 1.5.85l10.5-6.5a1 1 0 0 0 0-1.7L9.5 4.65A1 1 0 0 0 8 5.5Z" fill="currentColor"/>'),
  code: glyph(line('M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5')),
  file: glyph(line('M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 3v5h5')),
};

const KIND_EXTENSIONS = {
  image: 'jpg jpeg png gif webp svg bmp heic tif tiff ico',
  pdf: 'pdf',
  document: 'doc docx odt rtf txt md pages',
  sheet: 'xls xlsx csv ods numbers',
  slides: 'ppt pptx odp key',
  archive: 'zip rar 7z tar gz tgz bz2 xz bak iso',
  audio: 'mp3 wav m4a aac flac ogg',
  video: 'mp4 mov avi mkv webm wmv m4v',
  code: 'js ts json html css xml yml yaml sql py java cs php sh ps1 bat log ini conf',
};
const kindByExtension = new Map(
  Object.entries(KIND_EXTENSIONS).flatMap(([kind, list]) => list.split(' ').map((ext) => [ext, kind]))
);

function kindOf(item) {
  if (item.type === 'dir') return 'folder';
  const dot = item.name.lastIndexOf('.');
  return (dot > 0 && kindByExtension.get(item.name.slice(dot + 1).toLowerCase())) || 'file';
}

const chevronIcon = `<svg class="chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 5l7 7-7 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const downloadIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 3v12M12 15l-4-4M12 15l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const deleteIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 6h16M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// ---------- Auth ----------
async function checkAuth() {
  const res = await fetch('/api/whoami');
  if (!res.ok) {
    window.location.href = '/login.html';
    return;
  }
  const data = await res.json();
  maxUploadBytes = data.maxUploadBytes;
  document.getElementById('whoami').textContent = data.username;
  document.getElementById('userAvatar').textContent = data.username.charAt(0).toUpperCase();
}

document.getElementById('logoutBtn').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  window.location.href = '/login.html';
});

// ---------- Breadcrumb ----------
// The open folder is the big title; the breadcrumb above it lists the folders it is in.
function renderBreadcrumb(p) {
  const parts = p.split('/').filter(Boolean);
  document.getElementById('folderTitle').textContent = parts.length ? parts[parts.length - 1] : 'Home';

  const crumb = document.getElementById('breadcrumb');
  crumb.innerHTML = '';
  const parents = ['Home', ...parts].slice(0, -1);
  parents.forEach((name, i) => {
    const btn = document.createElement('button');
    btn.className = 'crumb';
    btn.textContent = name;
    btn.addEventListener('click', () => loadDir('/' + parts.slice(0, i).join('/')));
    crumb.appendChild(btn);
    crumb.insertAdjacentHTML('beforeend', chevronIcon);
  });
}

// ---------- Sorting ----------
function compareNames(a, b) {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

// Folders always stay above files; the chosen column orders each group.
function sortItems(items) {
  const { key, dir } = sortState;
  const sign = dir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    let diff = 0;
    if (key === 'name') diff = compareNames(a, b);
    else if (key === 'modified') diff = (a.modifyTime || 0) - (b.modifyTime || 0);
    else if (key === 'size' && a.type === 'file') diff = a.size - b.size;
    return diff * sign || compareNames(a, b);
  });
}

const SORT_HINTS = {
  name: { asc: 'A to Z', desc: 'Z to A' },
  size: { asc: 'smallest first', desc: 'largest first' },
  modified: { asc: 'oldest first', desc: 'newest first' },
};
const sortButtons = document.querySelectorAll('#sortControl button');

function renderSortControl() {
  sortButtons.forEach((btn) => {
    const key = btn.dataset.sort;
    const active = key === sortState.key;
    btn.setAttribute('aria-pressed', active);
    btn.dataset.dir = active ? sortState.dir : '';
    btn.title = active ? `Sorted ${SORT_HINTS[key][sortState.dir]}. Click to reverse.` : '';
  });
}

sortButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.sort;
    if (sortState.key === key) {
      sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
    } else {
      // Names read best A–Z; dates and sizes are most useful newest/largest first.
      sortState = { key, dir: key === 'name' ? 'asc' : 'desc' };
    }
    renderList();
  });
});

// ---------- Search (filters the open folder by name) ----------
const searchInput = document.getElementById('searchInput');
searchInput.addEventListener('input', () => renderList());

function filterItems(items) {
  const query = searchInput.value.trim().toLowerCase();
  return query ? items.filter((i) => i.name.toLowerCase().includes(query)) : items;
}

function renderEmptyState(visibleCount) {
  const noMatches = currentItems.length > 0;
  document.getElementById('emptyState').style.display = visibleCount ? 'none' : 'flex';
  document.getElementById('emptyTitle').textContent = noMatches
    ? `Nothing here matches "${searchInput.value.trim()}"`
    : 'This folder is empty';
  document.getElementById('emptyHint').textContent = noMatches
    ? 'Search only looks in the open folder, not inside its subfolders'
    : 'Drag files anywhere on this page, or use the Upload button';
}

// ---------- Folder summary ----------
function renderSummary(items) {
  const files = items.filter((i) => i.type === 'file');
  const folders = items.length - files.length;
  const parts = [];
  if (folders) parts.push(`${folders} folder${folders === 1 ? '' : 's'}`);
  if (files.length) {
    parts.push(`${files.length} file${files.length === 1 ? '' : 's'}`);
    parts.push(fmtSize(files.reduce((sum, f) => sum + f.size, 0)));
  }
  document.getElementById('listSummary').textContent = parts.join(' · ');
}

// ---------- Directory listing ----------
async function loadDir(p) {
  const loading = document.getElementById('loadingState');
  const list = document.getElementById('fileList');
  loading.style.display = 'flex';
  list.style.opacity = '0.4';

  try {
    const res = await fetch('/api/list?path=' + encodeURIComponent(p));
    if (res.status === 401) {
      window.location.href = '/login.html';
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      toast(data.error || 'Could not load folder.', 'error');
      return;
    }
    const opened = data.path !== currentPath;
    if (opened) searchInput.value = '';
    currentPath = data.path;
    renderBreadcrumb(currentPath);
    currentItems = data.items;
    renderList();
    if (opened) slideIn(list);
  } catch (err) {
    toast('Could not reach the server.', 'error');
  } finally {
    loading.style.display = 'none';
    list.style.opacity = '1';
  }
}

// A quick, light transition when a different folder opens.
function slideIn(el) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.animate(
    [{ opacity: 0, transform: 'translateX(14px)' }, { opacity: 1, transform: 'none' }],
    { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
  );
}

async function deleteFile(item, fullPath) {
  const ok = await confirmDialog({
    title: 'Delete this file?',
    body: `"${item.name}" will be permanently deleted.`,
    okLabel: 'Delete',
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/delete?path=' + encodeURIComponent(fullPath), { method: 'DELETE' });
    const d = await r.json();
    if (r.ok) {
      toast(`Deleted "${item.name}"`, 'success');
      loadDir(currentPath);
    } else {
      toast(d.error || 'Delete failed.', 'error');
    }
  } catch (err) {
    toast('Delete failed.', 'error');
  }
}

function renderRow(item) {
  const fullPath = (currentPath === '/' ? '' : currentPath) + '/' + item.name;
  const isFolder = item.type === 'dir';
  const kind = kindOf(item);
  const day = item.modifyTime ? fmtDay(item.modifyTime) : '';
  const time = item.modifyTime ? fmtTime(item.modifyTime) : '';
  const fullDate = item.modifyTime ? new Date(item.modifyTime).toLocaleString() : '';

  // The date is a column on wide screens and moves under the name on phones.
  const content = `
    <span class="kind-tile kind-${kind}">${KIND_ICONS[kind]}</span>
    <span class="row-text">
      <span class="row-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
      <span class="row-sub">${isFolder ? 'Folder' : fmtSize(item.size)}<span class="row-sub-date">${day ? ' · ' + day : ''}</span></span>
    </span>
    <span class="row-date" title="${fullDate}">${day}<span class="row-time">${time}</span></span>`;

  const li = document.createElement('li');
  if (isFolder) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'row row-folder';
    btn.innerHTML = content + `<span class="row-actions">${chevronIcon}</span>`;
    btn.addEventListener('click', () => loadDir(fullPath));
    li.appendChild(btn);
    return li;
  }

  li.className = 'row';
  li.innerHTML = content;
  const actions = document.createElement('span');
  actions.className = 'row-actions';

  const dl = document.createElement('a');
  dl.href = '/api/download?path=' + encodeURIComponent(fullPath);
  dl.className = 'icon-btn';
  dl.title = 'Download';
  dl.setAttribute('aria-label', `Download ${item.name}`);
  dl.innerHTML = downloadIcon;
  actions.appendChild(dl);

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'icon-btn danger';
  del.title = 'Delete';
  del.setAttribute('aria-label', `Delete ${item.name}`);
  del.innerHTML = deleteIcon;
  del.addEventListener('click', () => deleteFile(item, fullPath));
  actions.appendChild(del);

  li.appendChild(actions);
  return li;
}

// Home usually holds just one main folder with everything else inside it. Then it is
// shown as a single large card, without the search, sorting and upload controls.
function onlyMainFolder() {
  return currentPath === '/' && currentItems.length === 1 && currentItems[0].type === 'dir';
}

function renderMainFolder(item) {
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'main-folder';
  btn.innerHTML = `
    <svg class="main-folder-art" viewBox="0 0 120 100" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="mainFolderBack" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#8b93ff"/><stop offset="1" stop-color="#5b5ff0"/></linearGradient>
        <linearGradient id="mainFolderFront" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#dfe4ff"/><stop offset="1" stop-color="#a9b4ff"/></linearGradient>
      </defs>
      <path d="M12 24a10 10 0 0 1 10-10h22a10 10 0 0 1 7 3l5 5a10 10 0 0 0 7 3h35a10 10 0 0 1 10 10v45H12Z" fill="url(#mainFolderBack)"/>
      <g class="main-folder-paper">
        <rect x="28" y="28" width="64" height="50" rx="7" fill="#fff"/>
        <path d="M38 40h26M38 49h42" stroke="#c7d2fe" stroke-width="4" stroke-linecap="round"/>
      </g>
      <path d="M18 46h84a11 11 0 0 1 11 12.5l-4 24A11 11 0 0 1 98 92H22a11 11 0 0 1-11-9.5l-4-24A11 11 0 0 1 18 46Z" fill="url(#mainFolderFront)"/>
    </svg>
    <span class="row-text">
      <span class="main-folder-name">${escapeHtml(item.name)}</span>
      <span class="main-folder-sub">${item.modifyTime ? 'Modified ' + fmtDay(item.modifyTime) : 'Folder'}</span>
    </span>
    <span class="main-folder-open">Open ${chevronIcon}</span>`;
  btn.addEventListener('click', () => loadDir('/' + item.name));
  li.appendChild(btn);
  return li;
}

function renderList() {
  const landing = onlyMainFolder();
  document.body.classList.toggle('home-landing', landing);
  if (landing) {
    renderEmptyState(1);
    document.getElementById('fileList').replaceChildren(renderMainFolder(currentItems[0]));
    return;
  }

  const items = sortItems(filterItems(currentItems));
  renderSortControl();
  renderSummary(items);
  renderEmptyState(items.length);
  document.getElementById('fileList').replaceChildren(...items.map(renderRow));
}

// ---------- Upload (shared by button + drag-drop), with progress ----------
function uploadFile(file, dir, overwrite) {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    // The file must come last: the server starts storing it as soon as it arrives.
    formData.append('path', dir);
    formData.append('overwrite', overwrite);
    formData.append('file', file);

    const xhr = new XMLHttpRequest();
    const id = 'up-' + Math.random().toString(36).slice(2);
    const bar = createProgressToast(id, file.name);

    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        updateProgressToast(id, pct);
      }
    });

    xhr.addEventListener('load', () => {
      removeProgressToast(id);
      if (xhr.status >= 200 && xhr.status < 300) {
        toast(`Uploaded "${file.name}"`, 'success');
        resolve();
      } else {
        let msg = 'Upload failed.';
        try { msg = JSON.parse(xhr.responseText).error || msg; } catch (e) {}
        toast(`"${file.name}": ${msg}`, 'error');
        reject(new Error(msg));
      }
    });

    xhr.addEventListener('error', () => {
      removeProgressToast(id);
      toast(`"${file.name}": upload failed.`, 'error');
      reject(new Error('network error'));
    });

    xhr.open('POST', '/api/upload');
    xhr.send(formData);
  });
}

function createProgressToast(id, filename) {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast toast-progress';
  el.id = id;
  el.innerHTML = `
    <div class="progress-label">${escapeHtml(filename)}</div>
    <div class="progress-track"><div class="progress-fill" style="width:0%"></div></div>
  `;
  container.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  return el;
}

function updateProgressToast(id, pct) {
  const el = document.getElementById(id);
  if (el) el.querySelector('.progress-fill').style.width = pct + '%';
}

function removeProgressToast(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('show');
  setTimeout(() => el.remove(), 250);
}

// Returns the names in `files` that are already taken in `dir`, by files or by folders.
async function findExisting(files, dir) {
  const taken = { files: new Set(), folders: new Set() };
  for (const file of files) {
    const fullPath = (dir === '/' ? '' : dir) + '/' + file.name;
    const res = await fetch('/api/exists?path=' + encodeURIComponent(fullPath));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    if (data.exists) (data.isFolder ? taken.folders : taken.files).add(file.name);
  }
  return taken;
}

function confirmReplace(names) {
  if (names.length === 1) {
    return confirmDialog({
      title: 'Replace this file?',
      body: `"${names[0]}" already exists in this folder. Uploading will replace it.`,
      okLabel: 'Replace',
      cancelLabel: "Don't replace",
    });
  }
  const shown = names.slice(0, 3).map((n) => `"${n}"`).join(', ');
  const more = names.length > 3 ? ` and ${names.length - 3} more` : '';
  return confirmDialog({
    title: `Replace ${names.length} files?`,
    body: `These already exist in this folder: ${shown}${more}. Uploading will replace them.`,
    okLabel: 'Replace all',
    cancelLabel: 'Skip these',
  });
}

async function handleFiles(fileList) {
  const dir = currentPath; // keep the target even if the user opens another folder
  let files = Array.from(fileList).filter((file) => {
    if (file.size <= maxUploadBytes) return true;
    toast(`"${file.name}" is too big (${fmtSize(file.size)}). The limit is ${fmtSize(maxUploadBytes)}.`, 'error');
    return false;
  });

  let existing;
  try {
    const taken = await findExisting(files, dir);
    taken.folders.forEach((name) => toast(`"${name}": a folder with this name already exists.`, 'error'));
    files = files.filter((file) => !taken.folders.has(file.name));
    existing = taken.files;
  } catch (err) {
    toast(err.message || 'Could not reach the server.', 'error');
    return;
  }
  if (existing.size && !(await confirmReplace([...existing]))) {
    files = files.filter((file) => !existing.has(file.name));
  }

  // A long upload counts as one request, so check in now and then to stay signed in.
  const keepSignedIn = setInterval(() => fetch('/api/whoami').catch(() => {}), 5 * 60 * 1000);
  for (const file of files) {
    try {
      await uploadFile(file, dir, existing.has(file.name));
    } catch (e) {
      // already toasted
    }
  }
  clearInterval(keepSignedIn);
  if (files.length) loadDir(currentPath);
}

document.getElementById('fileInput').addEventListener('change', (e) => {
  if (e.target.files.length) handleFiles(e.target.files);
  e.target.value = '';
});

// ---------- Drag and drop ----------
const dropzone = document.getElementById('dropzone');
const dragOverlay = document.getElementById('dragOverlay');
let dragCounter = 0;

['dragenter', 'dragover'].forEach((evt) => {
  window.addEventListener(evt, (e) => {
    e.preventDefault();
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
      // dragover fires continuously, so only dragenter may be counted —
      // otherwise the overlay never goes away when a drag is cancelled.
      if (evt === 'dragenter') dragCounter++;
      dragOverlay.classList.add('active');
    }
  });
});

['dragleave', 'drop'].forEach((evt) => {
  window.addEventListener(evt, (e) => {
    e.preventDefault();
    if (evt === 'dragleave') {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) dragOverlay.classList.remove('active');
    }
  });
});

window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragCounter = 0;
  dragOverlay.classList.remove('active');
  const dialogOpen = document.getElementById('confirmOverlay').style.display !== 'none';
  if (!dialogOpen && e.dataTransfer && e.dataTransfer.files.length) {
    if (onlyMainFolder()) {
      toast(`Open "${currentItems[0].name}" first, then drop your files there.`);
      return;
    }
    handleFiles(e.dataTransfer.files);
  }
});

// ---------- Init ----------
checkAuth().then(() => loadDir('/'));
