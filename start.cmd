@echo off
rem Double-click to open DataVisual. Serves this folder on http://localhost:5173 and opens it.
rem Always use this same address: your projects are stored per address (see README, "Where your data lives").
cd /d "%~dp0"
start "" http://localhost:5173/
python -m http.server 5173 --bind 127.0.0.1
