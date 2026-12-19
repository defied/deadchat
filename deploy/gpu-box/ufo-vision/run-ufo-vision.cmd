@echo off
rem deadchat UFO object tracker on port 8791 (see README.md)
rem UFO_SHARE_ROOT: the UFO data share as this PC sees it (mapped drive or UNC path).
cd /d %~dp0
if "%UFO_SHARE_ROOT%"=="" set UFO_SHARE_ROOT=\\192.168.0.8\ufo-files
if not exist .venv (
  py -3.13 -m venv .venv
  .venv\Scripts\python -m pip install -r requirements.txt
)
.venv\Scripts\python -m uvicorn server:app --host 0.0.0.0 --port 8791
