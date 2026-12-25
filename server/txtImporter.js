import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BOOKS_DIR, ensureDirs } from './config.js';
import { getBookDir, getBookMetaPath, savePageData, computeBookStats, updateBookMeta } from './store.js';
import { toAsciiDigits, detectBookToc } from './toc.js';

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Remove standalone section banner blocks emitted by this app's section export:
 * ==============================
 * ...title...
 * (باب / فصل • صفحة 11–18)
 * ==============================
 */
function stripSectionBanners(text) {
  return text.replace(/(?:^|\n)={10,}\n[\s\S]{1,350}?\n={10,}(?=\n|$)/g, '\n');
}

/**
 * Split plain text without explicit page markers into readable ~2500-char pages
 * at paragraph boundaries so bab/sub-bab navigation & copying still work cleanly.
 */
function splitPlainTextIntoPages(text, targetChars = 2500) {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) return [];

  const pages = [];
  let buf = [];
  let len = 0;

  for (const para of paragraphs) {
    if (buf.length > 0 && len + para.length > targetChars) {
      pages.push({ page: pages.length + 1, text: buf.join('\n\n') });
      buf = [];
      len = 0;
    }
    buf.push(para);
    len += para.length + 2;
  }

  if (buf.length > 0) {
    pages.push({ page: pages.length + 1, text: buf.join('\n\n') });
  }
  return pages;
}

/**
 * Parse raw .txt content into an ordered list of `{ page, text }` entries.
 * Supports:
 *   - ---------- صفحة 1 ----------
 *   - ========== صفحة 1 ==========
 *   - ### صفحة 1  /  ## صفحة 1
 *   - Arabic-Indic digits (صفحة ١٢)
 *   - Plain .txt without page markers (auto-chunked by paragraphs)
 */
export function parseTxtIntoPages(rawText) {
  const normalized = stripSectionBanners(
    String(rawText || '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
  ).trim();

  if (!normalized) return [];

  // Match standalone page marker lines
  const markerRe =
    /^(?:[-=]{3,}\s*صفحة\s+([0-9\u0660-\u0669\u06F0-\u06F9]+)\s*[-=]{3,}|#{1,4}\s*صفحة\s+([0-9\u0660-\u0669\u06F0-\u06F9]+))\s*$/gm;

  const matches = [...normalized.matchAll(markerRe)];
  if (matches.length === 0) {
    return splitPlainTextIntoPages(normalized);
  }

  const parsed = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const numStr = toAsciiDigits(m[1] || m[2]);
    const pageNum = Number(numStr);
    const startIdx = m.index + m[0].length;
    const endIdx = i + 1 < matches.length ? matches[i + 1].index : normalized.length;
    const body = normalized.slice(startIdx, endIdx).trim();

    parsed.push({
      rawPage: Number.isFinite(pageNum) && pageNum >= 1 ? pageNum : i + 1,
      text: body,
    });
  }

  // Assign contiguous 1..N page indices while preserving original order
  // (if markers are already strictly 1..N, numbers match identically)
  const isStrictSequential = parsed.every((p, idx) => p.rawPage === idx + 1);
  return parsed.map((p, idx) => ({
    page: isStrictSequential ? p.rawPage : idx + 1,
    text: p.text,
  }));
}

function inferTitleFromPages(pages, fallback) {
  if (fallback && String(fallback).trim()) return String(fallback).trim();
  const firstPage = pages.find((p) => p.text && p.text.trim());
  if (!firstPage) return 'Buku Import TXT';
  const firstLines = firstPage.text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && l.length <= 90 && !/^بسم الله/.test(l));
  return firstLines[0] || 'Buku Import TXT';
}

/**
 * Create a full book entry in data/books/ from raw .txt content,
 * identical in structure to a transcribed PDF book so reading, TOC detection,
 * bab/sub-bab navigation, multi-select copy, and .txt export all work seamlessly.
 */
export async function createBookFromTxt({ title, originalFilename = 'import.txt', rawText }) {
  const pages = parseTxtIntoPages(rawText);
  if (pages.length === 0) {
    throw new Error('File atau teks .txt kosong, tidak ada konten yang bisa diimpor.');
  }

  ensureDirs();
  const id = `book_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const bookDir = getBookDir(id);
  fs.mkdirSync(path.join(bookDir, 'pages'), { recursive: true });
  fs.mkdirSync(path.join(bookDir, 'images'), { recursive: true });

  const baseNameTitle = path.basename(String(originalFilename || ''), '.txt').replace(/[_-]+/g, ' ').trim();
  const resolvedTitle =
    (title && String(title).trim()) ||
    (baseNameTitle && baseNameTitle !== 'import' ? baseNameTitle : '') ||
    inferTitleFromPages(pages, 'Buku Import TXT');

  const now = new Date().toISOString();
  const totalPages = pages.length;

  const meta = {
    id,
    title: resolvedTitle,
    originalFilename: originalFilename || 'import.txt',
    sourceType: 'txt',
    totalPages,
    createdAt: now,
    updatedAt: now,
    status: 'completed',
    options: {
      engine: 'txt-import',
      workerCount: 1,
      batchSize: 10,
      concurrency: 1,
      renderScale: 2.0,
      startPage: 1,
      endPage: totalPages,
      keepHarakat: true,
    },
    stats: {
      completed: totalPages,
      failed: 0,
      processing: 0,
      pending: 0,
    },
  };

  atomicWriteJson(getBookMetaPath(id), meta);

  for (const p of pages) {
    savePageData(id, p.page, {
      status: 'done',
      text: p.text,
      engine: 'txt-import',
      model: 'import-txt',
      durationMs: 0,
      error: null,
    });
  }

  const stats = computeBookStats(id, totalPages);
  const updated = updateBookMeta(id, (m) => ({ ...m, status: 'completed', stats }));

  let toc = { source: 'none', pageOffset: 0, items: [] };
  try {
    toc = await detectBookToc(id, { mode: 'auto' });
  } catch {
    // Non-fatal: user can manually detect/edit TOC later
  }

  return { book: updated, toc };
}
