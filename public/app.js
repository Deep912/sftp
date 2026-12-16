let currentPath = '/';
let currentItems = [];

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
function confirmDialog(title, body) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('confirmOverlay');
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmBody').textContent = body;
    overlay.style.display = 'flex';

    const cleanup = (result) => {
      overlay.style.display = 'none';
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      resolve(result);
    };
    const okBtn = document.getElementById('confirmOk');
    const cancelBtn = document.getElementById('confirmCancel');
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
  });
}

// ---------- Icons ----------
const folderIcon = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
const fileIcon = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M14 2v6h6" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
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
  document.getElementById('whoami').textContent = data.username;
  document.getElementById('userAvatar').textContent = data.username.charAt(0).toUpperCase();
}

document.getElementById('logoutBtn').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  window.location.href = '/login.html';
});

// ---------- Breadcrumb ----------
function renderBreadcrumb(p) {
  const parts = p.split('/').filter(Boolean);
  const crumb = document.getElementById('breadcrumb');
  crumb.innerHTML = '';

  const rootBtn = document.createElement('button');
  rootBtn.className = 'crumb';
  rootBtn.textContent = 'Home';
  rootBtn.addEventListener('click', () => loadDir('/'));
  crumb.appendChild(rootBtn);

  let acc = '';
  for (const part of parts) {
    acc += '/' + part;
    const sep = document.createElement('span');
    sep.className = 'crumb-sep';
    sep.textContent = '/';
    crumb.appendChild(sep);

    const btn = document.createElement('button');
    btn.className = 'crumb';
    btn.textContent = part;
    const target = acc;
    btn.addEventListener('click', () => loadDir(target));
    crumb.appendChild(btn);
  }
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

function renderSortHeaders() {
  document.querySelectorAll('.file-table th[data-sort]').forEach((th) => {
    const active = th.dataset.sort === sortState.key;
    th.setAttribute('aria-sort', !active ? 'none' : sortState.dir === 'asc' ? 'ascending' : 'descending');
  });
}

document.querySelectorAll('.file-table th[data-sort]').forEach((th) => {
  th.querySelector('button').addEventListener('click', () => {
    const key = th.dataset.sort;
    if (sortState.key === key) {
      sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
    } else {
      // Names read best A–Z; dates and sizes are most useful newest/largest first.
      sortState = { key, dir: key === 'name' ? 'asc' : 'desc' };
    }
    renderList();
  });
});

// ---------- Folder summary ----------
function renderSummary() {
  const files = currentItems.filter((i) => i.type === 'file');
  const folders = currentItems.length - files.length;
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
  const table = document.querySelector('.file-table');
  loading.style.display = 'flex';
  table.style.opacity = '0.4';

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
    currentPath = data.path;
    renderBreadcrumb(currentPath);
    currentItems = data.items;
    renderList();
  } catch (err) {
    toast('Could not reach the server.', 'error');
  } finally {
    loading.style.display = 'none';
    table.style.opacity = '1';
  }
}

function renderList() {
  const items = sortItems(currentItems);
  renderSortHeaders();
  renderSummary();

  const tbody = document.getElementById('fileList');
  tbody.innerHTML = '';
  document.getElementById('emptyState').style.display = items.length ? 'none' : 'flex';

  for (const item of items) {
    const tr = document.createElement('tr');
    const fullPath = (currentPath === '/' ? '' : currentPath) + '/' + item.name;

    const nameTd = document.createElement('td');
    nameTd.className = 'name-cell';
    if (item.type === 'dir') {
      const a = document.createElement('a');
      a.href = '#';
      a.className = 'name-link';
      a.innerHTML = `${folderIcon}<span>${escapeHtml(item.name)}</span>`;
      a.addEventListener('click', (e) => { e.preventDefault(); loadDir(fullPath); });
      nameTd.appendChild(a);
    } else {
      nameTd.innerHTML = `<span class="name-link static">${fileIcon}<span>${escapeHtml(item.name)}</span></span>`;
    }
    nameTd.title = item.name;
    tr.appendChild(nameTd);

    const sizeTd = document.createElement('td');
    sizeTd.className = 'muted-cell';
    sizeTd.textContent = item.type === 'file' ? fmtSize(item.size) : '—';
    tr.appendChild(sizeTd);

    const dateTd = document.createElement('td');
    dateTd.className = 'muted-cell';
    if (item.modifyTime) {
      dateTd.textContent = fmtDay(item.modifyTime);
      const time = document.createElement('span');
      time.className = 'date-time'; // hidden on small screens
      time.textContent = ' · ' + fmtTime(item.modifyTime);
      dateTd.appendChild(time);
      dateTd.title = new Date(item.modifyTime).toLocaleString();
    }
    tr.appendChild(dateTd);

    const actionsTd = document.createElement('td');
    actionsTd.className = 'col-actions';
    if (item.type === 'file') {
      const dl = document.createElement('a');
      dl.href = '/api/download?path=' + encodeURIComponent(fullPath);
      dl.className = 'icon-btn';
      dl.title = 'Download';
      dl.innerHTML = downloadIcon;
      actionsTd.appendChild(dl);
    }
    const del = document.createElement('button');
    del.className = 'icon-btn danger';
    del.title = 'Delete';
    del.innerHTML = deleteIcon;
    del.addEventListener('click', async () => {
      const ok = await confirmDialog('Delete this item?', `"${item.name}" will be permanently deleted.`);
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
    });
    actionsTd.appendChild(del);
    tr.appendChild(actionsTd);

    tbody.appendChild(tr);
  }
}

// ---------- Upload (shared by button + drag-drop), with progress ----------
function uploadFile(file) {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('path', currentPath);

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

async function handleFiles(fileList) {
  const files = Array.from(fileList);
  for (const file of files) {
    try {
      await uploadFile(file);
    } catch (e) {
      // already toasted
    }
  }
  loadDir(currentPath);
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
  if (e.dataTransfer && e.dataTransfer.files.length) {
    handleFiles(e.dataTransfer.files);
  }
});

// ---------- Init ----------
checkAuth().then(() => loadDir('/'));
