import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ROOT_DIR } from './config.js';
import { getBookPdfPath, getPageImagePath } from './store.js';

// Cache loaded PDF documents per bookId to avoid re-parsing a 500-page PDF on every page render.
// Use a simple LRU limit so memory stays bounded.
const MAX_OPEN_DOCS = 3;
const docCache = new Map();
const docLoadingPromises = new Map();
const renderQueues = new Map();

function enqueueRender(bookId, task) {
  const prev = renderQueues.get(bookId) || Promise.resolve();
  const next = prev.then(task, task);
  renderQueues.set(bookId, next.catch(() => {}));
  return next;
}

function getPdfJsAssetUrls() {
  const pdfjsDir = path.join(ROOT_DIR, 'node_modules', 'pdfjs-dist');
  const cMapDir = path.join(pdfjsDir, 'cmaps');
  const fontDir = path.join(pdfjsDir, 'standard_fonts');
  return {
    cMapUrl: fs.existsSync(cMapDir) ? pathToFileURL(cMapDir + path.sep).href : undefined,
    cMapPacked: true,
    standardFontDataUrl: fs.existsSync(fontDir) ? pathToFileURL(fontDir + path.sep).href : undefined,
  };
}

class NodeCanvasFactory {
  create(width, height) {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    return { canvas, context };
  }
  reset(canvasAndContext, width, height) {
    canvasAndContext.canvas.width = width;
    canvasAndContext.canvas.height = height;
  }
  destroy(canvasAndContext) {
    canvasAndContext.canvas.width = 0;
    canvasAndContext.canvas.height = 0;
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }
}

async function openPdfDocumentFromPath(pdfPath) {
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const assets = getPdfJsAssetUrls();
  const loadingTask = pdfjsLib.getDocument({
    data,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
    useSystemFonts: true,
    ...assets,
  });
  return loadingTask.promise;
}

export async function getPdfPageCount(pdfPath) {
  const doc = await openPdfDocumentFromPath(pdfPath);
  const count = doc.numPages;
  await doc.destroy();
  return count;
}

async function getCachedDoc(bookId) {
  if (docCache.has(bookId)) {
    const entry = docCache.get(bookId);
    // refresh LRU order
    docCache.delete(bookId);
    docCache.set(bookId, entry);
    return entry.doc;
  }

  if (docLoadingPromises.has(bookId)) {
    return docLoadingPromises.get(bookId);
  }

  const pdfPath = getBookPdfPath(bookId);
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`File PDF tidak ditemukan untuk buku ${bookId}`);
  }
  const loadPromise = (async () => {
    const doc = await openPdfDocumentFromPath(pdfPath);
    docCache.set(bookId, { doc });

    while (docCache.size > MAX_OPEN_DOCS) {
      const oldestKey = docCache.keys().next().value;
      const oldest = docCache.get(oldestKey);
      docCache.delete(oldestKey);
      try {
        await oldest.doc.destroy();
      } catch {
        // ignore destroy errors
      }
    }
    return doc;
  })();

  docLoadingPromises.set(bookId, loadPromise);
  try {
    return await loadPromise;
  } finally {
    docLoadingPromises.delete(bookId);
  }
}

export async function releaseCachedDoc(bookId) {
  if (!docCache.has(bookId)) return;
  const entry = docCache.get(bookId);
  docCache.delete(bookId);
  try {
    await entry.doc.destroy();
  } catch {
    // ignore
  }
}

/**
 * Renders a PDF page to a PNG Buffer and caches it on disk inside the book's images/ folder.
 * If the cached PNG already exists (and force is false), returns it immediately.
 */
export async function renderPageToPng(bookId, pageNum, { scale = 2.0, force = false } = {}) {
  const imgPath = getPageImagePath(bookId, pageNum);
  if (!force && fs.existsSync(imgPath)) {
    return { buffer: fs.readFileSync(imgPath), path: imgPath, cached: true };
  }

  return enqueueRender(bookId, async () => {
    if (!force && fs.existsSync(imgPath)) {
      return { buffer: fs.readFileSync(imgPath), path: imgPath, cached: true };
    }

    const doc = await getCachedDoc(bookId);
    if (pageNum < 1 || pageNum > doc.numPages) {
      throw new Error(`Nomor halaman ${pageNum} di luar rentang (1-${doc.numPages})`);
    }

    const page = await doc.getPage(pageNum);
    const viewport = page.getViewport({ scale });
    const canvasFactory = new NodeCanvasFactory();
    const canvasAndContext = canvasFactory.create(
      Math.ceil(viewport.width),
      Math.ceil(viewport.height)
    );

    // Fill white background so transparent PDFs render cleanly for OCR
    canvasAndContext.context.fillStyle = '#ffffff';
    canvasAndContext.context.fillRect(
      0,
      0,
      canvasAndContext.canvas.width,
      canvasAndContext.canvas.height
    );

    await page.render({
      canvasContext: canvasAndContext.context,
      viewport,
      canvasFactory,
      background: 'white',
    }).promise;

    const buffer = canvasAndContext.canvas.toBuffer('image/png');
    fs.mkdirSync(path.dirname(imgPath), { recursive: true });
    fs.writeFileSync(imgPath, buffer);

    page.cleanup();
    canvasFactory.destroy(canvasAndContext);

    return { buffer, path: imgPath, cached: false };
  });
}
