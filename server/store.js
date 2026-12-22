import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BOOKS_DIR, ensureDirs } from './config.js';

function padPage(pageNum) {
  return String(pageNum).padStart(4, '0');
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function getBookDir(bookId) {
  if (!/^[a-zA-Z0-9_-]+$/.test(bookId)) {
    throw new Error('ID buku tidak valid');
  }
  return path.join(BOOKS_DIR, bookId);
}

export function getBookPdfPath(bookId) {
  return path.join(getBookDir(bookId), 'source.pdf');
}

export function getBookMetaPath(bookId) {
  return path.join(getBookDir(bookId), 'book.json');
}

export function getPageJsonPath(bookId, pageNum) {
  return path.join(getBookDir(bookId), 'pages', `${padPage(pageNum)}.json`);
}

export function getPageImagePath(bookId, pageNum) {
  return path.join(getBookDir(bookId), 'images', `${padPage(pageNum)}.png`);
}

export function createBook({ title, originalFilename, totalPages, sourcePdfPath, options }) {
  ensureDirs();
  const id = `book_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const bookDir = getBookDir(id);
  fs.mkdirSync(path.join(bookDir, 'pages'), { recursive: true });
  fs.mkdirSync(path.join(bookDir, 'images'), { recursive: true });

  const destPdf = getBookPdfPath(id);
  fs.copyFileSync(sourcePdfPath, destPdf);

  const now = new Date().toISOString();
  const meta = {
    id,
    title: title || path.basename(originalFilename, '.pdf'),
    originalFilename,
    totalPages,
    createdAt: now,
    updatedAt: now,
    status: 'idle', // idle | running | paused | completed | error
    options: {
      engine: options.engine || 'gemini',
      workerCount: Math.max(0, Math.min(20, Number(options.workerCount ?? 0))), // 0 = auto optimal
      batchSize: Math.max(1, Math.min(50, Number(options.batchSize) || 10)),
      concurrency: Math.max(
        1,
        Math.min(20, Number(options.concurrency) || Number(options.batchSize) || 10)
      ),
      renderScale: Math.max(1.0, Math.min(3.5, Number(options.renderScale) || 2.0)),
      startPage: Math.max(1, Math.min(totalPages, Number(options.startPage) || 1)),
      endPage: Math.max(1, Math.min(totalPages, Number(options.endPage) || totalPages)),
      keepHarakat: Boolean(options.keepHarakat),
    },
    stats: {
      completed: 0,
      failed: 0,
      processing: 0,
    },
  };

  if (meta.options.startPage > meta.options.endPage) {
    meta.options.startPage = 1;
    meta.options.endPage = totalPages;
  }

  atomicWriteJson(getBookMetaPath(id), meta);
  return meta;
}

export function getBookMeta(bookId) {
  const metaPath = getBookMetaPath(bookId);
  if (!fs.existsSync(metaPath)) return null;
  return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
}

export function updateBookMeta(bookId, updater) {
  const meta = getBookMeta(bookId);
  if (!meta) return null;
  const next = typeof updater === 'function' ? updater(meta) : { ...meta, ...updater };
  next.updatedAt = new Date().toISOString();
  atomicWriteJson(getBookMetaPath(bookId), next);
  return next;
}

export function listBooks() {
  ensureDirs();
  const entries = fs.readdirSync(BOOKS_DIR, { withFileTypes: true });
  const books = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = getBookMeta(entry.name);
      if (meta) {
        meta.stats = computeBookStats(meta.id, meta.totalPages);
        books.push(meta);
      }
    } catch {
      // ignore corrupted entries
    }
  }
  books.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return books;
}

export function deleteBook(bookId) {
  const bookDir = getBookDir(bookId);
  if (!fs.existsSync(bookDir)) return false;
  fs.rmSync(bookDir, { recursive: true, force: true });
  return true;
}

export function getPageData(bookId, pageNum) {
  const p = getPageJsonPath(bookId, pageNum);
  if (!fs.existsSync(p)) {
    return {
      page: pageNum,
      status: 'pending',
      text: '',
      engine: null,
      model: null,
      durationMs: null,
      error: null,
      updatedAt: null,
      edited: false,
    };
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function savePageData(bookId, pageNum, data) {
  const payload = {
    page: pageNum,
    status: data.status || 'done',
    text: data.text ?? '',
    engine: data.engine ?? null,
    model: data.model ?? null,
    durationMs: data.durationMs ?? null,
    error: data.error ?? null,
    updatedAt: new Date().toISOString(),
    edited: Boolean(data.edited),
  };
  atomicWriteJson(getPageJsonPath(bookId, pageNum), payload);
  return payload;
}

export function getBookPageStatuses(bookId, totalPages) {
  const statuses = [];
  for (let i = 1; i <= totalPages; i++) {
    const p = getPageJsonPath(bookId, i);
    if (!fs.existsSync(p)) {
      statuses.push({ page: i, status: 'pending', charCount: 0, engine: null, error: null });
      continue;
    }
    try {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      statuses.push({
        page: i,
        status: data.status || 'pending',
        charCount: (data.text || '').length,
        engine: data.engine || null,
        error: data.error || null,
      });
    } catch {
      statuses.push({ page: i, status: 'error', charCount: 0, engine: null, error: 'File rusak' });
    }
  }
  return statuses;
}

export function computeBookStats(bookId, totalPages) {
  const statuses = getBookPageStatuses(bookId, totalPages);
  let completed = 0;
  let failed = 0;
  let processing = 0;
  for (const s of statuses) {
    if (s.status === 'done') completed++;
    else if (s.status === 'error') failed++;
    else if (s.status === 'processing') processing++;
  }
  return { completed, failed, processing, pending: totalPages - completed - failed - processing };
}

export function getPagesRange(bookId, startPage, endPage, totalPages) {
  const s = Math.max(1, Math.min(totalPages, Number(startPage) || 1));
  const e = Math.max(s, Math.min(totalPages, Number(endPage) || totalPages));
  const pages = [];
  for (let i = s; i <= e; i++) {
    pages.push(getPageData(bookId, i));
  }
  return pages;
}
