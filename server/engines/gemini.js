function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Dibatalkan'));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('Dibatalkan'));
      },
      { once: true }
    );
  });
}

export function cleanOutputText(text) {
  let out = (text || '').trim();
  // Strip accidental markdown code fences if the model wrapped the output
  if (out.startsWith('```')) {
    out = out.replace(/^```[a-zA-Z]*\r?\n?/, '').replace(/\r?\n?```$/, '').trim();
  }
  return out;
}

export async function transcribeWithGemini({ imageBuffer, settings, prompt, signal }) {
  const { apiKey, model, baseUrl } = settings.gemini;
  if (!apiKey) {
    throw new Error('API Key Gemini belum diisi. Buka Pengaturan (ikon gerigi) untuk mengisi API Key.');
  }

  const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [
      {
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: 'image/png',
              data: imageBuffer.toString('base64'),
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.0,
      topP: 0.9,
      maxOutputTokens: 8192,
    },
  };

  const maxAttempts = 4;
  const requestTimeoutMs = 45000;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptController = new AbortController();
    const onParentAbort = () => attemptController.abort(signal?.reason);
    if (signal?.aborted) throw new Error('Dibatalkan');
    signal?.addEventListener('abort', onParentAbort, { once: true });
    const timeoutId = setTimeout(() => attemptController.abort(new Error('Timeout')), requestTimeoutMs);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: attemptController.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        let message = `Gemini HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(errText);
          if (parsed?.error?.message) message = `Gemini: ${parsed.error.message}`;
        } catch {
          if (errText) message = `Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`;
        }
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          const backoff = Math.min(20000, 1500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 500);
          lastError = new Error(message);
          await sleep(backoff, signal);
          continue;
        }
        throw new Error(message);
      }

      const data = await res.json();
      const candidate = data?.candidates?.[0];
      const parts = candidate?.content?.parts || [];
      const text = parts.map((p) => p.text || '').join('').trim();

      if (!text && candidate?.finishReason && candidate.finishReason !== 'STOP') {
        throw new Error(`Gemini berhenti dengan alasan: ${candidate.finishReason}`);
      }

      return {
        text: cleanOutputText(text),
        engine: 'gemini',
        model,
      };
    } catch (err) {
      if (signal?.aborted || err.name === 'AbortError') {
        throw new Error('Dibatalkan');
      }
      lastError = err;
      if (attempt < maxAttempts && !String(err.message).includes('API Key')) {
        const backoff = Math.min(15000, 1200 * 2 ** (attempt - 1));
        await sleep(backoff, signal);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  throw lastError || new Error('Gagal memanggil Gemini API');
}
