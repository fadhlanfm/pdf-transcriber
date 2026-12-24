@echo off
title PaddleOCR Local Server (127.0.0.1:8001)
cd /d "c:\Users\hp8cg\coding\pdf-reader\paddle"

if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" -m uvicorn paddle_server:app --host 127.0.0.1 --port 8001
) else (
    python -m uvicorn paddle_server:app --host 127.0.0.1 --port 8001
)
pause
