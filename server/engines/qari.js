import { cleanOutputText } from './openai.js';

/**
 * Qari-OCR adapter (Qwen2-VL fine-tuned for Arabic & harakat).
 * Calls a local OpenAI-compatible Vision endpoint (e.g. vLLM, llama.cpp, Ollama, or FastAPI wrapper).
 * Optimal when run locally with a GPU (NVIDIA CUDA >= 8 GB VRAM).
 */
export async function transcribeWithQari({ imageBuffer, settings, prompt, signal, onProgress }) {
  const baseUrl = (settings.qari?.baseUrl || 'http://127.0.0.1:8000/v1').replace(/\/+$/, '');
  const model = settings.qari?.model || 'NAMAA-Space/Qari-OCR-0.2.2.1-VL-2B-Instruct';
  const apiKey = settings.qari?.apiKey || 'local';
  const endpoint = `${baseUrl}/chat/completions`;
  const dataUrl = `data:image/png;base64,${imageBuffer.toString('base64')}`;
  const requestTimeoutMs = 120000;

  const body = {
    model,
    temperature: 0,
    max_tokens: 4096,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          {
            type: 'image_url',
            image_url: { url: dataUrl },
          },
        ],
      },
    ],
  };

  const attemptController = new AbortController();
  const onParentAbort = () => attemptController.abort(signal?.reason);
  if (signal?.aborted) throw new Error('Dibatalkan');
  signal?.addEventListener('abort', onParentAbort, { once: true });
  const timeoutId = setTimeout(() => attemptController.abort(new Error('Timeout')), requestTimeoutMs);

  const startedAt = Date.now();
  onProgress?.({
    stage: 'api_request',
    level: 'info',
    human: `Mengirim gambar ke Qari-OCR lokal (${baseUrl})...`,
    tech: `POST ${endpoint} (model=${model}, bytes=${imageBuffer.length}, timeout=${requestTimeoutMs}ms)`,
  });

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: attemptController.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const rawSnippet = (errText || `HTTP ${res.status}`).slice(0, 600);
      onProgress?.({
        stage: 'api_error',
        level: 'error',
        human: `Gagal dari server Qari-OCR lokal (HTTP ${res.status}).`,
        tech: `HTTP ${res.status} (${Date.now() - startedAt}ms) | response=${rawSnippet}`,
      });
      throw new Error(`Qari-OCR HTTP ${res.status}: ${rawSnippet.slice(0, 200)}`);
    }

    const data = await res.json();
    const text = cleanOutputText(data?.choices?.[0]?.message?.content || '');
    onProgress?.({
      stage: 'api_success',
      level: 'success',
      human: `Qari-OCR selesai (${((Date.now() - startedAt) / 1000).toFixed(1)} dtk, ${text.length} karakter).`,
      tech: `HTTP 200 (${Date.now() - startedAt}ms) | chars=${text.length}`,
    });

    return {
      text,
      engine: 'qari',
      model,
    };
  } catch (err) {
    if (signal?.aborted) throw new Error('Dibatalkan');
    const isRefused =
      err?.cause?.code === 'ECONNREFUSED' ||
      String(err?.message || '').includes('ECONNREFUSED') ||
      String(err?.message || '').includes('fetch failed');
    const humanMsg = isRefused
      ? `Server Qari-OCR lokal belum berjalan di ${baseUrl}. Opsi ini optimal dijalankan di lokal (disarankan GPU NVIDIA ≥ 8 GB VRAM).`
      : `Qari-OCR gagal: ${err.message}`;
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
