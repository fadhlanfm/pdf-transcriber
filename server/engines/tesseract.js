import { createScheduler, createWorker } from 'tesseract.js';
import { TESSDATA_DIR, ensureDirs } from '../config.js';

let scheduler = null;
let currentLang = null;
let currentWorkerCount = 0;
let initPromise = null;

async function ensureScheduler({ lang = 'ara', workerCount = 2 }) {
  ensureDirs();
  const desiredWorkers = Math.max(1, Math.min(4, Number(workerCount) || 2));

  if (scheduler && currentLang === lang && currentWorkerCount >= desiredWorkers) {
    return scheduler;
  }

  if (initPromise) {
    await initPromise;
    if (scheduler && currentLang === lang && currentWorkerCount >= desiredWorkers) {
      return scheduler;
    }
  }

  initPromise = (async () => {
    if (scheduler && currentLang !== lang) {
      await scheduler.terminate();
      scheduler = null;
      currentWorkerCount = 0;
    }
    if (!scheduler) {
      scheduler = createScheduler();
      currentLang = lang;
    }

    while (currentWorkerCount < desiredWorkers) {
      const worker = await createWorker(lang, 1, {
        cachePath: TESSDATA_DIR,
        logger: () => {},
      });
      await worker.setParameters({
        preserve_interword_spaces: '1',
      });
      scheduler.addWorker(worker);
      currentWorkerCount++;
    }

    return scheduler;
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

export async function transcribeWithTesseract({ imageBuffer, settings, workerCount = 2, signal }) {
  if (signal?.aborted) {
    throw new Error('Dibatalkan');
  }
  const lang = settings.tesseract?.lang || 'ara';
  const sched = await ensureScheduler({ lang, workerCount });

  if (signal?.aborted) {
    throw new Error('Dibatalkan');
  }

  const result = await sched.addJob('recognize', imageBuffer);
  const text = (result?.data?.text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    text,
    engine: 'tesseract',
    model: `tesseract-${lang}`,
  };
}

export async function terminateTesseractPool() {
  if (!scheduler) return;
  const s = scheduler;
  scheduler = null;
  currentLang = null;
  currentWorkerCount = 0;
  await s.terminate();
}
