import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { getBookDir, getBookMeta, getBookPdfPath, getPagesRange } from './store.js';

export function getBookTocPath(bookId) {
  return path.join(getBookDir(bookId), 'toc.json');
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

// Convert Arabic-Indic / Eastern Arabic digits to Western ASCII digits
export function toAsciiDigits(str) {
  return String(str || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

// Strip Arabic diacritics (tashkeel) and tatweel for reliable matching
export function stripHarakat(str) {
  return String(str || '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/\uFEFF/g, '');
}

// Normalized string strictly for pattern matching (never for display)
function normForMatch(str) {
  return stripHarakat(toAsciiDigits(str))
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[:：،,؛;؟?!.\-–—_()\[\]«»"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanDisplayTitle(str) {
  return String(str || '')
    .replace(/\.{2,}|…+|ـ{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[•\-–—*·]+\s*/, '')
    .replace(/\s*[•\-–—:：]+$/, '')
    .trim();
}

// Level classification for Arabic / Indonesian / English chapter headings
const LEVEL1_PATTERNS = [
  /^(ال)?كتاب(\s|$)/,
  /^(ال)?باب(\s|$)/,
  /^(ال)?فصل(\s|$)/,
  /^(ال)?مبحث(\s|$)/,
  /^(ال)?مقدمه?(\s|$)/,
  /^(ال)?مقدمة(\s|$)/,
  /^(ال)?تمهيد(\s|$)/,
  /^(ال)?خاتمه?(\s|$)/,
  /^(ال)?خاتمة(\s|$)/,
  /^(ال)?قسم(\s|$)/,
  /^(ال)?ركن(\s|$)/,
  /^(ال)?جزء(\s|$)/,
  /^(ال)?درس(\s|$)/,
  /^(ال)?محاضره?(\s|$)/,
  /^(ال)?محاضرة(\s|$)/,
  /^فهرس(\s|$)/,
  /^المراجع(\s|$)/,
  /^المصادر(\s|$)/,
  /^ثبت\s+المصادر/,
  /^قائمة\s+المصادر/,
  /^شكر\s+وتقدير/,
  /^تقديم(\s|$)/,
  /^تمهيد(\s|$)/,
  /^(bab|bagian|part|chapter)\s+([ivxlcdm]+|\d+|pertama|kedua|ketiga|keempat|kelima|keenam|ketujuh|kedelapan|kesembilan|kesepuluh)/i,
  /^(kata\s+pengantar|pendahuluan|penutup|daftar\s+pustaka|lampiran|preface|introduction|conclusion|appendix)$/i,
];

const LEVEL2_PATTERNS = [
  /^(ال)?مطلب(\s|$)/,
  /^(ال)?فرع(\s|$)/,
  /^(ال)?مساله?(\s|$)/,
  /^(ال)?مسألة(\s|$)/,
  /^(ال)?موقف(\s|$)/,
  /^(ال)?سبب(\s|$)/,
  /^(ال)?قاعده?(\s|$)/,
  /^(ال)?قاعدة(\s|$)/,
  /^(ال)?شرط(\s|$)/,
  /^(ال)?نوع(\s|$)/,
  /^(ال)?اصل(\s|$)/,
  /^(ال)?أصل(\s|$)/,
  /^(ال)?فائده?(\s|$)/,
  /^(ال)?فائدة(\s|$)/,
  /^(ال)?تنبيه(\s|$)/,
  /^(ال)?ضابط(\s|$)/,
  /^(ال)?ملاحظه?(\s|$)/,
  /^(ال)?مثال(\s|$)/,
  /^(اولا|ثانيا|ثالثا|رابعا|خامسا|سادسا|سابعا|ثامنا|تاسعا|عاشرا)\s*[:：\-–—]/,
  /^\d+[\.\-]\d+(\s|$)/,
  /^(sub\s*bab|subbab|section)\s+/i,
  /^[أابجدهوزحط][\s]*[\-\)\.\:]/,
];

function classifyHeadingLevel(title, isFromFihris = false) {
  const norm = normForMatch(title);
  if (!norm) return 2;

  // Specific check for "المقدمة الأولى:" vs bare "مقدمة"
  if (
    /^(ال)?مقدمة(\s+(الاولي|الأولي|الثانية|الثالثة|الرابعة|الخامسة|السادسة|السابعة|الثامنة|التاسعة|العاشرة|الحادية|الثانية|الثالثة|الرابعة|الخامسة))?/.test(norm)
    || /^(ال)?مقدمه(\s+(الاولي|الثانيه|الثالثه|الرابعه|الخامسه|السادسه|السابعه|الثامنه|التاسعه|العاشره))?/.test(norm)
  ) {
    return 1;
  }

  for (const re of LEVEL1_PATTERNS) {
    if (re.test(norm)) {
      // Avoid matching sentences that just start with a word like "فصل القول..."
      if (isFromFihris || norm.length <= 120) return 1;
    }
  }
  for (const re of LEVEL2_PATTERNS) {
    if (re.test(norm)) return 2;
  }
  return isFromFihris ? 2 : 0;
}

// Compute consistent startPage/endPage, stable IDs, and parentId for flat entries
export function normalizeTocEntries(rawEntries, totalPages) {
  const cleaned = [];
  for (const raw of rawEntries || []) {
    const title = cleanDisplayTitle(raw.title);
    if (!title) continue;
    const startPage = Math.max(1, Math.min(totalPages, Number(raw.startPage) || 1));
    const level = raw.level === 1 ? 1 : 2;
    cleaned.push({
      id: raw.id || '',
      title,
      level,
      startPage,
      endPage: raw.endPage ? Math.max(startPage, Math.min(totalPages, Number(raw.endPage))) : startPage,
      manualEndPage: Boolean(raw.manualEndPage),
      parentId: null,
    });
  }

  if (cleaned.length === 0) return [];

  // Assign stable sequential IDs & parent relationships
  let currentBabId = null;
  let babIdx = 0;
  let subIdx = 0;
  for (const item of cleaned) {
    if (item.level === 1) {
      babIdx++;
      subIdx = 0;
      item.id = item.id || `bab_${babIdx}`;
      item.parentId = null;
      currentBabId = item.id;
    } else {
      subIdx++;
      item.id = item.id || (currentBabId ? `${currentBabId}_sub_${subIdx}` : `sub_${babIdx}_${subIdx}`);
      item.parentId = currentBabId;
    }
  }

  // Ensure uniqueness of IDs
  const seenIds = new Set();
  for (let i = 0; i < cleaned.length; i++) {
    let id = cleaned[i].id;
    if (!id || seenIds.has(id)) {
      id = `toc_${i + 1}`;
    }
    seenIds.add(id);
    cleaned[i].id = id;
  }

  // Compute endPage automatically unless manually locked
  for (let i = 0; i < cleaned.length; i++) {
    const cur = cleaned[i];
    if (cur.manualEndPage) continue;

    if (cur.level === 1) {
      // Find next level-1 entry
      let nextBabPage = null;
      for (let j = i + 1; j < cleaned.length; j++) {
        if (cleaned[j].level === 1 && cleaned[j].startPage > cur.startPage) {
          nextBabPage = cleaned[j].startPage;
          break;
        }
      }
      cur.endPage = nextBabPage ? Math.max(cur.startPage, nextBabPage - 1) : totalPages;
    } else {
      // Find next entry (level 1 or 2) starting on the same or a later page
      let nextPage = null;
      for (let j = i + 1; j < cleaned.length; j++) {
        if (cleaned[j].startPage === cur.startPage) {
          nextPage = cur.startPage;
          break;
        }
        if (cleaned[j].startPage > cur.startPage) {
          nextPage = cleaned[j].startPage;
          break;
        }
      }
      // Cap at parent bab's endPage later if needed
      cur.endPage = nextPage
        ? nextPage === cur.startPage
          ? cur.startPage
          : Math.max(cur.startPage, nextPage - 1)
        : totalPages;
    }
  }

  // Make sure sub-chapters don't exceed parent chapter's endPage (unless manual)
  const byId = new Map(cleaned.map((x) => [x.id, x]));
  for (const item of cleaned) {
    if (item.level === 2 && item.parentId && !item.manualEndPage) {
      const parent = byId.get(item.parentId);
      if (parent && item.endPage > parent.endPage) {
        item.endPage = Math.max(item.startPage, parent.endPage);
      }
    }
  }

  return cleaned;
}

// Detect if a page is a Table of Contents (فهرس) page
function isTocPage(text) {
  if (!text) return false;
  const ascii = toAsciiDigits(text);
  const lines = ascii.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 3) return false;

  const hasHeader = /(فهرس(\s+الموضوعات|\s+المحتويات|\s+الكتاب)?|المحتويات|daftar\s+isi|table\s+of\s+contents)/i.test(
    stripHarakat(text.slice(0, 260))
  );

  // Count lines with dotted leaders or trailing page numbers
  let tocLineCount = 0;
  for (const line of lines) {
    if (/(\.{2,}|…+|ـ{3,})\s*\d{1,4}\s*$/.test(line)) {
      tocLineCount++;
    }
  }

  return (hasHeader && tocLineCount >= 2) || tocLineCount >= 4;
}

function findTocPageCluster(pages) {
  const tocFlags = pages.map((p) => isTocPage(p.text));
  const tocIndices = [];
  for (let i = 0; i < tocFlags.length; i++) {
    if (tocFlags[i]) tocIndices.push(i);
  }
  if (tocIndices.length === 0) return [];

  // Group adjacent/nearly adjacent TOC pages (allow 1 gap for continuation pages whose title wrapped)
  const clusters = [];
  let cur = [tocIndices[0]];
  for (let i = 1; i < tocIndices.length; i++) {
    if (tocIndices[i] - tocIndices[i - 1] <= 2) {
      cur.push(tocIndices[i]);
    } else {
      clusters.push(cur);
      cur = [tocIndices[i]];
    }
  }
  clusters.push(cur);

  // Pick largest cluster (prefer earlier only on tie)
  clusters.sort((a, b) => b.length - a.length || a[0] - b[0]);
  const best = clusters[0];
  const expanded = [];
  const start = best[0];
  const end = best[best.length - 1];
  for (let i = start; i <= end; i++) {
    expanded.push(i);
  }
  return expanded;
}

function parseFihrisCluster(pages, clusterIndices) {
  const rawEntries = [];
  const minTocPage = pages[clusterIndices[0]]?.page || Infinity;
  let pendingLine = '';

  for (const idx of clusterIndices) {
    const pageText = pages[idx]?.text || '';
    const lines = pageText.split('\n');

    for (let rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line === '---') break; // skip footnotes on TOC page

      const normLine = normForMatch(line);
      // Skip TOC header & running book header/page numbers (with or without trailing/leading page number)
      if (/^(\d+\s+)?(فهرس|فهرس الموضوعات|فهرس المحتويات|فهرس الكتاب|المحتويات|daftar isi|table of contents|الموضوع\s+الصفحه?)(\s+\d+)?$/i.test(normLine)) {
        pendingLine = '';
        continue;
      }
      if (/^\d{1,4}$/.test(normLine)) continue;

      // Match dotted leader line ending in a page number
      const asciiLine = toAsciiDigits(line);
      const m = asciiLine.match(/^(.*?)(?:\.{2,}|…+|ـ{3,})\s*(\d{1,4})\s*$/);
      if (m) {
        const titlePart = cleanDisplayTitle(m[1]);
        const pageNum = Number(m[2]);
        const fullTitle = cleanDisplayTitle(pendingLine ? `${pendingLine} ${titlePart}` : titlePart);
        pendingLine = '';

        if (fullTitle && pageNum >= 1 && pageNum <= pages.length + 30) {
          // Ignore trivial noise
          if (fullTitle.length >= 2) {
            rawEntries.push({
              title: fullTitle,
              startPage: pageNum,
              level: classifyHeadingLevel(fullTitle, true),
            });
          }
        }
        continue;
      }

      // Skip running header line (short repeated book title without page number on continuation TOC pages)
      if (normLine.length < 45 && !/[\.:؛،؟]/.test(line) && rawEntries.length > 0 && idx !== clusterIndices[0]) {
        const isFirstLineOnPage = pendingLine === '';
        if (isFirstLineOnPage && /(مقدمات|مقدمة|فهرس|الكتاب|الجزء|الباب)/.test(normLine) && normLine.length < 40) {
          continue;
        }
      }

      // Possibly a wrapped multi-line TOC entry whose dots + pageNum are on the next line
      if (line.length >= 3 && line.length <= 160 && !/^\(\d+\)/.test(line)) {
        pendingLine = pendingLine ? `${pendingLine} ${line}` : line;
      } else {
        pendingLine = '';
      }
    }
    pendingLine = '';
  }

  return { rawEntries, minTocPage };
}

function estimatePageOffset(entries, pages) {
  if (entries.length < 2) return 0;
  const sample = entries.filter((e) => e.level === 1).slice(0, 6);
  const candidates = sample.length >= 2 ? sample : entries.slice(0, 8);
  const offsetVotes = new Map();

  for (const entry of candidates) {
    const targetNorm = normForMatch(entry.title).slice(0, 28);
    if (targetNorm.length < 4) continue;
    const keyWords = targetNorm.split(' ').filter((w) => w.length >= 3).slice(0, 3);
    if (keyWords.length === 0) continue;

    // Check offset 0 first, then -3..+25
    const checkOffsets = [0];
    for (let o = 1; o <= 25; o++) checkOffsets.push(o);
    for (let o = -1; o >= -3; o--) checkOffsets.push(o);

    for (const offset of checkOffsets) {
      const pdfPage = entry.startPage + offset;
      if (pdfPage < 1 || pdfPage > pages.length) continue;
      const pText = normForMatch(pages[pdfPage - 1]?.text || '');
      if (!pText) continue;
      if (pText.includes(targetNorm) || keyWords.every((w) => pText.includes(w))) {
        offsetVotes.set(offset, (offsetVotes.get(offset) || 0) + 1);
        break;
      }
    }
  }

  let bestOffset = 0;
  let bestCount = 0;
  for (const [offset, count] of offsetVotes.entries()) {
    if (count > bestCount || (count === bestCount && Math.abs(offset) < Math.abs(bestOffset))) {
      bestOffset = offset;
      bestCount = count;
    }
  }

  // Only apply non-zero offset when at least 2 entries agree
  if (bestOffset !== 0 && bestCount < 2) return 0;
  return bestOffset;
}

// Fallback Strategy B: Scan headings directly inside transcribed pages
function detectFromHeadings(pages) {
  const rawEntries = [];
  const lineFreq = new Map();

  // Count first non-empty lines to filter repeated running headers
  for (const p of pages) {
    if (!p.text) continue;
    const firstLines = p.text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2);
    for (const fl of firstLines) {
      const k = normForMatch(fl).replace(/\d+/g, '#');
      if (k.length >= 3 && k.length <= 90) {
        lineFreq.set(k, (lineFreq.get(k) || 0) + 1);
      }
    }
  }

  for (const p of pages) {
    if (!p.text || isTocPage(p.text)) continue;
    // Exclude footnote area below ---
    const mainBody = p.text.split(/\n-{3,}\n/)[0] || '';
    const lines = mainBody.split('\n').map((l) => l.trim()).filter(Boolean);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length < 3 || line.length > 105) continue;
      // Skip obvious sentence lines ending with period/comma
      if (/[،؛؟!]$/.test(line) || (line.endsWith('.') && line.length > 55)) continue;
      // Skip running headers repeated on 3+ pages
      const k = normForMatch(line).replace(/\d+/g, '#');
      if ((lineFreq.get(k) || 0) >= 3) continue;

      const level = classifyHeadingLevel(line, false);
      if (level === 0) continue;

      // Stop scanning body headings once we reach a back-of-book TOC header
      // so stacked-column web-scraped fihris pages never create duplicate entries.
      const norm = normForMatch(line);
      if (
        p.page > pages.length * 0.6 &&
        /^(فهرس\s+(الموضوعات|المحتويات|الكتاب)|المحتويات)$/.test(norm)
      ) {
        rawEntries.push({
          title: cleanDisplayTitle(line),
          startPage: p.page,
          level: 1,
        });
        return rawEntries;
      }

      // Combine with next short line if this line is just "المقدمة الثانية" or "الباب الأول"
      let title = line;
      const isBareHeader =
        /^(ال)?(باب|فصل|مبحث|مطلب|فرع|مساله|مسألة|مقدمه|مقدمة|السبب)(\s+[\u0621-\u064A]+){0,2}$/.test(norm);
      if (isBareHeader && i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (
          nextLine.length >= 3 &&
          nextLine.length <= 85 &&
          !/[،؛\.]$/.test(nextLine) &&
          classifyHeadingLevel(nextLine, false) === 0
        ) {
          title = `${line}: ${nextLine}`;
          i++;
        }
      }

      // Avoid consecutive duplicate heading on same page
      const prev = rawEntries[rawEntries.length - 1];
      if (prev && prev.startPage === p.page && normForMatch(prev.title) === normForMatch(title)) {
        continue;
      }

      rawEntries.push({
        title: cleanDisplayTitle(title),
        startPage: p.page,
        level,
      });
    }
  }

  return rawEntries;
}

