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
  if (out.startsWith('```')) {
    out = out.replace(/^```[a-zA-Z]*\r?\n?/, '').replace(/\r?\n?```$/, '').trim();
  }
  return out;
}

export async function transcribeWithOpenAI({ imageBuffer, settings, prompt, signal }) {
  const { apiKey, model, baseUrl } = settings.openai;
  if (!apiKey) {
    throw new Error('API Key OpenAI belum diisi. Buka Pengaturan (ikon gerigi) untuk mengisi API Key.');
  }

  const endpoint = `${baseUrl}/chat/completions`;
  const dataUrl = `data:image/png;base64,${imageBuffer.toString('base64')}`;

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
            image_url: {
              url: dataUrl,
              detail: 'high',
            },
          },
        ],
      },
    ],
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
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: attemptController.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        let message = `OpenAI HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(errText);
          if (parsed?.error?.message) message = `OpenAI: ${parsed.error.message}`;
        } catch {
          if (errText) message = `OpenAI HTTP ${res.status}: ${errText.slice(0, 200)}`;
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
      const text = data?.choices?.[0]?.message?.content || '';

      return {
        text: cleanOutputText(text),
        engine: 'openai',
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

  throw lastError || new Error('Gagal memanggil OpenAI API');
}
