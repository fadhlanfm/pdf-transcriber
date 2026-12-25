// Maktabah — Frontend Application

const state = {
  settings: null,
  books: [],
  selectedFile: null,
  currentBook: null,
  statuses: [],
  currentPage: 1,
  readMode: 'single', // 'single' | 'batch' | 'section'
  showPreview: false,
  showSidebar: false,
  sidebarTab: 'toc', // 'toc' | 'pages'
  showWorkersPanel: true,
  showActivityLogs: false,
  activityLogs: [],
  toc: { source: 'none', pageOffset: 0, items: [] },
  currentSectionId: null,
  currentSectionText: '',
  expandedBabIds: new Set(),
  selectedTocIds: new Set(),
  tocSearch: '',
  tocDraft: [],
  fontSize: Number(localStorage.getItem('maktabah_font_size')) || 24,
  theme: localStorage.getItem('maktabah_theme') || 'sepia',
  eventSource: null,
  activeJobInfo: null,
  copyBuffer: '',
  currentPageData: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('toastContainer').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => el.remove(), 220);
  }, 3000);
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('maktabah_theme', theme);
  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeValue === theme);
  });
}

function applyFontSize(size) {
  const clamped = Math.max(16, Math.min(42, size));
  state.fontSize = clamped;
  document.documentElement.style.setProperty('--reader-font-size', `${clamped}px`);
  $('fontSizeLabel').textContent = clamped;
  localStorage.setItem('maktabah_font_size', String(clamped));
}

function openModal(id) {
  $(id).classList.remove('hidden');
}

