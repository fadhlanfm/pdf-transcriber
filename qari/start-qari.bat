@echo off
title Qari-OCR Local Server (127.0.0.1:8000)
cd /d "c:\Users\hp8cg\coding\pdf-reader\qari"

if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" -m uvicorn qari_server:app --host 127.0.0.1 --port 8000
) else (
    python -m uvicorn qari_server:app --host 127.0.0.1 --port 8000
)
pause
