import base64
import io
import os
import time

# Workaround for PaddlePaddle 3.3 oneDNN PIR bug on Windows CPU
os.environ["FLAGS_use_mkldnn"] = "0"
os.environ["FLAGS_enable_pir_api"] = "0"

import numpy as np
from fastapi import FastAPI, HTTPException
from paddleocr import PaddleOCR
from PIL import Image
from pydantic import BaseModel

LANG = os.environ.get("PADDLE_LANG", "ar")
print(f"[PaddleOCR] Initializing lang='{LANG}' on CPU (mkldnn=False)...")
t0 = time.time()
ocr = PaddleOCR(use_textline_orientation=True, lang=LANG, enable_mkldnn=False)
print(f"[PaddleOCR] Ready in {time.time() - t0:.1f}s")

app = FastAPI(title="PaddleOCR Local Arabic Server")


class OcrRequest(BaseModel):
    image: str


def decode_data_url(url: str) -> np.ndarray:
    if url.startswith("data:image/"):
        _, b64 = url.split(",", 1)
    else:
        b64 = url
    raw = base64.b64decode(b64)
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    return np.array(img)


@app.get("/health")
def health():
    return {"status": "ok", "engine": "paddleocr", "lang": LANG, "device": "cpu"}


@app.post("/ocr")
def run_ocr(req: OcrRequest):
    start = time.time()
    try:
        img_np = decode_data_url(req.image)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Gambar tidak valid: {e}")

    result = ocr.predict(img_np)
    lines = []
    if result:
        for res in result:
            rec_texts = None
            if hasattr(res, "get"):
                rec_texts = res.get("rec_texts")
            elif hasattr(res, "json") and isinstance(res.json, dict):
                rec_texts = res.json.get("rec_texts") or (res.json.get("res") or {}).get("rec_texts")
            if rec_texts:
                for t in rec_texts:
                    if t and str(t).strip():
                        lines.append(str(t).strip())

    output_text = "\n".join(lines).strip()
    elapsed = time.time() - start
    print(f"[PaddleOCR] Transcribed {len(lines)} lines ({len(output_text)} chars) in {elapsed:.1f}s")
    return {"text": output_text, "lines": len(lines), "durationMs": int(elapsed * 1000)}