// Fallback Strategy C: Extract embedded PDF bookmarks / outline via pdfjs-dist
async function detectFromPdfOutline(bookId) {
  const pdfPath = getBookPdfPath(bookId);
  if (!fs.existsSync(pdfPath)) return [];

  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const doc = await pdfjsLib.getDocument({
    data,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
    disableFontFace: true,
    useSystemFonts: true,
  }).promise;

  try {
    const outline = await doc.getOutline();
    if (!outline || outline.length === 0) return [];

    const results = [];
    async function walk(items, depth) {
      for (const item of items) {
        let pageNum = 1;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') {
            dest = await doc.getDestination(dest);
          }
          if (Array.isArray(dest) && dest[0]) {
            const pageIdx = await doc.getPageIndex(dest[0]);
            pageNum = pageIdx + 1;
          }
        } catch {
          pageNum = results.length ? results[results.length - 1].startPage : 1;
        }
        results.push({
          title: (item.title || '').trim(),
          startPage: pageNum,
          level: depth === 0 ? 1 : 2,
        });
        if (item.items && item.items.length > 0) {
          await walk(item.items, Math.min(1, depth + 1));
        }
      }
    }

    await walk(outline, 0);
    return results;
  } finally {
    await doc.destroy();
  }
}

export function getBookToc(bookId) {
  const tocPath = getBookTocPath(bookId);
  if (!fs.existsSync(tocPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(tocPath, 'utf8'));
  } catch {
    return null;
  }
}

