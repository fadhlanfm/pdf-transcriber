import { loadSettings } from './config.js';
import {
  getBookMeta,
  updateBookMeta,
  getPageData,
  savePageData,
  computeBookStats,
} from './store.js';
import { renderPageToPng } from './pdfRenderer.js';
import { transcribeWithGemini } from './engines/gemini.js';
import { transcribeWithOpenAI } from './engines/openai.js';
import { transcribeWithTesseract } from './engines/tesseract.js';
import { transcribeWithQari } from './engines/qari.js';
import { transcribeWithPaddle } from './engines/paddle.js';

// Active jobs keyed by bookId
const activeJobs = new Map();
// SSE listeners keyed by bookId -> Set of Express response objects
const sseClients = new Map();

export function addSseClient(bookId, res) {
  if (!sseClients.has(bookId)) {
    sseClients.set(bookId, new Set());
  }
  sseClients.get(bookId).add(res);
  res.on('close', () => {
    const set = sseClients.get(bookId);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(bookId);
    }
  });
}

export function emitEvent(bookId, event, data) {
  const clients = sseClients.get(bookId);
  if (!clients || clients.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

export function isBookRunning(bookId) {
  return activeJobs.has(bookId);
}

export function getActiveJobState(bookId) {
  const job = activeJobs.get(bookId);
  if (!job) return null;
  return {
    engine: job.engine,
    workerCount: job.workerCount,
    totalTargetPages: job.totalTargetPages,
    workers: job.workers.map((w) => ({ ...w })),
    logs: job.logs || [],
  };
}

function buildPrompt(settings, keepHarakat) {
  let prompt = settings.prompt;
  if (keepHarakat) {
    prompt += '\nتنبيه إضافي: احرص جداً على نقل جميع الحركات والتشكيل الظاهرة في الصورة بدقة عالية.';
  }
  return prompt;
}

async function runSinglePageEngine({ bookId, pageNum, engine, renderScale, keepHarakat, concurrency, signal, onProgress }) {
  const settings = loadSettings();
  const prompt = buildPrompt(settings, keepHarakat);

  const startedAt = Date.now();
  onProgress?.({
    stage: 'rendering',
    level: 'info',
    human: `Merender halaman ${pageNum} ke gambar PNG...`,
    tech: `renderPageToPng(bookId=${bookId}, page=${pageNum}, scale=${renderScale})`,
  });
  const { buffer, cached } = await renderPageToPng(bookId, pageNum, { scale: renderScale });
  onProgress?.({
    stage: 'rendered',
    level: 'info',
    human: cached
      ? `Gambar halaman ${pageNum} diambil dari cache (${(buffer.length / 1024).toFixed(0)} KB).`
      : `Gambar halaman ${pageNum} siap (${(buffer.length / 1024).toFixed(0)} KB, ${Date.now() - startedAt} ms).`,
    tech: `PNG ready cached=${cached} bytes=${buffer.length} renderMs=${Date.now() - startedAt}`,
  });

  if (signal?.aborted) {
    throw new Error('Dibatalkan');
  }

  let result;
  if (engine === 'gemini') {
    result = await transcribeWithGemini({ imageBuffer: buffer, settings, prompt, signal, onProgress });
  } else if (engine === 'openai') {
    result = await transcribeWithOpenAI({ imageBuffer: buffer, settings, prompt, signal, onProgress });
  } else if (engine === 'tesseract') {
    result = await transcribeWithTesseract({
      imageBuffer: buffer,
      settings,
      workerCount: concurrency,
      signal,
    });
  } else if (engine === 'qari') {
    result = await transcribeWithQari({ imageBuffer: buffer, settings, prompt, signal, onProgress });
  } else if (engine === 'paddle') {
    result = await transcribeWithPaddle({ imageBuffer: buffer, settings, signal, onProgress });
  } else {
    throw new Error(`Engine tidak dikenal: ${engine}`);
  }

  return {
    ...result,
    durationMs: Date.now() - startedAt,
  };
}

function resolveWorkerCount(totalTargetPages, engine, requestedWorkerCount) {
  const req = Number(requestedWorkerCount) || 0;
  if (engine === 'tesseract') {
    const maxLocal = 4;
    if (req > 0) return Math.max(1, Math.min(maxLocal, req, totalTargetPages));
    return Math.max(1, Math.min(maxLocal, totalTargetPages));
  }

  if (engine === 'qari' || engine === 'paddle') {
    return req > 0 ? Math.max(1, Math.min(2, req, totalTargetPages)) : 1;
  }

  // Vision API (Gemini / OpenAI)
  if (req > 0) {
    return Math.max(1, Math.min(20, req, totalTargetPages));
  }

  // Smart auto scaling for optimal speed vs rate-limit stability & accuracy
  if (totalTargetPages <= 5) return totalTargetPages;
  if (totalTargetPages <= 20) return 5;
  if (totalTargetPages <= 100) return 6;
  return 8;
}

/**
 * Splits a sorted list of page numbers into `count` contiguous shards.
 * E.g. 200 pages with 10 workers -> [1..20], [21..40], ..., [181..200].
 */
function splitIntoShards(pages, count) {
  const shards = [];
  const total = pages.length;
  const base = Math.floor(total / count);
  let remainder = total % count;
  let offset = 0;

  for (let i = 0; i < count; i++) {
    const size = base + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    if (size === 0) continue;
    shards.push(pages.slice(offset, offset + size));
    offset += size;
  }
  return shards;
}

/**
 * Starts (or resumes) sharded multi-worker transcription for a book.
 * Divides target pages into N contiguous shards (mesin/agen) that all run
 * simultaneously from start to finish. Each completed page is saved immediately
 * into its own page slot regardless of other engines' progress.
 */
export async function startBookTranscription(bookId, overrideOptions = {}) {
  if (activeJobs.has(bookId)) {
    throw new Error('Proses transkripsi untuk buku ini sudah berjalan.');
  }

  const meta = getBookMeta(bookId);
  if (!meta) {
    throw new Error('Buku tidak ditemukan.');
  }

  const mergedOptions = {
    ...meta.options,
    ...overrideOptions,
  };
  const engine = mergedOptions.engine || 'gemini';
  const batchSize = Math.max(1, Math.min(50, Number(mergedOptions.batchSize) || 10));
  const requestedWorkers = Number(
    overrideOptions.workerCount ?? meta.options.workerCount ?? 0
  );
  const renderScale = Math.max(1.0, Math.min(3.5, Number(mergedOptions.renderScale) || 2.0));
  const startPage = Math.max(1, Math.min(meta.totalPages, Number(mergedOptions.startPage) || 1));
  const endPage = Math.max(startPage, Math.min(meta.totalPages, Number(mergedOptions.endPage) || meta.totalPages));
  const keepHarakat = Boolean(mergedOptions.keepHarakat);
  const mode = overrideOptions.mode || 'resume'; // 'resume' | 'retry_failed' | 'overwrite'

  // Pre-validate API key for cloud engines before launching workers
  const settings = loadSettings();
  if (engine === 'gemini' && !settings.gemini.apiKey) {
    throw new Error('API Key Gemini belum diatur. Buka Pengaturan (ikon gerigi) terlebih dahulu.');
  }
  if (engine === 'openai' && !settings.openai.apiKey) {
    throw new Error('API Key OpenAI belum diatur. Buka Pengaturan (ikon gerigi) terlebih dahulu.');
  }

  // Persist chosen options
  updateBookMeta(bookId, (m) => ({
    ...m,
    options: {
      engine,
      workerCount: requestedWorkers,
      batchSize,
      concurrency: requestedWorkers || 8,
      renderScale,
      startPage,
      endPage,
      keepHarakat,
    },
    status: 'running',
  }));

  // Build target page list
  const targetPages = [];
  for (let p = startPage; p <= endPage; p++) {
    const existing = getPageData(bookId, p);
    if (mode === 'overwrite') {
      targetPages.push(p);
    } else if (mode === 'retry_failed') {
      if (existing.status === 'error') targetPages.push(p);
    } else {
      if (existing.status !== 'done') targetPages.push(p);
    }
  }

  if (targetPages.length === 0) {
    const stats = computeBookStats(bookId, meta.totalPages);
    updateBookMeta(bookId, (m) => ({ ...m, status: 'completed', stats }));
    emitEvent(bookId, 'job_completed', { stats, message: 'Semua halaman dalam rentang sudah selesai.' });
    return { started: false, message: 'Semua halaman dalam rentang sudah selesai.', stats };
  }

  const workerCount = resolveWorkerCount(targetPages.length, engine, requestedWorkers);
  const shards = splitIntoShards(targetPages, workerCount);
  const abortController = new AbortController();

  const workers = shards.map((shard, idx) => ({
    id: idx + 1,
    rangeStart: shard[0],
    rangeEnd: shard[shard.length - 1],
    total: shard.length,
    done: 0,
    failed: 0,
    currentPage: null,
    status: 'running', // running | done | paused
  }));

  const job = {
    abortController,
    paused: false,
    engine,
    workerCount: shards.length,
    totalTargetPages: targetPages.length,
    workers,
    logs: [],
  };
  activeJobs.set(bookId, job);

  const emitLog = (entry) => {
    const item = {
      ts: new Date().toISOString(),
      ...entry,
    };
    job.logs.push(item);
    if (job.logs.length > 100) job.logs.shift();
    emitEvent(bookId, 'activity_log', item);
  };

  const emitWorkersSnapshot = () => {
    emitEvent(bookId, 'workers_update', {
      workerCount: job.workerCount,
      workers: job.workers.map((w) => ({ ...w })),
    });
  };

  // Launch all machines simultaneously
  (async () => {
    emitEvent(bookId, 'job_started', {
      totalTargetPages: targetPages.length,
      workerCount: shards.length,
      engine,
      startPage,
      endPage,
      workers: job.workers.map((w) => ({ ...w })),
    });

    try {
      await Promise.all(
        shards.map(async (shard, idx) => {
          const worker = job.workers[idx];
          for (const pageNum of shard) {
            if (abortController.signal.aborted) {
              worker.status = 'paused';
              worker.currentPage = null;
              emitWorkersSnapshot();
              return;
            }

            worker.currentPage = pageNum;
            savePageData(bookId, pageNum, {
              status: 'processing',
              text: getPageData(bookId, pageNum).text || '',
              engine,
            });
            emitEvent(bookId, 'page_started', {
              page: pageNum,
              workerId: worker.id,
            });
            emitWorkersSnapshot();

            try {
              const result = await runSinglePageEngine({
                bookId,
                pageNum,
                engine,
                renderScale,
                keepHarakat,
                concurrency: job.workerCount,
                signal: abortController.signal,
                onProgress: (ev) => emitLog({ workerId: worker.id, page: pageNum, ...ev }),
              });

              const saved = savePageData(bookId, pageNum, {
                status: 'done',
                text: result.text,
                engine: result.engine,
                model: result.model,
                durationMs: result.durationMs,
                error: null,
                edited: false,
              });
              worker.done++;
              const stats = computeBookStats(bookId, meta.totalPages);
              updateBookMeta(bookId, (m) => ({ ...m, stats }));

              emitEvent(bookId, 'page_done', {
                page: pageNum,
                workerId: worker.id,
                engine: saved.engine,
                model: saved.model,
                durationMs: saved.durationMs,
                charCount: saved.text.length,
                stats,
              });
              emitWorkersSnapshot();
            } catch (err) {
              if (abortController.signal.aborted || err.message === 'Dibatalkan') {
                const prev = getPageData(bookId, pageNum);
                savePageData(bookId, pageNum, {
                  status: prev.text ? 'done' : 'pending',
                  text: prev.text || '',
                  engine: prev.engine,
                  model: prev.model,
                  error: null,
                });
                worker.status = 'paused';
                worker.currentPage = null;
                emitWorkersSnapshot();
                return;
              }

              worker.failed++;
              savePageData(bookId, pageNum, {
                status: 'error',
                text: getPageData(bookId, pageNum).text || '',
                engine,
                error: err.message || String(err),
              });
              const stats = computeBookStats(bookId, meta.totalPages);
              updateBookMeta(bookId, (m) => ({ ...m, stats }));
              emitEvent(bookId, 'page_error', {
                page: pageNum,
                workerId: worker.id,
                error: err.message || String(err),
                stats,
              });
              emitWorkersSnapshot();

              // Auto-pause on systemic errors (offline local server, missing key, quota exhausted)
              const errMsg = String(err.message || '').toLowerCase();
              if (
                errMsg.includes('belum berjalan') ||
                errMsg.includes('econnrefused') ||
                errMsg.includes('api key') ||
                errMsg.includes('exceeded your current quota')
              ) {
                emitLog({
                  workerId: worker.id,
                  page: pageNum,
                  stage: 'auto_pause',
                  level: 'error',
                  human: `Proses dijeda otomatis karena error sistem: ${err.message}`,
                  tech: `Auto-abort triggered on systemic error`,
                });
                abortController.abort();
                worker.status = 'paused';
                worker.currentPage = null;
                emitWorkersSnapshot();
                return;
              }
            }
          }

          worker.status = 'done';
          worker.currentPage = null;
          emitWorkersSnapshot();
        })
      );

      const finalStats = computeBookStats(bookId, meta.totalPages);
      if (abortController.signal.aborted) {
        updateBookMeta(bookId, (m) => ({ ...m, status: 'paused', stats: finalStats }));
        emitEvent(bookId, 'job_paused', { stats: finalStats });
      } else {
        const finalStatus =
          finalStats.failed > 0 && finalStats.completed === 0
            ? 'error'
            : finalStats.pending === 0 && finalStats.failed === 0
            ? 'completed'
            : 'idle';
        updateBookMeta(bookId, (m) => ({ ...m, status: finalStatus, stats: finalStats }));
        emitEvent(bookId, 'job_completed', { stats: finalStats });
      }
    } finally {
      activeJobs.delete(bookId);
    }
  })();

  return {
    started: true,
    totalTargetPages: targetPages.length,
    workerCount: shards.length,
    engine,
    workers: job.workers.map((w) => ({ ...w })),
  };
}

export function pauseBookTranscription(bookId) {
  const job = activeJobs.get(bookId);
  if (job) {
    job.paused = true;
    job.abortController.abort();
    return true;
  }
  // Fallback: clear stale "running"/"processing" state even if job is no longer in memory
  const meta = getBookMeta(bookId);
  if (!meta) return false;
  for (let p = 1; p <= meta.totalPages; p++) {
    const d = getPageData(bookId, p);
    if (d.status === 'processing') {
      savePageData(bookId, p, { ...d, status: d.text ? 'done' : 'pending', error: null });
    }
  }
  const stats = computeBookStats(bookId, meta.totalPages);
  updateBookMeta(bookId, (m) => ({ ...m, status: 'paused', stats }));
  emitEvent(bookId, 'job_paused', { stats });
  return true;
}

export async function transcribeSinglePage(bookId, pageNum, options = {}) {
  const meta = getBookMeta(bookId);
  if (!meta) throw new Error('Buku tidak ditemukan.');
  if (pageNum < 1 || pageNum > meta.totalPages) {
    throw new Error(`Nomor halaman tidak valid (1-${meta.totalPages}).`);
  }

  const engine = options.engine || meta.options.engine || 'gemini';
  const renderScale = Number(options.renderScale) || meta.options.renderScale || 2.0;
  const keepHarakat =
    options.keepHarakat !== undefined ? Boolean(options.keepHarakat) : Boolean(meta.options.keepHarakat);

  savePageData(bookId, pageNum, {
    status: 'processing',
    text: getPageData(bookId, pageNum).text || '',
    engine,
  });
  emitEvent(bookId, 'page_started', { page: pageNum, single: true });

  try {
    const result = await runSinglePageEngine({
      bookId,
      pageNum,
      engine,
      renderScale,
      keepHarakat,
      concurrency: 1,
    });
    const saved = savePageData(bookId, pageNum, {
      status: 'done',
      text: result.text,
      engine: result.engine,
      model: result.model,
      durationMs: result.durationMs,
      error: null,
      edited: false,
    });
    const stats = computeBookStats(bookId, meta.totalPages);
    updateBookMeta(bookId, (m) => ({ ...m, stats }));
    emitEvent(bookId, 'page_done', {
      page: pageNum,
      engine: saved.engine,
      model: saved.model,
      durationMs: saved.durationMs,
      charCount: saved.text.length,
      stats,
    });
    return saved;
  } catch (err) {
    savePageData(bookId, pageNum, {
      status: 'error',
      text: getPageData(bookId, pageNum).text || '',
      engine,
      error: err.message || String(err),
    });
    const stats = computeBookStats(bookId, meta.totalPages);
    updateBookMeta(bookId, (m) => ({ ...m, stats }));
    emitEvent(bookId, 'page_error', { page: pageNum, error: err.message || String(err), stats });
    throw err;
  }
}
