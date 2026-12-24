import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const BOOKS_DIR = path.join(DATA_DIR, 'books');
export const TESSDATA_DIR = path.join(DATA_DIR, 'tessdata');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

export const DEFAULT_ARABIC_PROMPT = `أنت ناسخ نصوص عربية محترف ودقيق للغاية.
مهمتك هي نسخ (تفريغ) جميع النصوص العربية الظاهرة في صورة صفحة الكتاب هذه حرفياً وبأعلى دقة ممكنة.

قواعد النسخ الصارمة:
1. انسخ النص كما هو في الصورة تماماً دون تلخيص أو إضافة أو تعديل أو شرح.
2. حافظ على ترتيب الفقرات والعناوين والسطور المنفصلة والفواصل وعلامات الترقيم.
3. إذا وُجدت حركات أو تشكيل (فتحة، ضمة، كسرة، شدة، تنوين...) في المصدر فانسخها بدقة؛ ولا تخترع تشكيلاً غير موجود.
4. حافظ على علامات الاقتباس والأرقام (الهندية أو العربية كما في الأصل) والآيات أو الأقواس.
5. إذا وُجدت هوامش سفلية (حواشٍ)، ضعها في نهاية الصفحة بعد سطر فاصل: ---
6. تجاهل زخارف الصفحات أو الفواصل الفنية. احتفظ برقم الصفحة فقط إذا كان جزءاً مهماً أو تجاهله إن كان مجرد ترويسة/تذييل مكرر.
7. أخرج النص المنسوخ فقط بدون أي مقدمات أو تعليقات أو علامات Markdown مثل \`\`\`.`;

export const DEFAULT_SETTINGS = {
  defaultEngine: 'gemini', // 'gemini' | 'openai' | 'tesseract'
  gemini: {
    apiKey: '',
    model: 'gemini-3.5-flash-lite',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  openai: {
    apiKey: '',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
  },
  tesseract: {
    lang: 'ara',
    preserveInterwordSpaces: '1',
  },
  qari: {
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'NAMAA-Space/Qari-OCR-v0.3-VL-2B-Instruct',
    apiKey: '',
  },
  paddle: {
    baseUrl: 'http://127.0.0.1:8001',
    lang: 'ar',
  },
  prompt: DEFAULT_ARABIC_PROMPT,
};

export function ensureDirs() {
  for (const dir of [DATA_DIR, BOOKS_DIR, TESSDATA_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function loadSettings() {
  ensureDirs();
  let raw = {};
  if (fs.existsSync(SETTINGS_FILE)) {
    try {
      raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    } catch {
      raw = {};
    }
  }
  return {
    defaultEngine: raw.defaultEngine || process.env.DEFAULT_ENGINE || DEFAULT_SETTINGS.defaultEngine,
    gemini: {
      ...DEFAULT_SETTINGS.gemini,
      ...(raw.gemini || {}),
      apiKey: raw.gemini?.apiKey || process.env.GEMINI_API_KEY || '',
    },
    openai: {
      ...DEFAULT_SETTINGS.openai,
      ...(raw.openai || {}),
      apiKey: raw.openai?.apiKey || process.env.OPENAI_API_KEY || '',
    },
    tesseract: { ...DEFAULT_SETTINGS.tesseract, ...(raw.tesseract || {}) },
    qari: {
      ...DEFAULT_SETTINGS.qari,
      ...(raw.qari || {}),
      baseUrl: raw.qari?.baseUrl || process.env.QARI_BASE_URL || DEFAULT_SETTINGS.qari.baseUrl,
    },
    paddle: {
      ...DEFAULT_SETTINGS.paddle,
      ...(raw.paddle || {}),
      baseUrl: raw.paddle?.baseUrl || process.env.PADDLE_BASE_URL || DEFAULT_SETTINGS.paddle.baseUrl,
    },
    prompt: raw.prompt || DEFAULT_SETTINGS.prompt,
  };
}

export function saveSettings(partial) {
  ensureDirs();
  const current = loadSettings();
  const next = {
    defaultEngine: partial.defaultEngine || current.defaultEngine,
    gemini: {
      apiKey:
        partial.gemini?.apiKey !== undefined && partial.gemini.apiKey !== '__UNCHANGED__'
          ? partial.gemini.apiKey.trim()
          : current.gemini.apiKey,
      model: partial.gemini?.model?.trim() || current.gemini.model,
      baseUrl: (partial.gemini?.baseUrl?.trim() || current.gemini.baseUrl).replace(/\/+$/, ''),
    },
    openai: {
      apiKey:
        partial.openai?.apiKey !== undefined && partial.openai.apiKey !== '__UNCHANGED__'
          ? partial.openai.apiKey.trim()
          : current.openai.apiKey,
      model: partial.openai?.model?.trim() || current.openai.model,
      baseUrl: (partial.openai?.baseUrl?.trim() || current.openai.baseUrl).replace(/\/+$/, ''),
    },
    tesseract: {
      lang: partial.tesseract?.lang?.trim() || current.tesseract.lang,
      preserveInterwordSpaces:
        partial.tesseract?.preserveInterwordSpaces ?? current.tesseract.preserveInterwordSpaces,
    },
    qari: {
      baseUrl: (partial.qari?.baseUrl?.trim() || current.qari.baseUrl).replace(/\/+$/, ''),
      model: partial.qari?.model?.trim() || current.qari.model,
      apiKey:
        partial.qari?.apiKey !== undefined && partial.qari.apiKey !== '__UNCHANGED__'
          ? partial.qari.apiKey.trim()
          : current.qari.apiKey,
    },
    paddle: {
      baseUrl: (partial.paddle?.baseUrl?.trim() || current.paddle.baseUrl).replace(/\/+$/, ''),
      lang: partial.paddle?.lang?.trim() || current.paddle.lang,
    },
    prompt: typeof partial.prompt === 'string' && partial.prompt.trim() ? partial.prompt : DEFAULT_SETTINGS.prompt,
  };
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function sanitizeSettingsForClient(settings) {
  return {
    defaultEngine: settings.defaultEngine,
    gemini: {
      hasApiKey: Boolean(settings.gemini.apiKey),
      apiKeyMasked: maskKey(settings.gemini.apiKey),
      model: settings.gemini.model,
      baseUrl: settings.gemini.baseUrl,
    },
    openai: {
      hasApiKey: Boolean(settings.openai.apiKey),
      apiKeyMasked: maskKey(settings.openai.apiKey),
      model: settings.openai.model,
      baseUrl: settings.openai.baseUrl,
    },
    tesseract: { ...settings.tesseract },
    qari: {
      baseUrl: settings.qari?.baseUrl || DEFAULT_SETTINGS.qari.baseUrl,
      model: settings.qari?.model || DEFAULT_SETTINGS.qari.model,
      hasApiKey: Boolean(settings.qari?.apiKey),
    },
    paddle: {
      baseUrl: settings.paddle?.baseUrl || DEFAULT_SETTINGS.paddle.baseUrl,
      lang: settings.paddle?.lang || DEFAULT_SETTINGS.paddle.lang,
    },
    prompt: settings.prompt,
  };
}

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}