export function saveBookToc(bookId, payload) {
  const meta = getBookMeta(bookId);
  if (!meta) throw new Error('Buku tidak ditemukan.');
  const items = normalizeTocEntries(payload.items || [], meta.totalPages);
  const data = {
    source: payload.source || 'manual',
    pageOffset: Number(payload.pageOffset) || 0,
    updatedAt: new Date().toISOString(),
    items,
  };
  atomicWriteJson(getBookTocPath(bookId), data);
  return data;
}

export async function detectBookToc(bookId, { mode = 'auto' } = {}) {
  const meta = getBookMeta(bookId);
  if (!meta) throw new Error('Buku tidak ditemukan.');
  const pages = getPagesRange(bookId, 1, meta.totalPages, meta.totalPages);

  let chosenSource = 'none';
  let pageOffset = 0;
  let rawEntries = [];
  let contentEndPage = meta.totalPages;

  // 1. Try PDF Outline if requested or auto (when embedded)
  if (mode === 'pdf_outline' || mode === 'auto') {
    try {
      const outlineEntries = await detectFromPdfOutline(bookId);
      if (outlineEntries.length >= 2) {
        rawEntries = outlineEntries;
        chosenSource = 'pdf_outline';
      }
    } catch {
      // ignore outline errors and fall through
    }
  }

  // 2. Try Fihris (Table of Contents) pages
  if ((mode === 'fihris' || (mode === 'auto' && rawEntries.length === 0))) {
    const cluster = findTocPageCluster(pages);
    if (cluster.length > 0) {
      const { rawEntries: fihrisEntries, minTocPage } = parseFihrisCluster(pages, cluster);
      if (fihrisEntries.length >= 2) {
        pageOffset = estimatePageOffset(fihrisEntries, pages);
        rawEntries = fihrisEntries.map((e) => ({
          ...e,
          startPage: Math.max(1, Math.min(meta.totalPages, e.startPage + pageOffset)),
        }));
        chosenSource = 'fihris';
        // If TOC is at the back of the book, don't let the last chapter swallow the TOC pages
        if (minTocPage > meta.totalPages * 0.5) {
          contentEndPage = Math.max(1, minTocPage - 1);
        }
      }
    }
  }

  // 3. Fallback to heading scanning in page text
  if (mode === 'headings' || (mode === 'auto' && rawEntries.length === 0)) {
    const headingEntries = detectFromHeadings(pages);
    if (headingEntries.length > 0) {
      rawEntries = headingEntries;
      chosenSource = 'headings';
    }
  }

  // Ensure items are sorted by startPage if from fihris/headings?
  // Fihris is already in logical order; sort only if grossly out of order.
  const items = normalizeTocEntries(rawEntries, contentEndPage);

  // If contentEndPage < totalPages, make sure items strictly inside TOC aren't truncated weirdly
  const saved = {
    source: chosenSource,
    pageOffset,
    detectedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items,
  };
  atomicWriteJson(getBookTocPath(bookId), saved);
  return saved;
}

