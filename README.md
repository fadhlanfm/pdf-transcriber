# Maktabah — Pentranskrip PDF Bahasa Arab

Aplikasi web lokal berbasis **Node.js** untuk mentranskrip PDF bahasa Arab (termasuk ratusan halaman) dengan akurasi tinggi, diproses secara paralel dalam batch **10 halaman**, serta dilengkapi tampilan web pembaca buku RTL yang nyaman untuk dibaca dan disalin.

## Fitur Utama

- **Hybrid Engine (bisa pilih langsung di UI):**
  - **Gemini Vision API** (rekomendasi untuk akurasi bahasa Arab & harakat paling tinggi)
  - **OpenAI / OpenAI-Compatible Vision API** (mendukung custom Base URL)
  - **Tesseract OCR Offline (`ara`)** (100% lokal & gratis tanpa API key)
- **Batch Paralel (default 10 halaman/batch):**
  - Atur ukuran batch, jumlah worker paralel, resolusi render (`1.5×`, `2.0×`, `2.5×`), dan rentang halaman.
  - Simpan progres otomatis per halaman di `data/books/<id>/pages/` sehingga bisa **Jeda / Lanjutkan** kapan saja.
  - Retry otomatis (exponential backoff) saat rate limit / error sementara.
- **Tampilan Web Reader RTL:**
  - Fokus membaca teks bahasa Arab penuh (`Amiri` / `Noto Naskh Arabic`), tema **Terang / Kertas Buku (Sepia) / Gelap**, dan ukuran huruf `A-` / `A+`.
  - Toggle **Preview PDF** (side-by-side) hanya saat ingin memverifikasi hasil terhadap scan asli.
  - Mode baca **Per Halaman** atau **Batch (10 Hal)** berurutan.
  - Navigasi cepat melalui sidebar grid yang dikelompokkan per batch 10 halaman.
- **Salin & Export Mudah:**
  - **Salin Halaman** aktif dengan 1 klik.
  - **Salin Rentang...** (misal hal. 1–10, batch ini, atau semua halaman) dengan opsi penanda `صفحة X`.
  - Export ke `.txt` atau `.md`.
- **Edit & Transkrip Ulang per Halaman:**
  - Perbaiki typo langsung di web atau transkrip ulang 1 halaman tertentu dengan engine berbeda.

## Cara Menjalankan

```bash
npm install
npm start
```

Lalu buka browser di:

```
http://localhost:3456
```

## Pengaturan API Key

Klik tombol **Pengaturan** di pojok kanan atas untuk memasukkan:
- **Gemini API Key** (default model `gemini-2.5-flash`, atau ganti ke `gemini-2.5-pro` untuk akurasi maksimal)
- **OpenAI API Key** (default model `gpt-4o-mini` / `gpt-4o`, atau endpoint OpenAI-compatible)
- Atau pilih **Tesseract OCR (Offline)** tanpa perlu API key (saat pertama kali digunakan, `ara.traineddata` akan diunduh sekali dan disimpan di `data/tessdata/`).

Semua pengaturan dan API key tersimpan lokal di `data/settings.json` (sudah masuk `.gitignore`).

## Stack Paket

- `express` — server HTTP lokal, REST API, & SSE progress streaming
- `multer` — upload file PDF (hingga 500 MB)
- `pdfjs-dist` + `@napi-rs/canvas` — render halaman PDF ke PNG resolusi tinggi tanpa perlu instal Poppler/Ghostscript
- `tesseract.js` — worker pool OCR bahasa Arab offline
