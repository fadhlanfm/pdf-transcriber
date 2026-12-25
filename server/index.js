import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import {
  PUBLIC_DIR,
  DEFAULT_ARABIC_PROMPT,
  ensureDirs,
  loadSettings,
  saveSettings,
  sanitizeSettingsForClient,
} from './config.js';
import {
  createBook,
  listBooks,
  getBookMeta,
  updateBookMeta,
  deleteBook,
  getPageData,
  savePageData,
  getBookPageStatuses,
  computeBookStats,
  getPagesRange,
} from './store.js';
import { getPdfPageCount, renderPageToPng, releaseCachedDoc } from './pdfRenderer.js';
import {
  addSseClient,
  isBookRunning,
  getActiveJobState,
  startBookTranscription,
  pauseBookTranscription,
  transcribeSinglePage,
} from './scheduler.js';
import {
  getBookToc,
  saveBookToc,
  detectBookToc,
  extractSectionContent,
  extractMultiSectionContent,
  buildSafeFilename,
} from './toc.js';
import { createBookFromTxt } from './txtImporter.js';
import { terminateTesseractPool } from './engines/tesseract.js';

ensureDirs();

const app = express();
const PORT = Number(process.env.PORT) || 3456;

app.use(express.json({ limit: '50mb' }));
app.use(express.static(PUBLIC_DIR));

const upload = multer({
  dest: path.join(os.tmpdir(), 'arab-pdf-uploads'),
  limits: { fileSize: 500 * 1024 * 1024 }, // up to 500MB PDF
  fileFilter: (_req, file, cb) => {
    const isPdf =
      file.mimetype === 'application/pdf' ||
      file.originalname.toLowerCase().endsWith('.pdf');
    cb(isPdf ? null : new Error('Hanya file PDF yang didukung.'), isPdf);
  },
});

const uploadTxt = multer({
  dest: path.join(os.tmpdir(), 'arab-pdf-uploads'),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const name = (file.originalname || '').toLowerCase();
    const isTxt =
      file.mimetype.startsWith('text/') ||
      name.endsWith('.txt') ||
      name.endsWith('.md');
    cb(isTxt ? null : new Error('Hanya file .txt / teks yang didukung.'), isTxt);
  },
});

// --- Settings API ---
app.get('/api/settings', (_req, res) => {
  const settings = loadSettings();
  res.json({
    ...sanitizeSettingsForClient(settings),
    defaultPrompt: DEFAULT_ARABIC_PROMPT,
  });
});