// Build combined text for a Bab or Sub Bab
export function extractSectionContent(bookId, item, totalPages, options = {}) {
  const { includeHeaders = true, format = 'txt' } = options;
  const pages = getPagesRange(bookId, item.startPage, item.endPage, totalPages);
  const parts = [];

  if (includeHeaders) {
    if (format === 'md') {
      parts.push(`${item.level === 1 ? '#' : '##'} ${item.title}\n`);
    } else {
      const label = item.level === 1 ? 'باب / فصل' : 'فرع / مطلب';
      parts.push(`==============================\n${item.title}\n(${label} • صفحة ${item.startPage}–${item.endPage})\n==============================`);
    }
  }

  let completedCount = 0;
  for (const p of pages) {
    if (p.text && p.text.trim()) {
      completedCount++;
      if (includeHeaders) {
        if (format === 'md') {
          parts.push(`### صفحة ${p.page}\n\n${p.text}`);
        } else {
          parts.push(`---------- صفحة ${p.page} ----------\n\n${p.text}`);
        }
      } else {
        parts.push(p.text);
      }
    }
  }

  const text = parts.join('\n\n');
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  return {
    item,
    pages,
    text,
    stats: {
      totalPages: pages.length,
      completedPages: completedCount,
      words,
      chars: text.length,
    },
  };
}

