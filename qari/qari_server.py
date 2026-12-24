import base64
import io
import os
import time
import uuid
from typing import Any

import torch
from fastapi import FastAPI, HTTPException
from PIL import Image
from pydantic import BaseModel
from qwen_vl_utils import process_vision_info
from transformers import AutoProcessor, Qwen2VLForConditionalGeneration

MODEL_ID = os.environ.get("QARI_MODEL_ID", "NAMAA-Space/Qari-OCR-0.2.2.1-VL-2B-Instruct")
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
DTYPE = torch.bfloat16 if DEVICE == "cuda" else torch.float32

print(f"[Qari-OCR] Loading {MODEL_ID} on {DEVICE} ({DTYPE})...")
t0 = time.time()
processor = AutoProcessor.from_pretrained(MODEL_ID)
model = Qwen2VLForConditionalGeneration.from_pretrained(
    MODEL_ID,
    torch_dtype=DTYPE,
    device_map="auto" if DEVICE == "cuda" else None,
)
if DEVICE == "cpu":
    model.to("cpu")
model.eval()
print(f"[Qari-OCR] Ready in {time.time() - t0:.1f}s on {DEVICE}")

app = FastAPI(title="Qari-OCR Local Server (OpenAI-compatible)")


class ChatRequest(BaseModel):
    model: str | None = None
    messages: list[dict[str, Any]]
    max_tokens: int | None = 2048
    temperature: float | None = 0.0


def decode_data_url(url: str) -> Image.Image:
    if url.startswith("data:image/"):
        _, b64 = url.split(",", 1)
        raw = base64.b64decode(b64)
        return Image.open(io.BytesIO(raw)).convert("RGB")
    raise HTTPException(status_code=400, detail="Hanya format data:image/...;base64 yang didukung.")


@app.get("/health")
def health():
    return {"status": "ok", "model": MODEL_ID, "device": DEVICE}


@app.post("/v1/chat/completions")
def chat_completions(req: ChatRequest):
    start = time.time()
    prompt_text = "Transcribe the Arabic text in this image accurately, preserving diacritics and paragraph structure."
    image = None

    for msg in req.messages:
        content = msg.get("content")
        if isinstance(content, str):
            prompt_text = content
        elif isinstance(content, list):
            for part in content:
                if part.get("type") == "text" and part.get("text"):
                    prompt_text = part["text"]
                elif part.get("type") == "image_url":
                    img_url = (part.get("image_url") or {}).get("url", "")
                    if img_url:
                        image = decode_data_url(img_url)

    if image is None:
        raise HTTPException(status_code=400, detail="Tidak ada gambar yang dikirim.")

    messages = [
        {
            "role": "user",
            "content": [
                {"type": "image", "image": image},
                {"type": "text", "text": prompt_text},
            ],
        }
    ]

    text = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    image_inputs, video_inputs = process_vision_info(messages)
    inputs = processor(
        text=[text],
        images=image_inputs,
        videos=video_inputs,
        padding=True,
        return_tensors="pt",
    ).to(DEVICE)

    max_new_tokens = max(64, min(4096, int(req.max_tokens or 2048)))
    with torch.no_grad():
        generated_ids = model.generate(
            **inputs,
            max_new_tokens=max_new_tokens,
            do_sample=False,
        )

    trimmed = [out[len(inp):] for inp, out in zip(inputs.input_ids, generated_ids)]
    output_text = processor.batch_decode(
        trimmed, skip_special_tokens=True, clean_up_tokenization_spaces=False
    )[0].strip()

    elapsed = time.time() - start
    print(f"[Qari-OCR] Transcribed {len(output_text)} chars in {elapsed:.1f}s")

    return {
        "id": f"chatcmpl-{uuid.uuid4().hex[:12]}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": MODEL_ID,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": output_text},
                "finish_reason": "stop",
            }
        ],
    }
