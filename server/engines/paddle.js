/**
 * PaddleOCR local adapter (classical CPU Arabic OCR).
 * Calls the local FastAPI server at http://127.0.0.1:8001/ocr.
 * Much faster than Qari-OCR on CPU-only machines.
 */
export async function transcribeWithPaddle({ imageBuffer, settings, signal, onProgress }) {
  const baseUrl = (settings.paddle?.baseUrl || 'http://127.0.0.1:8001').replace(/\/+$/, '');
  const endpoint = `${baseUrl}/ocr`;
  const dataUrl = `data:image/png;base64,${imageBuffer.toString('base64')}`;
  const requestTimeoutMs = 120000;

  const attemptController = new AbortController();
  const onParentAbort = () => attemptController.abort(signal?.reason);
  if (signal?.aborted) throw new Error('Dibatalkan');
  signal?.addEventListener('abort', onParentAbort, { once: true });
  const timeoutId = setTimeout(() => attemptController.abort(new Error('Timeout')), requestTimeoutMs);

  const startedAt = Date.now();
  onProgress?.({
    stage: 'api_request',
    level: 'info',
    human: `Mengirim gambar ke PaddleOCR lokal (${baseUrl})...`,
    tech: `POST ${endpoint} (bytes=${imageBuffer.length}, timeout=${requestTimeoutMs}ms)`,
  });

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: dataUrl }),
      signal: attemptController.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const rawSnippet = (errText || `HTTP ${res.status}`).slice(0, 600);
      onProgress?.({
        stage: 'api_error',
        level: 'error',
        human: `Gagal dari server PaddleOCR lokal (HTTP ${res.status}).`,
        tech: `HTTP ${res.status} (${Date.now() - startedAt}ms) | response=${rawSnippet}`,
      });
      throw new Error(`PaddleOCR HTTP ${res.status}: ${rawSnippet.slice(0, 200)}`);
    }

    const data = await res.json();
    const text = String(data?.text || '').trim();
    onProgress?.({
      stage: 'api_success',
      level: 'success',
      human: `PaddleOCR selesai (${((Date.now() - startedAt) / 1000).toFixed(1)} dtk, ${text.length} karakter).`,
      tech: `HTTP 200 (${Date.now() - startedAt}ms) | lines=${data?.lines ?? '?'} | chars=${text.length}`,
    });

    return {
      text,
      engine: 'paddle',
      model: 'paddleocr-ar',
    };
  } catch (err) {
    if (signal?.aborted) throw new Error('Dibatalkan');
    const isRefused =
      err?.cause?.code === 'ECONNREFUSED' ||
      String(err?.message || '').includes('ECONNREFUSED') ||
      String(err?.message || '').includes('fetch failed');
    const humanMsg = isRefused
      ? `Server PaddleOCR lokal belum berjalan di ${baseUrl}. Jalankan paddle\\start-paddle.bat terlebih dahulu.`
      : `PaddleOCR gagal: ${err.message}`;
    onProgress?.({
      stage: 'api_error',
      level: 'error',
      human: humanMsg,
      tech: `${err.name || 'Error'}: ${err.message} (${Date.now() - startedAt}ms)`,
    });
    throw new Error(humanMsg);
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