// Build combined text for multiple selected Bab / Sub Bab items (deduplicating overlapping pages)
export function extractMultiSectionContent(bookId, items, totalPages, options = {}) {
  const { includeHeaders = true, format = 'txt' } = options;
  const sortedItems = [...(items || [])].sort(
    (a, b) => a.startPage - b.startPage || a.level - b.level
  );

  const seenPages = new Set();
  const parts = [];
  let totalPageCount = 0;
  let completedCount = 0;

  for (const item of sortedItems) {
    const pages = getPagesRange(bookId, item.startPage, item.endPage, totalPages);
    const uniquePages = pages.filter((p) => {
      if (seenPages.has(p.page)) return false;
      seenPages.add(p.page);
      return true;
    });
    if (uniquePages.length === 0) continue;

    totalPageCount += uniquePages.length;

    if (includeHeaders) {
      if (format === 'md') {
        parts.push(`${item.level === 1 ? '#' : '##'} ${item.title}\n`);
      } else {
        const label = item.level === 1 ? 'باب / فصل' : 'فرع / مطلب';
        parts.push(
          `==============================\n${item.title}\n(${label} • صفحة ${item.startPage}–${item.endPage})\n==============================`
        );
      }
    }

    for (const p of uniquePages) {
      if (p.text && p.text.trim()) {
        completedCount++;
        if (includeHeaders) {
          if (format === 'md') {
            parts.push(`### صفحة ${p.page}\n\n${p.text}`);
          } else {
            parts.push(`---------- صفحة ${p.page} ----------\n\n${p.text}`);
          }
        } else {
          parts.push(p.text);
        }
      }
    }
  }

  const text = parts.join('\n\n');
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  return {
    items: sortedItems,
    text,
    stats: {
      selectedCount: sortedItems.length,
      totalPages: totalPageCount,
      completedPages: completedCount,
      words,
      chars: text.length,
    },
  };
}