function closeModal(id) {
  $(id).classList.add('hidden');
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: options.body && !(options.body instanceof FormData)
      ? { 'Content-Type': 'application/json', ...(options.headers || {}) }
      : options.headers,
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function engineLabel(engine) {
  if (engine === 'gemini') return 'Gemini Vision';
  if (engine === 'openai') return 'OpenAI Vision';
  if (engine === 'tesseract') return 'Tesseract Offline';
  return engine || '-';
}

// --- Settings ---
async function loadSettings() {
  state.settings = await apiJson('/api/settings');
  $('engineSelect').value = state.settings.defaultEngine || 'gemini';
  updateEngineWarning();
}

function updateEngineWarning() {
  const engine = $('engineSelect').value;
  const warn = $('engineWarning');
  if (!state.settings) return;
  if (engine === 'gemini' && !state.settings.gemini.hasApiKey) {
    warn.textContent = '⚠ API Key Gemini belum diatur. Klik Pengaturan untuk mengisinya atau pilih Tesseract Offline.';
    warn.classList.remove('hidden');
  } else if (engine === 'openai' && !state.settings.openai.hasApiKey) {
    warn.textContent = '⚠ API Key OpenAI belum diatur. Klik Pengaturan untuk mengisinya atau pilih Tesseract Offline.';
    warn.classList.remove('hidden');
  } else {
    warn.classList.add('hidden');
  }
}

function populateSettingsModal() {
  const s = state.settings;
  if (!s) return;
  $('setDefaultEngine').value = s.defaultEngine;
  $('setGeminiKey').value = '';
  $('setGeminiKey').placeholder = s.gemini.hasApiKey
    ? `Tersimpan: ${s.gemini.apiKeyMasked} (kosongkan jika tidak diubah)`
    : 'AIza...';
  $('geminiKeyStatus').textContent = s.gemini.hasApiKey ? '• Tersimpan' : '• Belum diisi';
  $('setGeminiModel').value = s.gemini.model;
  $('setGeminiBaseUrl').value = s.gemini.baseUrl;

  $('setOpenaiKey').value = '';
  $('setOpenaiKey').placeholder = s.openai.hasApiKey
    ? `Tersimpan: ${s.openai.apiKeyMasked} (kosongkan jika tidak diubah)`
    : 'sk-...';
  $('openaiKeyStatus').textContent = s.openai.hasApiKey ? '• Tersimpan' : '• Belum diisi';
  $('setOpenaiModel').value = s.openai.model;
  $('setOpenaiBaseUrl').value = s.openai.baseUrl;

  $('setTessLang').value = s.tesseract.lang || 'ara';
  $('setPrompt').value = s.prompt || s.defaultPrompt || '';
}

async function saveSettingsFromModal() {
  const payload = {
    defaultEngine: $('setDefaultEngine').value,
    gemini: {
      apiKey: $('setGeminiKey').value.trim() ? $('setGeminiKey').value.trim() : '__UNCHANGED__',
      model: $('setGeminiModel').value.trim(),
      baseUrl: $('setGeminiBaseUrl').value.trim(),
    },
    openai: {
      apiKey: $('setOpenaiKey').value.trim() ? $('setOpenaiKey').value.trim() : '__UNCHANGED__',
      model: $('setOpenaiModel').value.trim(),
      baseUrl: $('setOpenaiBaseUrl').value.trim(),
    },
    tesseract: {
      lang: $('setTessLang').value.trim() || 'ara',
    },
    prompt: $('setPrompt').value,
  };
  state.settings = await apiJson('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  updateEngineWarning();
  closeModal('settingsModal');
  toast('Pengaturan berhasil disimpan', 'success');
}

// --- Library ---
async function loadBooks() {
  const data = await apiJson('/api/books');
  state.books = data.books || [];
  renderBooks();
}

function renderBooks() {
  const grid = $('booksGrid');
  const empty = $('emptyLibrary');
  $('libraryCount').textContent = `${state.books.length} buku`;

  if (state.books.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  grid.innerHTML = state.books
    .map((b) => {
      const done = b.stats?.completed || 0;
      const total = b.totalPages || 1;
      const pct = Math.round((done / total) * 100);
      const statusText = b.running
        ? 'Sedang berjalan...'
        : done === total
        ? 'Selesai'
        : b.stats?.failed > 0
        ? `${b.stats.failed} gagal`
        : done > 0
        ? 'Dijeda / Sebagian'
        : 'Belum dimulai';

      return `
        <div class="book-card" data-book-id="${escapeHtml(b.id)}">
          <div class="book-card-title">${escapeHtml(b.title)}</div>
          <div class="book-card-meta">
            <span>${total} hal</span>
            <span>•</span>
            <span>${escapeHtml(engineLabel(b.options?.engine))}</span>
            <span>•</span>
            <span>${escapeHtml(statusText)}</span>
          </div>
          <div class="progress-bar-wrap">
            <div class="progress-bar-fill" style="width:${pct}%"></div>
          </div>
          <div class="muted-sm">${done} / ${total} halaman selesai (${pct}%)</div>
          <div class="book-card-actions">
            <button class="btn btn-primary btn-sm" data-action="open" data-id="${escapeHtml(b.id)}">Buka Buku</button>
            <button class="btn btn-ghost btn-sm" data-action="delete" data-id="${escapeHtml(b.id)}">Hapus</button>
          </div>
        </div>
      `;
    })
    .join('');

  grid.querySelectorAll('button[data-action="open"]').forEach((btn) => {
    btn.addEventListener('click', () => openBook(btn.dataset.id));
  });
  grid.querySelectorAll('button[data-action="delete"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const book = state.books.find((x) => x.id === id);
      if (!confirm(`Hapus buku "${book?.title || id}" beserta seluruh hasil transkripsinya?`)) return;
      await apiJson(`/api/books/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('Buku dihapus', 'info');
      loadBooks();
    });
  });
}

function setSelectedFile(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
    toast('Harap pilih file berformat PDF.', 'error');
    return;
  }
  state.selectedFile = file;
  const mb = (file.size / (1024 * 1024)).toFixed(1);
  $('dropzoneLabel').textContent = `Dipilih: ${file.name}`;
  $('dropzoneSub').textContent = `Ukuran file: ${mb} MB — siap diunggah`;
  if (!$('bookTitleInput').value.trim()) {
    $('bookTitleInput').value = file.name.replace(/\.pdf$/i, '');
  }
  $('btnUploadOnly').disabled = false;
  $('btnUploadAndStart').disabled = false;
}

async function uploadSelectedPdf(autoStart) {
  if (!state.selectedFile) return;

  const btnStart = $('btnUploadAndStart');
  const btnOnly = $('btnUploadOnly');
  btnStart.disabled = true;
  btnOnly.disabled = true;
  const prevText = autoStart ? btnStart.textContent : btnOnly.textContent;
  if (autoStart) btnStart.textContent = 'Mengunggah & Memulai...';
  else btnOnly.textContent = 'Mengunggah...';

  try {
    const fd = new FormData();
    fd.append('pdf', state.selectedFile);
    fd.append('title', $('bookTitleInput').value.trim());
    fd.append('engine', $('engineSelect').value);
    const workerCount = $('workerCountSelect').value || '0';
    fd.append('workerCount', workerCount);
    fd.append('batchSize', '10');
    fd.append('concurrency', workerCount);
    fd.append('renderScale', $('renderScaleSelect').value || '2.0');
    fd.append('startPage', $('startPageInput').value || '1');
    if ($('endPageInput').value) fd.append('endPage', $('endPageInput').value);
    fd.append('keepHarakat', $('keepHarakatInput').checked ? 'true' : 'false');
    fd.append('autoStart', autoStart ? 'true' : 'false');

    const res = await apiJson('/api/books', { method: 'POST', body: fd });
    if (res.startError) {
      toast(`Buku tersimpan, tetapi gagal mulai otomatis: ${res.startError}`, 'error');
    } else if (autoStart) {
      toast('Buku diunggah! Proses batch paralel dimulai.', 'success');
    } else {
      toast('Buku berhasil disimpan.', 'success');
    }

    // Reset upload form
    state.selectedFile = null;
    $('pdfFileInput').value = '';
    $('dropzoneLabel').textContent = 'Tarik & lepas file PDF bahasa Arab di sini, atau klik untuk memilih';
    $('dropzoneSub').textContent = 'Mendukung PDF ratusan halaman (maks. 500 MB)';
    $('bookTitleInput').value = '';
    $('endPageInput').value = '';

    await openBook(res.book.id);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btnStart.textContent = autoStart ? prevText : 'Upload & Mulai Transkripsi';
    btnOnly.textContent = !autoStart ? prevText : 'Simpan Tanpa Mulai';
    btnStart.disabled = !state.selectedFile;
    btnOnly.disabled = !state.selectedFile;
  }
}

// --- Reader View ---
function showLibraryView() {
  disconnectSse();
  state.currentBook = null;
  $('readerView').classList.add('hidden');
  $('libraryView').classList.remove('hidden');
  $('btnBackLibrary').classList.add('hidden');
  $('headerBookInfo').classList.add('hidden');
  loadBooks();
}

async function openBook(bookId, pageNum = 1) {
  try {
    const data = await apiJson(`/api/books/${encodeURIComponent(bookId)}`);
    state.currentBook = data.book;
    state.statuses = data.statuses || [];
    state.activeJobInfo = data.book.activeJob || null;
    state.currentPage = Math.max(1, Math.min(data.book.totalPages, pageNum));

    $('libraryView').classList.add('hidden');
    $('readerView').classList.remove('hidden');
    $('btnBackLibrary').classList.remove('hidden');
    $('headerBookInfo').classList.remove('hidden');
    $('headerBookTitle').textContent = data.book.title;
    $('totalPagesLabel').textContent = `/ ${data.book.totalPages}`;
    $('jumpPageInput').max = data.book.totalPages;
    const isTxtBook = data.book.sourceType === 'txt';
    $('btnTogglePreview')?.classList.toggle('hidden', isTxtBook);
    if (isTxtBook && state.showPreview) {
      state.showPreview = false;
      $('pdfPreviewPane')?.classList.add('hidden');
      $('btnTogglePreview')?.classList.remove('active');
    }

    updateProgressUI();
    renderSidebarBatches();
    await Promise.all([loadReaderContent(), loadToc(true)]);
    connectSse(bookId);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function disconnectSse() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

function connectSse(bookId) {
  disconnectSse();
  const es = new EventSource(`/api/books/${encodeURIComponent(bookId)}/events`);
  state.eventSource = es;

  es.addEventListener('connected', (e) => {
    const d = JSON.parse(e.data);
    if (!state.currentBook) return;
    state.currentBook.running = d.running;
    state.currentBook.stats = d.stats;
    state.activeJobInfo = d.activeJob;
    updateProgressUI();
  });

  es.addEventListener('job_started', (e) => {
    const d = JSON.parse(e.data);
    if (!state.currentBook) return;
    state.currentBook.running = true;
    state.activeJobInfo = d;
    updateProgressUI();
  });

  es.addEventListener('workers_update', (e) => {
    const d = JSON.parse(e.data);
    state.activeJobInfo = { ...(state.activeJobInfo || {}), ...d };
    renderWorkersPanel();
  });

  es.addEventListener('activity_log', (e) => {
    const entry = JSON.parse(e.data);
    appendActivityLog(entry);
  });

  es.addEventListener('page_started', (e) => {
    const d = JSON.parse(e.data);
    updateLocalPageStatus(d.page, { status: 'processing', error: null });
    renderSidebarBatches();
    if (isPageVisibleInReader(d.page)) {
      loadReaderContent();
    }
  });

  es.addEventListener('page_done', (e) => {
    const d = JSON.parse(e.data);
    if (state.currentBook && d.stats) state.currentBook.stats = d.stats;
    updateLocalPageStatus(d.page, { status: 'done', charCount: d.charCount, engine: d.engine, error: null });
    updateProgressUI();
    renderSidebarBatches();
    if (isPageVisibleInReader(d.page)) {
      loadReaderContent();
    }
  });

  es.addEventListener('page_error', (e) => {
    const d = JSON.parse(e.data);
    if (state.currentBook && d.stats) state.currentBook.stats = d.stats;
    updateLocalPageStatus(d.page, { status: 'error', error: d.error });
    updateProgressUI();
    renderSidebarBatches();
    if (isPageVisibleInReader(d.page)) {
      loadReaderContent();
    }
  });

  es.addEventListener('job_paused', (e) => {
    const d = JSON.parse(e.data);
    if (state.currentBook) {
      state.currentBook.running = false;
      if (d.stats) state.currentBook.stats = d.stats;
    }
    state.activeJobInfo = null;
    updateProgressUI();
    toast('Transkripsi dijeda. Anda dapat melanjutkan kapan saja.', 'info');
  });

  es.addEventListener('job_completed', (e) => {
    const d = JSON.parse(e.data);
    if (state.currentBook) {
      state.currentBook.running = false;
      if (d.stats) state.currentBook.stats = d.stats;
    }
    state.activeJobInfo = null;
    updateProgressUI();
    toast('Batch transkripsi selesai!', 'success');
  });
}

function updateLocalPageStatus(pageNum, patch) {
  const idx = state.statuses.findIndex((s) => s.page === pageNum);
  if (idx >= 0) {
    state.statuses[idx] = { ...state.statuses[idx], ...patch };
  }
}

function getCurrentBatchRange() {
  const batchSize = state.currentBook?.options?.batchSize || 10;
  const total = state.currentBook?.totalPages || 1;
  const start = Math.floor((state.currentPage - 1) / batchSize) * batchSize + 1;
  const end = Math.min(total, start + batchSize - 1);
  return { start, end, batchSize };
}

function isPageVisibleInReader(pageNum) {
  if (state.readMode === 'single') return pageNum === state.currentPage;
  if (state.readMode === 'section') {
    const item = getCurrentSectionItem();
    return item ? pageNum >= item.startPage && pageNum <= item.endPage : false;
  }
  const { start, end } = getCurrentBatchRange();
  return pageNum >= start && pageNum <= end;
}

// --- Table of Contents (Bab & Sub Bab) ---
function tocSourceLabel(source) {
  if (source === 'fihris') return 'Dari halaman Fihris';
  if (source === 'headings') return 'Dari pemindaian judul';
  if (source === 'pdf_outline') return 'Dari bookmark PDF';
  if (source === 'manual') return 'Disusun manual';
  return 'Belum terdeteksi';
}

function getCurrentSectionItem() {
  if (!state.currentSectionId || !state.toc?.items) return null;
  return state.toc.items.find((x) => x.id === state.currentSectionId) || null;
}

function setReadMode(mode) {
  state.readMode = mode;
  $('modeSingleBtn').classList.toggle('active', mode === 'single');
  $('modeSectionBtn').classList.toggle('active', mode === 'section');

  if (mode === 'section') {
    if (!getCurrentSectionItem() && state.toc?.items?.length > 0) {
      const match =
        state.toc.items.find(
          (x) => x.level === 2 && state.currentPage >= x.startPage && state.currentPage <= x.endPage
        ) ||
        state.toc.items.find(
          (x) => x.level === 1 && state.currentPage >= x.startPage && state.currentPage <= x.endPage
        ) ||
        state.toc.items[0];
      state.currentSectionId = match.id;
    }
    if (state.toc?.items?.length === 0) {
      toast('Belum ada daftar isi. Klik "Deteksi" di panel Daftar Isi.', 'info');
      state.showSidebar = true;
      $('pagesSidebar').classList.remove('hidden');
      switchSidebarTab('toc');
    }
  } else {
    $('sectionActionBar').classList.add('hidden');
  }

  renderTocSidebar();
  loadReaderContent();
}

function switchSidebarTab(tab) {
  state.sidebarTab = tab;
  $('tabTocBtn').classList.toggle('active', tab === 'toc');
  $('tabPagesBtn').classList.toggle('active', tab === 'pages');
  $('tocPanel').classList.toggle('hidden', tab !== 'toc');
  $('pagesPanel').classList.toggle('hidden', tab !== 'pages');
}

async function loadToc(autoDetect = false) {
  if (!state.currentBook) return;
  try {
    const res = await apiJson(
      `/api/books/${encodeURIComponent(state.currentBook.id)}/toc${autoDetect ? '?auto=1' : ''}`
    );
    state.toc = res.toc || { source: 'none', pageOffset: 0, items: [] };
    if (state.expandedBabIds.size === 0 && state.toc.items?.length) {
      state.toc.items
        .filter((x) => x.level === 1)
        .slice(0, 2)
        .forEach((b) => state.expandedBabIds.add(b.id));
    }
    renderTocSidebar();
  } catch (err) {
    $('tocSourceInfo').textContent = `Gagal memuat daftar isi: ${err.message}`;
  }
}

async function detectToc(mode = 'auto') {
  if (!state.currentBook) return;
  const btn = $('btnDetectToc');
  btn.disabled = true;
  btn.textContent = '...';
  try {
    const res = await apiJson(
      `/api/books/${encodeURIComponent(state.currentBook.id)}/toc/detect`,
      { method: 'POST', body: JSON.stringify({ mode }) }
    );
    state.toc = res.toc || { source: 'none', pageOffset: 0, items: [] };
    state.expandedBabIds.clear();
    state.toc.items
      .filter((x) => x.level === 1)
      .slice(0, 2)
      .forEach((b) => state.expandedBabIds.add(b.id));
    renderTocSidebar();
    const babCount = state.toc.items.filter((x) => x.level === 1).length;
    const subCount = state.toc.items.filter((x) => x.level === 2).length;
    if (state.toc.items.length > 0) {
      toast(`Terdeteksi ${babCount} bab & ${subCount} sub bab (${tocSourceLabel(state.toc.source)}).`, 'success');
    } else {
      toast('Tidak ada bab/sub bab yang terdeteksi otomatis. Coba mode lain atau klik Edit.', 'info');
    }
    if (state.readMode === 'section') {
      loadReaderContent();
    }
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Deteksi';
  }
}

function renderTocSidebar() {
  const list = $('sidebarTocList');
  const info = $('tocSourceInfo');
  const items = state.toc?.items || [];

  const babCount = items.filter((x) => x.level === 1).length;
  const subCount = items.filter((x) => x.level === 2).length;
  if (items.length === 0) {
    info.textContent = 'Belum ada daftar isi. Klik "Deteksi" atau "Edit".';
    list.innerHTML = `<div class="toc-empty">Belum ada bab atau sub bab terdeteksi.<br>Pastikan halaman sudah ditranskrip lalu klik <strong>Deteksi</strong>.</div>`;
    return;
  }

  info.textContent = `${babCount} bab • ${subCount} sub bab • ${tocSourceLabel(state.toc.source)}`;

  const q = (state.tocSearch || '').trim().toLowerCase();
  const groups = [];
  let currentGroup = null;
  for (const item of items) {
    if (item.level === 1 || !currentGroup) {
      currentGroup = { bab: item.level === 1 ? item : null, subs: item.level === 1 ? [] : [item] };
      groups.push(currentGroup);
    } else {
      currentGroup.subs.push(item);
    }
  }

  let html = '';
  for (const g of groups) {
    const bab = g.bab;
    const babMatches = bab ? !q || bab.title.toLowerCase().includes(q) : false;
    const matchingSubs = q ? g.subs.filter((s) => s.title.toLowerCase().includes(q)) : g.subs;

    if (q && !babMatches && matchingSubs.length === 0) continue;

    if (bab) {
      const hasSubs = g.subs.length > 0;
      const isExpanded = Boolean(q) || state.expandedBabIds.has(bab.id);
      const isActive = state.readMode === 'section' && state.currentSectionId === bab.id;
      const rangeText = bab.startPage === bab.endPage ? `h.${bab.startPage}` : `h.${bab.startPage}–${bab.endPage}`;

      html += `<div class="toc-group">
        <div class="toc-item toc-bab ${isActive ? 'active' : ''}" data-toc-id="${escapeHtml(bab.id)}">
          <div class="toc-item-main">
            <input type="checkbox" class="toc-select-cb" data-toc-select="${escapeHtml(bab.id)}" ${state.selectedTocIds.has(bab.id) ? 'checked' : ''} title="Pilih bab ini" />
            ${
              hasSubs
                ? `<button class="toc-toggle" data-toggle-bab="${escapeHtml(bab.id)}" title="${isExpanded ? 'Tutup' : 'Buka'} sub bab">${isExpanded ? '▾' : '▸'}</button>`
                : `<span class="toc-toggle-spacer"></span>`
            }
            <button class="toc-title-btn" data-open-toc="${escapeHtml(bab.id)}" dir="rtl" lang="ar" title="${escapeHtml(bab.title)}">
              ${escapeHtml(bab.title)}
            </button>
          </div>
          <div class="toc-item-meta">
            <span class="toc-range-badge">${rangeText}</span>
            <div class="toc-mini-actions">
              <button class="toc-mini-btn" data-copy-toc="${escapeHtml(bab.id)}" title="Salin teks bab ini">Salin</button>
              <button class="toc-mini-btn" data-dl-toc="${escapeHtml(bab.id)}" title="Unduh .TXT bab ini">TXT</button>
            </div>
          </div>
        </div>`;

      if (hasSubs && isExpanded) {
        html += `<div class="toc-children">`;
        for (const sub of matchingSubs) {
          const subActive = state.readMode === 'section' && state.currentSectionId === sub.id;
          const subRange = sub.startPage === sub.endPage ? `h.${sub.startPage}` : `h.${sub.startPage}–${sub.endPage}`;
          html += `<div class="toc-item toc-sub ${subActive ? 'active' : ''}" data-toc-id="${escapeHtml(sub.id)}">
            <div class="toc-item-main">
              <input type="checkbox" class="toc-select-cb" data-toc-select="${escapeHtml(sub.id)}" ${state.selectedTocIds.has(sub.id) ? 'checked' : ''} title="Pilih sub bab ini" />
              <button class="toc-title-btn" data-open-toc="${escapeHtml(sub.id)}" dir="rtl" lang="ar" title="${escapeHtml(sub.title)}">
                ${escapeHtml(sub.title)}
              </button>
            </div>
            <div class="toc-item-meta">
              <span class="toc-range-badge">${subRange}</span>
              <div class="toc-mini-actions">
                <button class="toc-mini-btn" data-copy-toc="${escapeHtml(sub.id)}" title="Salin teks sub bab ini">Salin</button>
                <button class="toc-mini-btn" data-dl-toc="${escapeHtml(sub.id)}" title="Unduh .TXT sub bab ini">TXT</button>
              </div>
            </div>
          </div>`;
        }
        html += `</div>`;
      }
      html += `</div>`;
    } else {
      for (const sub of matchingSubs) {
        const subActive = state.readMode === 'section' && state.currentSectionId === sub.id;
        const subRange = sub.startPage === sub.endPage ? `h.${sub.startPage}` : `h.${sub.startPage}–${sub.endPage}`;
        html += `<div class="toc-item toc-sub ${subActive ? 'active' : ''}" data-toc-id="${escapeHtml(sub.id)}">
          <div class="toc-item-main">
            <input type="checkbox" class="toc-select-cb" data-toc-select="${escapeHtml(sub.id)}" ${state.selectedTocIds.has(sub.id) ? 'checked' : ''} title="Pilih sub bab ini" />
            <button class="toc-title-btn" data-open-toc="${escapeHtml(sub.id)}" dir="rtl" lang="ar" title="${escapeHtml(sub.title)}">
              ${escapeHtml(sub.title)}
            </button>
          </div>
          <div class="toc-item-meta">
            <span class="toc-range-badge">${subRange}</span>
            <div class="toc-mini-actions">
              <button class="toc-mini-btn" data-copy-toc="${escapeHtml(sub.id)}" title="Salin teks sub bab ini">Salin</button>
              <button class="toc-mini-btn" data-dl-toc="${escapeHtml(sub.id)}" title="Unduh .TXT sub bab ini">TXT</button>
            </div>
          </div>
        </div>`;
      }
    }
  }

  list.innerHTML = html || `<div class="toc-empty">Tidak ada bab yang cocok dengan pencarian.</div>`;

  list.querySelectorAll('[data-toggle-bab]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.toggleBab;
      if (state.expandedBabIds.has(id)) state.expandedBabIds.delete(id);
      else state.expandedBabIds.add(id);
      renderTocSidebar();
    });
  });
  list.querySelectorAll('[data-open-toc]').forEach((btn) => {
    btn.addEventListener('click', () => openSection(btn.dataset.openToc));
  });
  list.querySelectorAll('[data-copy-toc]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      copySectionById(btn.dataset.copyToc);
    });
  });
  list.querySelectorAll('[data-dl-toc]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadSectionTxt(btn.dataset.dlToc);
    });
  });
  list.querySelectorAll('[data-toc-select]').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      e.stopPropagation();
      const id = cb.dataset.tocSelect;
      applyClientTocSelection(id, cb.checked);
    });
  });
  updateTocMultiBar();
}

function applyClientTocSelection(targetId, checked) {
  const items = state.toc?.items || [];
  const target = items.find((x) => x.id === targetId);
  if (!target) return;

  if (target.level === 1) {
    if (checked) state.selectedTocIds.add(target.id);
    else state.selectedTocIds.delete(target.id);
    for (const item of items) {
      if (item.parentId === target.id) {
        if (checked) state.selectedTocIds.add(item.id);
        else state.selectedTocIds.delete(item.id);
      }
    }
  } else {
    if (checked) state.selectedTocIds.add(target.id);
    else state.selectedTocIds.delete(target.id);

    if (target.parentId) {
      if (!checked) {
        state.selectedTocIds.delete(target.parentId);
      } else {
        const siblings = items.filter((x) => x.parentId === target.parentId);
        if (siblings.length > 0 && siblings.every((s) => state.selectedTocIds.has(s.id))) {
          state.selectedTocIds.add(target.parentId);
        }
      }
    }
  }

  // Sync visible checkboxes in place without resetting sidebar scroll position
  const list = $('sidebarTocList');
  if (list) {
    list.querySelectorAll('[data-toc-select]').forEach((el) => {
      el.checked = state.selectedTocIds.has(el.dataset.tocSelect);
    });
  }
  updateTocMultiBar();
}

function updateTocMultiBar() {
  const bar = $('tocMultiBar');
  if (!bar) return;
  const count = state.selectedTocIds.size;
  bar.classList.toggle('hidden', count === 0);
  $('tocMultiCount').textContent = `${count} dipilih`;
}

async function copySelectedSections() {
  if (!state.currentBook || state.selectedTocIds.size === 0) return;
  try {
    const res = await fetch(`/api/books/${state.currentBook.id}/toc/multi-content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemIds: [...state.selectedTocIds],
        format: 'txt',
        headers: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menyalin pilihan');
    await navigator.clipboard.writeText(data.text);
    toast(`${data.stats.selectedCount} bagian (${data.stats.words} kata) disalin!`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function downloadSelectedSectionsTxt() {
  if (!state.currentBook || state.selectedTocIds.size === 0) return;
  try {
    const res = await fetch(`/api/books/${state.currentBook.id}/toc/multi-export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemIds: [...state.selectedTocIds],
        format: 'txt',
        headers: true,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Gagal mengunduh TXT');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${state.currentBook.title || 'kitab'}_${state.selectedTocIds.size}_bagian.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function clearSelectedSections() {
  state.selectedTocIds.clear();
  renderTocSidebar();
}

function openSection(itemId) {
  const item = state.toc?.items?.find((x) => x.id === itemId);
  if (!item) return;
  state.currentSectionId = itemId;
  state.currentPage = item.startPage;
  if (item.parentId) state.expandedBabIds.add(item.parentId);
  state.readMode = 'section';
  $('modeSingleBtn').classList.remove('active');
  $('modeSectionBtn').classList.add('active');
  renderSidebarBatches();
  renderTocSidebar();
  loadReaderContent();
  $('readingPane').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function navigateSection(delta) {
  const items = state.toc?.items || [];
  if (items.length === 0) return;
  const idx = items.findIndex((x) => x.id === state.currentSectionId);
  const nextIdx = idx === -1 ? 0 : Math.max(0, Math.min(items.length - 1, idx + delta));
  if (nextIdx === idx && idx !== -1) return;
  openSection(items[nextIdx].id);
}

async function copySectionById(itemId) {
  if (!state.currentBook) return;
  try {
    const res = await apiJson(
      `/api/books/${encodeURIComponent(state.currentBook.id)}/toc/${encodeURIComponent(itemId)}/content?format=txt&headers=1`
    );
    if (!res.text || res.stats?.completedPages === 0) {
      toast('Bab / sub bab ini belum memiliki teks hasil transkripsi.', 'error');
      return;
    }
    const label = res.item.level === 1 ? 'Bab' : 'Sub bab';
    await copyToClipboard(res.text, `${label} "${res.item.title}" disalin!`);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function downloadSectionTxt(itemId) {
  if (!state.currentBook) return;
  window.location.href = `/api/books/${encodeURIComponent(state.currentBook.id)}/toc/${encodeURIComponent(itemId)}/export?format=txt&headers=1`;
}

// --- Manual TOC Editor ---
function openTocEditor() {
  if (!state.currentBook) return;
  state.tocDraft = (state.toc?.items || []).map((x) => ({
    id: x.id,
    title: x.title,
    level: x.level,
    startPage: x.startPage,
  }));
  if (state.tocDraft.length === 0) {
    state.tocDraft.push({ id: '', title: '', level: 1, startPage: 1 });
  }
  renderTocEditorRows();
  openModal('tocEditorModal');
}

function renderTocEditorRows() {
  const wrap = $('tocEditorRows');
  const maxPage = state.currentBook?.totalPages || 9999;
  wrap.innerHTML = state.tocDraft
    .map(
      (row, idx) => `
      <div class="toc-edit-row" data-row-idx="${idx}">
        <select class="toc-edit-level" data-idx="${idx}">
          <option value="1" ${row.level === 1 ? 'selected' : ''}>Bab</option>
          <option value="2" ${row.level === 2 ? 'selected' : ''}>Sub Bab</option>
        </select>
        <input type="text" class="toc-edit-title" data-idx="${idx}" dir="rtl" lang="ar" value="${escapeHtml(row.title)}" placeholder="Judul bab / sub bab..." />
        <input type="number" class="toc-edit-page" data-idx="${idx}" min="1" max="${maxPage}" value="${row.startPage}" title="Halaman mulai" />
        <button class="icon-btn-sm" data-del-row="${idx}" title="Hapus">✕</button>
      </div>
    `
    )
    .join('');

  wrap.querySelectorAll('.toc-edit-level').forEach((el) => {
    el.addEventListener('change', (e) => {
      state.tocDraft[Number(e.target.dataset.idx)].level = Number(e.target.value);
    });
  });
  wrap.querySelectorAll('.toc-edit-title').forEach((el) => {
    el.addEventListener('input', (e) => {
      state.tocDraft[Number(e.target.dataset.idx)].title = e.target.value;
    });
  });
  wrap.querySelectorAll('.toc-edit-page').forEach((el) => {
    el.addEventListener('change', (e) => {
      state.tocDraft[Number(e.target.dataset.idx)].startPage = Math.max(1, Number(e.target.value) || 1);
    });
  });
  wrap.querySelectorAll('[data-del-row]').forEach((el) => {
    el.addEventListener('click', () => {
      state.tocDraft.splice(Number(el.dataset.delRow), 1);
      renderTocEditorRows();
    });
  });
}

async function saveTocEditor() {
  if (!state.currentBook) return;
  try {
    const clean = state.tocDraft.filter((r) => r.title && r.title.trim());
    const res = await apiJson(`/api/books/${encodeURIComponent(state.currentBook.id)}/toc`, {
      method: 'PUT',
      body: JSON.stringify({ source: 'manual', items: clean }),
    });
    state.toc = res.toc;
    closeModal('tocEditorModal');
    renderTocSidebar();
    toast('Daftar isi berhasil disimpan!', 'success');
    if (state.readMode === 'section') loadReaderContent();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function updateProgressUI() {
  const b = state.currentBook;
  if (!b) return;
  const total = b.totalPages || 1;
  const done = b.stats?.completed || 0;
  const failed = b.stats?.failed || 0;
  const pct = Math.round((done / total) * 100);

  $('headerProgressBadge').textContent = `${done}/${total} hal (${pct}%)`;
  $('jobProgressStrip').classList.remove('hidden');
  $('jobProgressBar').style.width = `${pct}%`;

  if (b.running) {
    const info = state.activeJobInfo;
    const workerCount = info?.workerCount || info?.workers?.length || 0;
    const workerText = workerCount ? ` • ${workerCount} mesin aktif bersamaan` : '';
    $('jobProgressText').textContent = `Memproses ${done}/${total} hal (${pct}%)${workerText}`;
    $('btnToggleWorkers').classList.toggle('hidden', !info?.workers?.length);
    $('btnToggleWorkers').textContent = state.showWorkersPanel ? 'Tutup Mesin' : 'Lihat Mesin';
    $('btnStartResume').classList.add('hidden');
    $('btnRetryFailed').classList.add('hidden');
    $('btnPauseJob').classList.remove('hidden');
    renderWorkersPanel();
  } else {
    let text = `${done} dari ${total} halaman selesai (${pct}%)`;
    if (failed > 0) text += ` • ${failed} gagal`;
    if (done === total && failed === 0) text = `Semua ${total} halaman selesai ditranskrip ✓`;
    $('jobProgressText').textContent = text;
    $('btnToggleWorkers').classList.add('hidden');
    $('workersPanel').classList.add('hidden');
    $('btnPauseJob').classList.add('hidden');
    $('btnStartResume').classList.toggle('hidden', done === total && failed === 0);
    $('btnStartResume').textContent = done > 0 ? 'Lanjutkan' : 'Mulai Transkripsi';
    $('btnRetryFailed').classList.toggle('hidden', failed === 0);
  }
}

function renderWorkersPanel() {
  const panel = $('workersPanel');
  const workers = state.activeJobInfo?.workers || [];
  if (!state.currentBook?.running || !state.showWorkersPanel || workers.length === 0) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  panel.innerHTML = workers
    .map((w) => {
      const processed = w.done + w.failed;
      const pct = w.total > 0 ? Math.round((processed / w.total) * 100) : 0;
      const statusLabel =
        w.status === 'done'
          ? 'Selesai ✓'
          : w.status === 'paused'
          ? 'Dijeda'
          : w.currentPage
          ? `Hal ${w.currentPage}`
          : 'Menyiapkan...';
      return `
        <div class="worker-card status-${w.status}">
          <div class="worker-card-top">
            <span>Mesin ${w.id}</span>
            <span>${w.done}/${w.total}</span>
          </div>
          <div class="worker-bar">
            <div class="worker-bar-fill" style="width:${pct}%"></div>
          </div>
          <div class="worker-card-sub">
            <span>Hal ${w.rangeStart}–${w.rangeEnd}</span>
            <span>${escapeHtml(statusLabel)}${w.failed ? ` (${w.failed} gagal)` : ''}</span>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderSidebarBatches() {
  const b = state.currentBook;
  if (!b) return;
  const batchSize = b.options?.batchSize || 10;
  const total = b.totalPages;
  const list = $('sidebarBatchList');
  let html = '';

  for (let start = 1; start <= total; start += batchSize) {
    const end = Math.min(total, start + batchSize - 1);
    const slice = state.statuses.slice(start - 1, end);
    const doneCount = slice.filter((s) => s.status === 'done').length;

    html += `<div class="batch-group">
      <div class="batch-group-title">
        <span>Hal ${start}–${end}</span>
        <span>${doneCount}/${end - start + 1}</span>
      </div>
      <div class="page-tiles">`;

    for (let p = start; p <= end; p++) {
      const st = state.statuses[p - 1]?.status || 'pending';
      const isCurrent = p === state.currentPage;
      html += `<button class="page-tile status-${st} ${isCurrent ? 'current' : ''}" data-page="${p}" title="Halaman ${p} (${st})">${p}</button>`;
    }

    html += `</div></div>`;
  }

  list.innerHTML = html;
  list.querySelectorAll('.page-tile').forEach((btn) => {
    btn.addEventListener('click', () => goToPage(Number(btn.dataset.page)));
  });
}

function formatArabicHtml(text) {
  if (!text) return '';
  // Split footnotes if marked by a standalone --- line
  const parts = text.split(/\n-{3,}\n/);
  const mainLines = (parts[0] || '').split(/\n{2,}/);
  let html = mainLines
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');

  if (parts.length > 1) {
    const footnoteText = parts.slice(1).join('\n\n').trim();
    if (footnoteText) {
      html += `<hr class="footnote-sep" />`;
      html += footnoteText
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => `<p class="footnote-text">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
        .join('');
    }
  }
  return html;
}

async function loadReaderContent() {
  if (!state.currentBook) return;
  closeInlineEditor();

  $('jumpPageInput').value = state.currentPage;
  $('btnPrevPage').disabled = state.currentPage <= 1;
  $('btnNextPage').disabled = state.currentPage >= state.currentBook.totalPages;

  if (state.showPreview) {
    $('previewPageLabel').textContent = `PDF Asli — Halaman ${state.currentPage}`;
    $('previewImage').src = `/api/books/${encodeURIComponent(state.currentBook.id)}/pages/${state.currentPage}/image`;
  }

  if (state.readMode === 'section') {
    const item = getCurrentSectionItem();
    const container = $('readerContent');
    $('pageMetaBar').classList.add('hidden');

    if (!item) {
      $('sectionActionBar').classList.add('hidden');
      container.innerHTML = `<div class="reader-placeholder">Belum ada bab atau sub bab yang dipilih.<br>Buka <strong>Daftar Isi</strong> di toolbar kiri untuk memilih atau mendeteksi bab.</div>`;
      return;
    }

    const res = await apiJson(
      `/api/books/${encodeURIComponent(state.currentBook.id)}/toc/${encodeURIComponent(item.id)}/content?format=txt&headers=1`
    );
    state.currentSectionText = res.text || '';
    state.currentPage = item.startPage;
    $('jumpPageInput').value = item.startPage;

    const items = state.toc.items || [];
    const idx = items.findIndex((x) => x.id === item.id);
    $('btnPrevPage').disabled = idx <= 0;
    $('btnNextPage').disabled = idx === -1 || idx >= items.length - 1;

    $('sectionActionBar').classList.remove('hidden');
    const parent = item.parentId ? items.find((x) => x.id === item.parentId) : null;
    $('sectionBreadcrumb').textContent = parent ? `${item.level === 1 ? 'BAB' : 'SUB BAB'} • ${parent.title}` : item.level === 1 ? 'BAB / CHAPTER' : 'SUB BAB';
    $('sectionTitleDisplay').textContent = item.title;
    $('sectionRangeMeta').textContent = `Halaman ${item.startPage}–${item.endPage} (${res.stats.completedPages}/${res.stats.totalPages} hal tersedia • ${res.stats.words.toLocaleString('id-ID')} kata)`;
    $('btnCopySection').textContent = item.level === 1 ? 'Salin Bab' : 'Salin Sub Bab';
    $('btnDownloadSectionTxt').textContent = item.level === 1 ? 'Unduh Bab .TXT' : 'Unduh Sub Bab .TXT';

    if (state.showPreview) {
      $('previewPageLabel').textContent = `PDF Asli — Halaman ${item.startPage}`;
      $('previewImage').src = `/api/books/${encodeURIComponent(state.currentBook.id)}/pages/${item.startPage}/image`;
    }

    container.innerHTML =
      `<h2 class="section-content-heading">${escapeHtml(item.title)}</h2>` +
      res.pages
        .map((p) => {
          let body;
          if (p.status === 'error') {
            body = `<div class="reader-error">Gagal: ${escapeHtml(p.error || 'Error')}</div>`;
          } else if (p.status === 'processing') {
            body = `<div class="reader-placeholder">⏳ Sedang diproses...</div>`;
          } else if (!p.text) {
            body = `<div class="reader-placeholder">Belum ditranskrip</div>`;
          } else {
            body = formatArabicHtml(p.text);
          }
          return `
            <div class="batch-page-block" data-page-block="${p.page}">
              <div class="batch-page-marker">
                <span>صفحة ${p.page}</span>
                <button class="btn btn-ghost btn-sm" data-copy-one="${p.page}">Salin Hal ${p.page}</button>
              </div>
              ${body}
            </div>
          `;
        })
        .join('');

    container.querySelectorAll('button[data-copy-one]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pNum = Number(btn.dataset.copyOne);
        const found = res.pages.find((x) => x.page === pNum);
        if (found?.text) {
          copyToClipboard(found.text, `Halaman ${pNum} disalin!`);
        } else {
          toast('Halaman ini belum memiliki teks.', 'error');
        }
      });
    });
    return;
  }

  $('sectionActionBar').classList.add('hidden');
  if (state.readMode === 'single') {
    const data = await apiJson(
      `/api/books/${encodeURIComponent(state.currentBook.id)}/pages/${state.currentPage}`
    );
    state.currentPageData = data;
    $('pageMetaBar').classList.remove('hidden');
    $('currentPageHeading').textContent = `Halaman ${data.page}`;
    const pill = $('currentPageStatusPill');
    pill.className = `mini-pill ${data.status}`;
    pill.textContent =
      data.status === 'done'
        ? data.edited ? 'Selesai (Diedit)' : 'Selesai'
        : data.status === 'processing'
        ? 'Sedang diproses...'
        : data.status === 'error'
        ? 'Gagal'
        : 'Menunggu';

    const infoParts = [];
    if (data.engine) infoParts.push(engineLabel(data.engine));
    if (data.model && data.engine !== 'tesseract') infoParts.push(data.model);
    if (data.durationMs) infoParts.push(`${(data.durationMs / 1000).toFixed(1)} dtk`);
    $('currentPageEngineInfo').textContent = infoParts.join(' • ');

    const container = $('readerContent');
    if (data.status === 'error') {
      container.innerHTML = `<div class="reader-error"><strong>Gagal mentranskrip halaman ${data.page}</strong><br><br>${escapeHtml(data.error || 'Terjadi kesalahan')}</div>`;
    } else if (data.status === 'processing') {
      container.innerHTML = `<div class="reader-placeholder">⏳ Sedang mentranskrip halaman ${data.page}...<br>Halaman akan tampil otomatis setelah selesai.</div>`;
    } else if (!data.text) {
      container.innerHTML = `<div class="reader-placeholder">Halaman ${data.page} belum ditranskrip.<br>Klik <strong>Mulai Transkripsi</strong> di atas atau <strong>Transkrip Ulang</strong> untuk halaman ini.</div>`;
    } else {
      container.innerHTML = formatArabicHtml(data.text);
    }
  } else {
    // Batch continuous reading mode
    const { start, end } = getCurrentBatchRange();
    const res = await apiJson(
      `/api/books/${encodeURIComponent(state.currentBook.id)}/pages?start=${start}&end=${end}`
    );
    $('pageMetaBar').classList.remove('hidden');
    $('currentPageHeading').textContent = `Aliran Batch: Halaman ${start}–${end}`;
    $('currentPageStatusPill').className = 'mini-pill done';
    $('currentPageStatusPill').textContent = `${res.pages.filter((p) => p.status === 'done').length}/${res.pages.length} selesai`;
    $('currentPageEngineInfo').textContent = 'Mode baca berurutan';

    const container = $('readerContent');
    container.innerHTML = res.pages
      .map((p) => {
        let body;
        if (p.status === 'error') {
          body = `<div class="reader-error">Gagal: ${escapeHtml(p.error || 'Error')}</div>`;
        } else if (p.status === 'processing') {
          body = `<div class="reader-placeholder">⏳ Sedang diproses...</div>`;
        } else if (!p.text) {
          body = `<div class="reader-placeholder">Belum ditranskrip</div>`;
        } else {
          body = formatArabicHtml(p.text);
        }
        return `
          <div class="batch-page-block" data-page-block="${p.page}">
            <div class="batch-page-marker">
              <span>صفحة ${p.page}</span>
              <button class="btn btn-ghost btn-sm" data-copy-one="${p.page}">Salin Hal ${p.page}</button>
            </div>
            ${body}
          </div>
        `;
      })
      .join('');

    container.querySelectorAll('button[data-copy-one]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pNum = Number(btn.dataset.copyOne);
        const found = res.pages.find((x) => x.page === pNum);
        if (found?.text) {
          copyToClipboard(found.text, `Halaman ${pNum} disalin!`);
        } else {
          toast('Halaman ini belum memiliki teks.', 'error');
        }
      });
    });
  }
}

function goToPage(pageNum) {
  if (!state.currentBook) return;
  const clamped = Math.max(1, Math.min(state.currentBook.totalPages, pageNum));
  state.currentPage = clamped;
  renderSidebarBatches();
  loadReaderContent();
  $('readingPane').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function openInlineEditor() {
  if (!state.currentBook || state.readMode !== 'single') {
    toast('Edit teks tersedia pada mode Per Halaman.', 'info');
    return;
  }
  $('readerContent').classList.add('hidden');
  $('pageEditorWrap').classList.remove('hidden');
  $('pageEditorTextarea').value = state.currentPageData?.text || '';
  $('pageEditorTextarea').focus();
}

function closeInlineEditor() {
  $('pageEditorWrap').classList.add('hidden');
  $('readerContent').classList.remove('hidden');
}

async function saveInlineEdit() {
  if (!state.currentBook) return;
  const text = $('pageEditorTextarea').value;
  const res = await apiJson(
    `/api/books/${encodeURIComponent(state.currentBook.id)}/pages/${state.currentPage}`,
    { method: 'PUT', body: JSON.stringify({ text }) }
  );
  state.currentPageData = res.page;
  state.currentBook.stats = res.stats;
  updateLocalPageStatus(state.currentPage, { status: 'done', charCount: text.length });
  updateProgressUI();
  renderSidebarBatches();
  closeInlineEditor();
  loadReaderContent();
  toast(`Perubahan halaman ${state.currentPage} disimpan.`, 'success');
}

// --- Copy & Export ---
async function copyToClipboard(text, successMsg = 'Disalin ke clipboard!') {
  try {
    await navigator.clipboard.writeText(text);
    toast(successMsg, 'success');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(successMsg, 'success');
  }
}

async function copyCurrentView() {
  if (!state.currentBook) return;
  if (state.readMode === 'section') {
    const item = getCurrentSectionItem();
    if (!item) return toast('Belum ada bab yang dipilih.', 'error');
    await copySectionById(item.id);
    return;
  }
  if (state.readMode === 'single') {
    const text = state.currentPageData?.text || '';
    if (!text) return toast('Halaman ini belum memiliki teks untuk disalin.', 'error');
    await copyToClipboard(text, `Teks halaman ${state.currentPage} disalin!`);
  } else {
    const { start, end } = getCurrentBatchRange();
    await openCopyRangeModal(start, end);
  }
}

async function openCopyRangeModal(defaultStart, defaultEnd) {
  if (!state.currentBook) return;
  const { start, end } = getCurrentBatchRange();
  $('copyStartInput').max = state.currentBook.totalPages;
  $('copyEndInput').max = state.currentBook.totalPages;
  $('copyStartInput').value = defaultStart ?? start;
  $('copyEndInput').value = defaultEnd ?? end;
  openModal('copyRangeModal');
  await refreshCopyRangePreview();
}

async function refreshCopyRangePreview() {
  if (!state.currentBook) return;
  const total = state.currentBook.totalPages;
  const start = Math.max(1, Math.min(total, Number($('copyStartInput').value) || 1));
  const end = Math.max(start, Math.min(total, Number($('copyEndInput').value) || start));
  const withHeaders = $('copyIncludeHeaders').checked;

  $('copyRangeSummary').textContent = 'Memuat teks rentang halaman...';
  try {
    const data = await apiJson(
      `/api/books/${encodeURIComponent(state.currentBook.id)}/pages?start=${start}&end=${end}`
    );
    const completed = data.pages.filter((p) => p.text && p.text.trim().length > 0);
    const parts = completed.map((p) =>
      withHeaders ? `صفحة ${p.page}\n${p.text}` : p.text
    );
    state.copyBuffer = parts.join('\n\n────────────────\n\n');
    if (!withHeaders) {
      state.copyBuffer = parts.join('\n\n');
    }

    $('copyPreviewText').value = state.copyBuffer;
    const words = state.copyBuffer.trim() ? state.copyBuffer.trim().split(/\s+/).length : 0;
    $('copyRangeSummary').textContent = `${completed.length} dari ${end - start + 1} halaman berisi teks • ${words.toLocaleString('id-ID')} kata • ${state.copyBuffer.length.toLocaleString('id-ID')} karakter`;
  } catch (err) {
    $('copyRangeSummary').textContent = `Gagal memuat: ${err.message}`;
  }
}

function triggerExport(format) {
  if (!state.currentBook) return;
  const start = Number($('copyStartInput').value) || 1;
  const end = Number($('copyEndInput').value) || state.currentBook.totalPages;
  const headers = $('copyIncludeHeaders').checked ? '1' : '0';
  window.location.href = `/api/books/${encodeURIComponent(state.currentBook.id)}/export?start=${start}&end=${end}&format=${format}&headers=${headers}`;
}

// --- Job Controls ---
async function startJob(overrides = {}) {
  if (!state.currentBook) return;
  try {
    await apiJson(`/api/books/${encodeURIComponent(state.currentBook.id)}/start`, {
      method: 'POST',
      body: JSON.stringify(overrides),
    });
    toast('Proses transkripsi dimulai.', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openJobOptionsModal() {
  const b = state.currentBook;
  if (!b) return;
  $('jobEngineSelect').value = b.options?.engine || 'gemini';
  $('jobWorkerCountSelect').value = String(b.options?.workerCount ?? 0);
  $('jobStartPageInput').value = b.options?.startPage || 1;
  $('jobStartPageInput').max = b.totalPages;
  $('jobEndPageInput').value = b.options?.endPage || b.totalPages;
  $('jobEndPageInput').max = b.totalPages;
  $('jobScaleSelect').value = String(b.options?.renderScale || 2.0);
  $('jobKeepHarakatInput').checked = Boolean(b.options?.keepHarakat);
  $('jobModeSelect').value = 'resume';
  openModal('jobOptionsModal');
}

function openRetranscribeModal() {
  if (!state.currentBook) return;
  $('retranscribeTitle').textContent = `Transkrip Ulang Halaman ${state.currentPage}`;
  $('reEngineSelect').value = state.currentBook.options?.engine || 'gemini';
  $('reScaleSelect').value = String(Math.max(2.0, state.currentBook.options?.renderScale || 2.0));
  $('reKeepHarakatInput').checked = Boolean(state.currentBook.options?.keepHarakat);
  openModal('retranscribeModal');
}

async function confirmRetranscribeSingle() {
  if (!state.currentBook) return;
  closeModal('retranscribeModal');
  toast(`Memproses ulang halaman ${state.currentPage}...`, 'info');
  try {
    await apiJson(
      `/api/books/${encodeURIComponent(state.currentBook.id)}/pages/${state.currentPage}/retranscribe`,
      {
        method: 'POST',
        body: JSON.stringify({
          engine: $('reEngineSelect').value,
          renderScale: Number($('reScaleSelect').value),
          keepHarakat: $('reKeepHarakatInput').checked,
        }),
      }
    );
    toast(`Halaman ${state.currentPage} selesai ditranskrip ulang!`, 'success');
    loadReaderContent();
  } catch (err) {
    toast(err.message, 'error');
  }
}

// --- Event Wiring ---
function wireEvents() {
  // Theme & Font
  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyTheme(btn.dataset.themeValue));
  });
  $('btnFontDec').addEventListener('click', () => applyFontSize(state.fontSize - 2));
  $('btnFontInc').addEventListener('click', () => applyFontSize(state.fontSize + 2));

  // Header nav
  $('btnBackLibrary').addEventListener('click', showLibraryView);
  $('brandHome').addEventListener('click', showLibraryView);
  $('btnOpenSettings').addEventListener('click', () => {
    populateSettingsModal();
    openModal('settingsModal');
  });
  $('btnSaveSettings').addEventListener('click', () => {
    saveSettingsFromModal().catch((err) => toast(err.message, 'error'));
  });
  $('btnResetPrompt').addEventListener('click', () => {
    if (state.settings?.defaultPrompt) {
      $('setPrompt').value = state.settings.defaultPrompt;
    }
  });

  // Close modals
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  // Upload Dropzone
  const dz = $('dropzone');
  const fileInput = $('pdfFileInput');
  dz.addEventListener('click', () => fileInput.click());
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') fileInput.click();
  });
  fileInput.addEventListener('change', (e) => setSelectedFile(e.target.files[0]));
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    if (e.dataTransfer.files[0]) setSelectedFile(e.dataTransfer.files[0]);
  });

  $('engineSelect').addEventListener('change', updateEngineWarning);
  $('btnUploadOnly').addEventListener('click', () => uploadSelectedPdf(false));
  $('btnUploadAndStart').addEventListener('click', () => uploadSelectedPdf(true));

  // Reader toolbar
  $('btnToggleToc').addEventListener('click', () => {
    if (state.showSidebar && state.sidebarTab === 'toc') {
      state.showSidebar = false;
      $('pagesSidebar').classList.add('hidden');
    } else {
      state.showSidebar = true;
      $('pagesSidebar').classList.remove('hidden');
      switchSidebarTab('toc');
    }
  });
  $('btnToggleSidebar').addEventListener('click', () => {
    if (state.showSidebar && state.sidebarTab === 'pages') {
      state.showSidebar = false;
      $('pagesSidebar').classList.add('hidden');
    } else {
      state.showSidebar = true;
      $('pagesSidebar').classList.remove('hidden');
      switchSidebarTab('pages');
    }
  });
  $('btnCloseSidebar').addEventListener('click', () => {
    state.showSidebar = false;
    $('pagesSidebar').classList.add('hidden');
  });
  $('tabTocBtn').addEventListener('click', () => switchSidebarTab('toc'));
  $('tabPagesBtn').addEventListener('click', () => switchSidebarTab('pages'));

  // TOC controls
  $('tocSearchInput').addEventListener('input', (e) => {
    state.tocSearch = e.target.value;
    renderTocSidebar();
  });
  $('btnDetectToc').addEventListener('click', () => detectToc($('tocDetectMode').value));
  $('btnEditToc').addEventListener('click', openTocEditor);
  $('tabUploadPdf')?.addEventListener('click', () => setUploadMode('pdf'));
  $('tabImportTxt')?.addEventListener('click', () => setUploadMode('txt'));
  $('txtDropzone')?.addEventListener('click', () => $('txtFileInput').click());
  $('txtDropzone')?.addEventListener('dragover', (e) => {
    e.preventDefault();
    $('txtDropzone').classList.add('dragover');
  });
  $('txtDropzone')?.addEventListener('dragleave', () => $('txtDropzone').classList.remove('dragover'));
  $('txtDropzone')?.addEventListener('drop', (e) => {
    e.preventDefault();
    $('txtDropzone').classList.remove('dragover');
    if (e.dataTransfer?.files?.[0]) setSelectedTxtFile(e.dataTransfer.files[0]);
  });
  $('txtFileInput')?.addEventListener('change', (e) => {
    if (e.target.files?.[0]) setSelectedTxtFile(e.target.files[0]);
  });
  $('btnImportTxt')?.addEventListener('click', handleImportTxt);
  $('btnMultiCopy').addEventListener('click', copySelectedSections);
  $('btnMultiTxt').addEventListener('click', downloadSelectedSectionsTxt);
  $('btnMultiClear').addEventListener('click', clearSelectedSections);
  $('btnAddTocRow').addEventListener('click', () => {
    const lastPage = state.tocDraft.length ? state.tocDraft[state.tocDraft.length - 1].startPage : 1;
    state.tocDraft.push({ id: '', title: '', level: 2, startPage: lastPage });
    renderTocEditorRows();
  });
  $('btnSaveTocEditor').addEventListener('click', saveTocEditor);
  $('btnCopySection').addEventListener('click', () => {
    if (state.currentSectionId) copySectionById(state.currentSectionId);
  });
  $('btnDownloadSectionTxt').addEventListener('click', () => {
    if (state.currentSectionId) downloadSectionTxt(state.currentSectionId);
  });

  $('modeSingleBtn').addEventListener('click', () => setReadMode('single'));
  $('modeSectionBtn').addEventListener('click', () => setReadMode('section'));

  $('btnTogglePreview').addEventListener('click', () => {
    state.showPreview = !state.showPreview;
    $('pdfPreviewPane').classList.toggle('hidden', !state.showPreview);
    $('pdfPreviewPane').classList.toggle('mobile-open', state.showPreview);
    if (state.showPreview && state.currentBook) {
      $('previewPageLabel').textContent = `PDF Asli — Halaman ${state.currentPage}`;
      $('previewImage').src = `/api/books/${encodeURIComponent(state.currentBook.id)}/pages/${state.currentPage}/image`;
    }
  });
  $('btnClosePreview').addEventListener('click', () => {
    state.showPreview = false;
    $('pdfPreviewPane').classList.add('hidden');
    $('pdfPreviewPane').classList.remove('mobile-open');
  });

  $('btnCopyCurrent').addEventListener('click', copyCurrentView);
  $('btnOpenCopyRange').addEventListener('click', () => openCopyRangeModal());

  // Inline Edit & Re-transcribe
  $('btnEditPage').addEventListener('click', openInlineEditor);
  $('btnCancelEdit').addEventListener('click', closeInlineEditor);
  $('btnSaveEdit').addEventListener('click', () => {
    saveInlineEdit().catch((err) => toast(err.message, 'error'));
  });
  $('btnRetranscribePage').addEventListener('click', openRetranscribeModal);
  $('btnConfirmRetranscribe').addEventListener('click', confirmRetranscribeSingle);

  // Job Progress Strip
  $('btnToggleWorkers').addEventListener('click', () => {
    state.showWorkersPanel = !state.showWorkersPanel;
    updateProgressUI();
  });
  $('btnToggleLogs').addEventListener('click', () => {
    state.showActivityLogs = !state.showActivityLogs;
    $('activityLogPanel').classList.toggle('hidden', !state.showActivityLogs);
    $('btnToggleLogs').textContent = state.showActivityLogs ? 'Tutup Log' : 'Log Proses';
  });
  $('chkShowTechLog').addEventListener('change', (e) => {
    document.body.classList.toggle('hide-tech-log', !e.target.checked);
  });
  $('btnClearLogs').addEventListener('click', () => {
    state.activityLogs = [];
    renderActivityLogs();
  });
  $('btnStartResume').addEventListener('click', () => startJob({ mode: 'resume' }));
  $('btnRetryFailed').addEventListener('click', () => startJob({ mode: 'retry_failed' }));
  $('btnPauseJob').addEventListener('click', async () => {
    if (!state.currentBook) return;
    await apiJson(`/api/books/${encodeURIComponent(state.currentBook.id)}/pause`, { method: 'POST' });
  });
  $('btnConfigureJob').addEventListener('click', openJobOptionsModal);
  $('btnRunJobWithOptions').addEventListener('click', () => {
    closeModal('jobOptionsModal');
    const workerCount = Number($('jobWorkerCountSelect').value) || 0;
    startJob({
      engine: $('jobEngineSelect').value,
      workerCount,
      concurrency: workerCount || 8,
      startPage: Number($('jobStartPageInput').value) || 1,
      endPage: Number($('jobEndPageInput').value) || state.currentBook.totalPages,
      renderScale: Number($('jobScaleSelect').value) || 2.0,
      keepHarakat: $('jobKeepHarakatInput').checked,
      mode: $('jobModeSelect').value,
    });
  });

  // Pagination
  $('btnPrevPage').addEventListener('click', () => {
    if (state.readMode === 'section') return navigateSection(-1);
    const step = state.readMode === 'batch' ? state.currentBook?.options?.batchSize || 10 : 1;
    goToPage(state.currentPage - step);
  });
  $('btnNextPage').addEventListener('click', () => {
    if (state.readMode === 'section') return navigateSection(1);
    const step = state.readMode === 'batch' ? state.currentBook?.options?.batchSize || 10 : 1;
    goToPage(state.currentPage + step);
  });
  $('jumpPageInput').addEventListener('change', (e) => {
    if (state.readMode === 'section') {
      state.readMode = 'single';
      $('modeSingleBtn').classList.add('active');
      $('modeSectionBtn').classList.remove('active');
    }
    goToPage(Number(e.target.value) || 1);
  });

  // Keyboard navigation in Reader View (ignore when typing in inputs/textareas)
  document.addEventListener('keydown', (e) => {
    if (!state.currentBook) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'ArrowRight') {
      if (state.readMode === 'section') return navigateSection(1);
      const step = state.readMode === 'batch' ? state.currentBook.options?.batchSize || 10 : 1;
      goToPage(state.currentPage + step);
    } else if (e.key === 'ArrowLeft') {
      if (state.readMode === 'section') return navigateSection(-1);
      const step = state.readMode === 'batch' ? state.currentBook.options?.batchSize || 10 : 1;
      goToPage(state.currentPage - step);
    }
  });

  // Copy Range Modal
  $('copyStartInput').addEventListener('change', refreshCopyRangePreview);
  $('copyEndInput').addEventListener('change', refreshCopyRangePreview);
  $('copyIncludeHeaders').addEventListener('change', refreshCopyRangePreview);
  $('presetCurrentPage').addEventListener('click', () => {
    $('copyStartInput').value = state.currentPage;
    $('copyEndInput').value = state.currentPage;
    refreshCopyRangePreview();
  });
  $('presetAllPages').addEventListener('click', () => {
    if (!state.currentBook) return;
    $('copyStartInput').value = 1;
    $('copyEndInput').value = state.currentBook.totalPages;
    refreshCopyRangePreview();
  });
  $('btnCopyRangeConfirm').addEventListener('click', () => {
    if (!state.copyBuffer) return toast('Tidak ada teks dalam rentang ini.', 'error');
    const s = $('copyStartInput').value;
    const e = $('copyEndInput').value;
    copyToClipboard(state.copyBuffer, `Teks halaman ${s}–${e} disalin ke clipboard!`);
  });
  $('btnExportTxt').addEventListener('click', () => triggerExport('txt'));
  $('btnExportMd').addEventListener('click', () => triggerExport('md'));
}

// --- Boot ---
async function init() {
  applyTheme(state.theme);
  applyFontSize(state.fontSize);
  wireEvents();
  try {
    await loadSettings();
    await loadBooks();
  } catch (err) {
    toast(`Gagal terhubung ke server: ${err.message}`, 'error');
  }
}

init();

function appendActivityLog(entry) {
  if (!entry) return;
  state.activityLogs.push(entry);
  if (state.activityLogs.length > 100) state.activityLogs.shift();
  renderActivityLogs();
}

function renderActivityLogs() {
  const list = $('activityLogList');
  if (!list) return;
  if (!state.activityLogs.length) {
    list.innerHTML = `<div class="activity-log-empty">Belum ada aktivitas. Mulai transkripsi untuk melihat log langsung.</div>`;
    return;
  }
  const html = state.activityLogs
    .slice()
    .reverse()
    .map((item) => {
      const time = item.ts ? new Date(item.ts).toLocaleTimeString('id-ID', { hour12: false }) : '';
      const who = item.workerId ? `Mesin ${item.workerId}` : 'Sistem';
      const pageLabel = item.page ? ` • Hal ${item.page}` : '';
      const level = item.level || 'info';
      const human = escapeHtml(item.human || '');
      const tech = item.tech ? `<div class="activity-log-tech">${escapeHtml(item.tech)}</div>` : '';
      return `<div class="activity-log-item level-${escapeHtml(level)}">
        <div class="activity-log-meta"><span>${time}</span><span>${who}${pageLabel}</span><span>${escapeHtml(item.stage || '')}</span></div>
        <div class="activity-log-human">${human}</div>
        ${tech}
      </div>`;
    })
    .join('');
  list.innerHTML = html;
}

let selectedTxtFile = null;

function setUploadMode(mode) {
  const isTxt = mode === 'txt';
  $('tabUploadPdf')?.classList.toggle('active', !isTxt);
  $('tabImportTxt')?.classList.toggle('active', isTxt);
  $('pdfUploadPane')?.classList.toggle('hidden', isTxt);
  $('txtImportPane')?.classList.toggle('hidden', !isTxt);
}

function setSelectedTxtFile(file) {
  selectedTxtFile = file;
  $('txtDropzoneLabel').textContent = `File dipilih: ${file.name}`;
  $('txtDropzoneSub').textContent = `${(file.size / 1024).toFixed(1)} KB — siap diimpor`;
  if (!$('txtTitleInput').value.trim()) {
    $('txtTitleInput').value = file.name.replace(/\.(txt|md)$/i, '').replace(/[_-]+/g, ' ').trim();
  }
}

async function handleImportTxt() {
  const btn = $('btnImportTxt');
  const title = $('txtTitleInput').value.trim();
  const pasted = $('txtPasteInput').value.trim();

  if (!selectedTxtFile && !pasted) {
    toast('Pilih file .txt atau tempel teks terlebih dahulu.', 'error');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Mengimpor...';
  try {
    let res;
    if (selectedTxtFile) {
      const fd = new FormData();
      fd.append('file', selectedTxtFile);
      if (title) fd.append('title', title);
      res = await fetch('/api/books/import-txt', { method: 'POST', body: fd });
    } else {
      res = await fetch('/api/books/import-txt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, text: pasted, filename: 'paste.txt' }),
      });
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal mengimpor .txt');

    // Reset form
    selectedTxtFile = null;
    $('txtFileInput').value = '';
    $('txtTitleInput').value = '';
    $('txtPasteInput').value = '';
    $('txtDropzoneLabel').textContent = 'Tarik & lepas file .txt di sini, atau klik untuk memilih';
    $('txtDropzoneSub').innerHTML =
      'Mendukung penanda <code>---------- صفحة 1 ----------</code>, <code>========== صفحة 1 ==========</code>, <code>### صفحة 1</code>, maupun teks biasa tanpa penanda';

    const babCount = (data.toc?.items || []).filter((x) => x.level === 1).length;
    const subCount = (data.toc?.items || []).filter((x) => x.level === 2).length;
    toast(`Berhasil import ${data.book.totalPages} halaman (${babCount} bab, ${subCount} sub bab)!`, 'success');

    await loadBooks();
    state.showSidebar = true;
    state.sidebarTab = 'toc';
    await openBook(data.book.id);
    if (state.showSidebar) {
      $('readerSidebar')?.classList.remove('hidden');
      $('btnToggleSidebar')?.classList.add('active');
    }
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Import .TXT & Deteksi Bab';
  }
}
