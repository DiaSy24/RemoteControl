@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

echo ========================================================
echo   RemoteControl — Tek Tikla Guncelle ve GitHub'da Yayinla
echo ========================================================
echo.

where git >nul 2>&1
if errorlevel 1 (
  echo [HATA] git bulunamadi.
  pause
  exit /b 1
)

where gh >nul 2>&1
if errorlevel 1 (
  echo [HATA] GitHub CLI ^(gh^) bulunamadi.
  pause
  exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
  echo [HATA] npm bulunamadi.
  pause
  exit /b 1
)

echo Surum artis turunu secin ^(varsayilan: 1 - Patch^):
echo   [1] Patch ^(1.0.0 -^> 1.0.1^)  [Enter]
echo   [2] Minor ^(1.0.0 -^> 1.1.0^)
echo   [3] Major ^(1.0.0 -^> 2.0.0^)
set "CHOICE="
set /p "CHOICE=Seciminiz [1/2/3]: "

set "BUMP=patch"
if "%CHOICE%"=="2" set "BUMP=minor"
if "%CHOICE%"=="3" set "BUMP=major"

echo.
set "NOTES="
set /p "NOTES=Surum notu ^(bos birakirsaniz otomatik commitlerden alinir^): "

:: Commit edilmemis degisiklik varsa otomatik kaydet
set "DIRTY="
for /f "delims=" %%i in ('git status --porcelain') do set "DIRTY=1"
if defined DIRTY (
  echo.
  echo [*] Degisiklikler algilandi, otomatik commit yapiliyor...
  git add -A
  if defined NOTES (
    git commit -m "!NOTES!"
  ) else (
    git commit -m "chore: guncelleme"
  )
  if errorlevel 1 (
    echo [HATA] Git commit basarisiz oldu.
    pause
    exit /b 1
  )
)

echo.
echo [*] Derleniyor ve GitHub Release yayinlaniyor ^(%BUMP%^)...
if defined NOTES (
  call npm run release -- %BUMP% --notes "!NOTES!"
) else (
  call npm run release -- %BUMP%
)

if errorlevel 1 (
  echo.
  echo [HATA] Yayinlama sirasinda bir hata olustu.
  pause
  exit /b 1
)

echo.
echo ========================================================
echo   TAMAMLANDI! Yeni surum GitHub'da yayinlandi.
echo ========================================================
pause