export function buildSafeFilename(bookTitle, sectionTitle, ext = 'txt') {
  const clean = (s) =>
    String(s || '')
      .replace(/[^\w\u0600-\u06FF\s-]+/g, '')
      .trim()
      .replace(/\s+/g, '_');
  const b = clean(bookTitle).slice(0, 32) || 'kitab';
  const sec = clean(sectionTitle).slice(0, 48) || 'bab';
  return `${b}_${sec}.${ext}`;
}

// Compute next multi-select state with parent-child bab/sub-bab cascade
export function applyTocSelectionCascade(items, selectedIds, targetId, checked) {
  const next = new Set(selectedIds);
  const byId = new Map((items || []).map((x) => [x.id, x]));
  const target = byId.get(targetId);
  if (!target) return next;

  if (target.level === 1) {
    if (checked) next.add(target.id);
    else next.delete(target.id);
    for (const item of items) {
      if (item.parentId === target.id) {
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
    }
  } else {
    if (checked) next.add(target.id);
    else next.delete(target.id);

    if (target.parentId) {
      if (!checked) {
        next.delete(target.parentId);
      } else {
        const siblings = items.filter((x) => x.parentId === target.parentId);
        if (siblings.length > 0 && siblings.every((s) => next.has(s.id))) {
          next.add(target.parentId);
        }
      }
    }
  }
  return next;
}
