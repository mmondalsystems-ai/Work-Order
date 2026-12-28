@echo off
setlocal enabledelayedexpansion
title Push WO-IMS to GitHub

REM ============================================================
REM  Put this file inside the WO project folder (next to app.py)
REM  and double-click it.
REM  Before running: create an EMPTY PRIVATE repo on GitHub
REM  (for example WO-IMS) under the account that should own it.
REM ============================================================

cd /d "%~dp0"

if not exist "app.py" (
  echo ERROR: app.py not found. Place this file inside the project folder.
  pause
  exit /b 1
)

where git >nul 2>nul
if errorlevel 1 (
  echo ERROR: Git is not installed. Install it from https://git-scm.com/download/win
  pause
  exit /b 1
)

set "REPO_URL="
set /p REPO_URL=Paste the new GitHub repo URL (for example https://github.com/mmondalsystems-ai/WO-IMS.git):
if "%REPO_URL%"=="" (
  echo ERROR: Repo URL is required.
  pause
  exit /b 1
)

echo %REPO_URL% | findstr /i "Purchase-IMS" >nul
if not errorlevel 1 (
  echo ERROR: This URL points to Purchase-IMS. WO must use its own separate repo.
  pause
  exit /b 1
)

if not exist ".gitignore" (
  echo ERROR: .gitignore is missing. Stopping so that secrets are not pushed.
  pause
  exit /b 1
)

if not exist ".git" (
  git init
)
git branch -M main

REM Safety check: .env must be ignored
if exist ".env" (
  git check-ignore -q .env
  if errorlevel 1 (
    echo ERROR: .env is not ignored by .gitignore. Stopping so that secrets are not pushed.
    pause
    exit /b 1
  )
)

git add .

REM Safety check: make sure no secret file got staged
git diff --cached --name-only | findstr /i /r /c:"^\.env$" /c:"/\.env$" /c:"^\.env\.[a-z0-9]*$" | findstr /i /v /c:".env.example" >nul
if not errorlevel 1 (
  echo ERROR: A .env file is staged. Stopping.
  git reset
  pause
  exit /b 1
)

git commit -m "Initial commit: WO IMS (FastAPI + Supabase + Vercel + Apps Script sync)"
if errorlevel 1 (
  echo Nothing new to commit, or commit failed. Continuing to push...
)

git remote remove origin >nul 2>nul
git remote add origin %REPO_URL%

git push -u origin main
if errorlevel 1 (
  echo.
  echo Push failed. Check that the repo exists, is empty, and that you are signed in
  echo to the correct GitHub account in the browser or Git Credential Manager.
  pause
  exit /b 1
)

echo.
echo Done. Files pushed to %REPO_URL%
echo Next: import this repo in Vercel and add the environment variables.
pause
endlocal