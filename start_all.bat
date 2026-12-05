@echo off
title Editron local services
cd /d "%~dp0"

echo Starting Editron services...
echo Ensure PostgreSQL and Redis are running and .env is configured.

echo [1/3] Starting web app...
start "Editron web" cmd /k "npm run dev"

echo [2/3] Starting transcription worker...
start "Editron transcription worker" cmd /k "npm run worker:transcribe"

echo [3/3] Starting export worker...
start "Editron export worker" cmd /k "npm run worker:export"

echo Services started. Web app: http://localhost:3000