app.put('/api/settings', (req, res) => {
  try {
    const saved = saveSettings(req.body || {});
    res.json({
      ...sanitizeSettingsForClient(saved),
      defaultPrompt: DEFAULT_ARABIC_PROMPT,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- Books API ---
app.get('/api/books', (_req, res) => {
  const books = listBooks().map((b) => ({
    ...b,
    running: isBookRunning(b.id),
    activeJob: getActiveJobState(b.id),
  }));
  res.json({ books });
});

app.post('/api/books', upload.single('pdf'), async (req, res) => {
  const tmpFile = req.file?.path;
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Silakan pilih file PDF terlebih dahulu.' });
    }

    const totalPages = await getPdfPageCount(tmpFile);
    if (!totalPages || totalPages < 1) {
      return res.status(400).json({ error: 'File PDF tidak memiliki halaman yang dapat dibaca.' });
    }

    const title = (req.body.title || '').trim() || req.file.originalname.replace(/\.pdf$/i, '');
    const options = {
      engine: req.body.engine || loadSettings().defaultEngine,
      workerCount: req.body.workerCount !== undefined ? Number(req.body.workerCount) : 0,
      batchSize: req.body.batchSize,
      concurrency: req.body.concurrency,
      renderScale: req.body.renderScale,
      startPage: req.body.startPage || 1,
      endPage: req.body.endPage || totalPages,
      keepHarakat: req.body.keepHarakat === 'true' || req.body.keepHarakat === true,
    };

    const meta = createBook({
      title,
      originalFilename: req.file.originalname,
      totalPages,
      sourcePdfPath: tmpFile,
      options,
    });

    const autoStart = req.body.autoStart === 'true' || req.body.autoStart === true;
    let startResult = null;
    let startError = null;
    if (autoStart) {
      try {
        startResult = await startBookTranscription(meta.id, options);
      } catch (err) {
        startError = err.message;
      }
    }

    res.status(201).json({
      book: {
        ...getBookMeta(meta.id),
        stats: computeBookStats(meta.id, meta.totalPages),
        running: isBookRunning(meta.id),
      },
      startResult,
      startError,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Gagal memproses file PDF.' });
  } finally {
    if (tmpFile && fs.existsSync(tmpFile)) {
      fs.rmSync(tmpFile, { force: true });
    }
  }
});

app.get('/api/books/:id', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const statuses = getBookPageStatuses(meta.id, meta.totalPages);
    const stats = computeBookStats(meta.id, meta.totalPages);
    res.json({
      book: {
        ...meta,
        stats,
        running: isBookRunning(meta.id),
        activeJob: getActiveJobState(meta.id),
      },
      statuses,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/books/:id', async (req, res) => {
  try {
    pauseBookTranscription(req.params.id);
    await releaseCachedDoc(req.params.id);
    const ok = deleteBook(req.params.id);
    if (!ok) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- SSE Events ---
app.get('/api/books/:id/events', (req, res) => {
  const meta = getBookMeta(req.params.id);
  if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(
    `event: connected\ndata: ${JSON.stringify({
      bookId: meta.id,
      running: isBookRunning(meta.id),
      activeJob: getActiveJobState(meta.id),
      stats: computeBookStats(meta.id, meta.totalPages),
    })}\n\n`
  );

  addSseClient(meta.id, res);
});

// --- Transcription Control ---
app.post('/api/books/:id/start', async (req, res) => {
  try {
    const result = await startBookTranscription(req.params.id, req.body || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/books/:id/pause', (req, res) => {
  const paused = pauseBookTranscription(req.params.id);
  res.json({ paused });
});

// --- Pages API ---
app.get('/api/books/:id/pages', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const start = Number(req.query.start) || 1;
    const end = Number(req.query.end) || Math.min(meta.totalPages, start + 9);
    const pages = getPagesRange(meta.id, start, end, meta.totalPages);
    res.json({ pages, totalPages: meta.totalPages });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/books/:id/pages/:pageNum', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const pageNum = Number(req.params.pageNum);
    if (!pageNum || pageNum < 1 || pageNum > meta.totalPages) {
      return res.status(400).json({ error: 'Nomor halaman tidak valid.' });
    }
    const page = getPageData(meta.id, pageNum);
    res.json(page);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/books/:id/pages/:pageNum', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const pageNum = Number(req.params.pageNum);
    const existing = getPageData(meta.id, pageNum);
    const saved = savePageData(meta.id, pageNum, {
      ...existing,
      text: typeof req.body.text === 'string' ? req.body.text : existing.text,
      status: 'done',
      edited: true,
      error: null,
    });
    const stats = computeBookStats(meta.id, meta.totalPages);
    updateBookMeta(meta.id, (m) => ({ ...m, stats }));
    res.json({ page: saved, stats });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/books/:id/pages/:pageNum/retranscribe', async (req, res) => {
  try {
    const pageNum = Number(req.params.pageNum);
    const saved = await transcribeSinglePage(req.params.id, pageNum, req.body || {});
    res.json({ page: saved });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/books/import-txt', uploadTxt.single('file'), async (req, res) => {
  const uploadedPath = req.file?.path;
  try {
    let rawText = '';
    let originalFilename = 'import.txt';

    if (uploadedPath) {
      rawText = fs.readFileSync(uploadedPath, 'utf8');
      originalFilename = Buffer.from(req.file.originalname || 'import.txt', 'latin1').toString('utf8');
    } else if (typeof req.body?.text === 'string') {
      rawText = req.body.text;
      originalFilename = req.body.filename || 'import.txt';
    } else {
      return res.status(400).json({ error: 'Unggah file .txt atau tempel teks terlebih dahulu.' });
    }

    const result = await createBookFromTxt({
      title: req.body?.title,
      originalFilename,
      rawText,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  } finally {
    if (uploadedPath && fs.existsSync(uploadedPath)) {
      fs.unlinkSync(uploadedPath);
    }
  }
});

app.get('/api/books/:id/pages/:pageNum/image', async (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    if (meta.sourceType === 'txt') {
      return res.status(404).json({ error: 'Buku ini diimpor dari .txt (tidak memiliki preview PDF).' });
    }
    const pageNum = Number(req.params.pageNum);
    const scale = Math.min(3.0, Math.max(1.0, Number(req.query.scale) || meta.options.renderScale || 2.0));
    const { buffer } = await renderPageToPng(meta.id, pageNum, { scale });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Table of Contents (Bab & Sub Bab) API ---
app.get('/api/books/:id/toc', async (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    let toc = getBookToc(meta.id);
    if (!toc && req.query.auto === '1') {
      toc = await detectBookToc(meta.id, { mode: 'auto' });
    }
    res.json({
      toc: toc || { source: 'none', pageOffset: 0, items: [] },
      totalPages: meta.totalPages,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/books/:id/toc/detect', async (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const mode = req.body?.mode || 'auto';
    const toc = await detectBookToc(meta.id, { mode });
    res.json({ toc, totalPages: meta.totalPages });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/books/:id/toc', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const toc = saveBookToc(meta.id, {
      items,
      source: req.body?.source || 'manual',
      pageOffset: req.body?.pageOffset || 0,
    });
    res.json({ toc, totalPages: meta.totalPages });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/books/:id/toc/:itemId/content', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const toc = getBookToc(meta.id);
    const item = toc?.items?.find((x) => x.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Bab / sub bab tidak ditemukan.' });
    const includeHeaders = req.query.headers !== '0';
    const format = (req.query.format || 'txt').toLowerCase();
    const result = extractSectionContent(meta.id, item, meta.totalPages, {
      includeHeaders,
      format,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/books/:id/toc/:itemId/export', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const toc = getBookToc(meta.id);
    const item = toc?.items?.find((x) => x.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Bab / sub bab tidak ditemukan.' });
    const includeHeaders = req.query.headers !== '0';
    const format = (req.query.format || 'txt').toLowerCase() === 'md' ? 'md' : 'txt';
    const result = extractSectionContent(meta.id, item, meta.totalPages, {
      includeHeaders,
      format,
    });
    const filename = buildSafeFilename(meta.title, item.title, format);

    res.setHeader(
      'Content-Type',
      format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    res.send(result.text);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/books/:id/toc/multi-content', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const toc = getBookToc(meta.id);
    const itemIds = Array.isArray(req.body?.itemIds) ? req.body.itemIds : [];
    const selected = (toc?.items || []).filter((x) => itemIds.includes(x.id));
    if (selected.length === 0) {
      return res.status(400).json({ error: 'Pilih minimal satu bab atau sub bab.' });
    }
    const includeHeaders = req.body?.headers !== false;
    const format = (req.body?.format || 'txt').toLowerCase() === 'md' ? 'md' : 'txt';
    const result = extractMultiSectionContent(meta.id, selected, meta.totalPages, {
      includeHeaders,
      format,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/books/:id/toc/multi-export', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const toc = getBookToc(meta.id);
    const itemIds = Array.isArray(req.body?.itemIds) ? req.body.itemIds : [];
    const selected = (toc?.items || []).filter((x) => itemIds.includes(x.id));
    if (selected.length === 0) {
      return res.status(400).json({ error: 'Pilih minimal satu bab atau sub bab.' });
    }
    const includeHeaders = req.body?.headers !== false;
    const format = (req.body?.format || 'txt').toLowerCase() === 'md' ? 'md' : 'txt';
    const result = extractMultiSectionContent(meta.id, selected, meta.totalPages, {
      includeHeaders,
      format,
    });
    const filename = buildSafeFilename(meta.title, `${selected.length}_bagian`, format);
    res.setHeader(
      'Content-Type',
      format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    res.send(result.text);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- Export Range API ---
app.get('/api/books/:id/export', (req, res) => {
  try {
    const meta = getBookMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'Buku tidak ditemukan.' });
    const start = Math.max(1, Number(req.query.start) || 1);
    const end = Math.min(meta.totalPages, Number(req.query.end) || meta.totalPages);
    const format = (req.query.format || 'txt').toLowerCase();
    const withPageHeaders = req.query.headers !== '0';

    const pages = getPagesRange(meta.id, start, end, meta.totalPages);
    const parts = [];

    for (const p of pages) {
      if (!p.text && p.status !== 'done') continue;
      if (withPageHeaders) {
        if (format === 'md') {
          parts.push(`## صفحة ${p.page}\n\n${p.text}`);
        } else {
          parts.push(`========== صفحة ${p.page} ==========\n\n${p.text}`);
        }
      } else {
        parts.push(p.text);
      }
    }

    const content = parts.join('\n\n');
    const safeTitle = meta.title.replace(/[^\w\u0600-\u06FF-]+/g, '_').slice(0, 60) || 'kitab';
    const ext = format === 'md' ? 'md' : 'txt';
    const filename = `${safeTitle}_hal-${start}-${end}.${ext}`;

    res.setHeader('Content-Type', format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(content);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Fallback for SPA routing
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

const HOST = process.env.HOST || '0.0.0.0';
const server = app.listen(PORT, HOST, () => {
  console.log(`\n📖 Arab PDF Transcriber berjalan di: http://localhost:${PORT}`);
  console.log(`   Tekan Ctrl+C untuk menghentikan server.\n`);
});

process.on('SIGINT', async () => {
  console.log('\nMenghentikan server...');
  await terminateTesseractPool();
  server.close(() => process.exit(0));
});
