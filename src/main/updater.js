'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { spawn } = require('child_process');
const { app } = require('electron');

const GITHUB_REPO = 'klinyshinmisha-max/lymucloud';
const DEFAULT_UPDATE_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/updates.json`;
const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;

function updateUrl() {
  return process.env.LC_UPDATE_URL || DEFAULT_UPDATE_URL;
}

function userAgent() {
  return `LymuCloudLauncher/${app.getVersion()} (+https://launcher.lymucloud.ru)`;
}

function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[.\-+]/);
  const pb = String(b || '').replace(/^v/i, '').split(/[.\-+]/);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] == null ? '0' : pa[i];
    const y = pb[i] == null ? '0' : pb[i];
    const nx = /^\d+$/.test(x) ? parseInt(x, 10) : null;
    const ny = /^\d+$/.test(y) ? parseInt(y, 10) : null;
    if (nx != null && ny != null) {
      if (nx !== ny) return nx > ny ? 1 : -1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

function isGithubDownloadUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return host === 'github.com' || host === 'objects.githubusercontent.com' || host === 'release-assets.githubusercontent.com';
  } catch (_) {
    return false;
  }
}

async function checkForUpdates() {
  const base = updateUrl();
  const url = base + (base.includes('?') ? '&' : '?') + 't=' + Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': userAgent(), Accept: 'application/json', 'Cache-Control': 'no-cache' },
      signal: ctrl.signal,
      cache: 'no-store'
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const latest = String((data && data.version) || '').trim();
    if (!latest) throw new Error('В файле обновлений не указана версия');
    const current = app.getVersion();
    const available = compareVersions(latest, current) > 0;
    let downloadUrl = String((data && data.url) || '').trim();
    if (!downloadUrl) downloadUrl = `${GITHUB_RELEASES_URL}/download/LymuCloudLauncher-Setup.exe`;
    // Скачивание обновлений разрешено только с GitHub.
    if (!process.env.LC_UPDATE_URL && !isGithubDownloadUrl(downloadUrl)) {
      throw new Error('Обновления должны скачиваться только с GitHub');
    }
    if (!/^https?:\/\//i.test(downloadUrl)) throw new Error('Некорректная ссылка на обновление');
    const sha256 = String((data && data.sha256) || '').trim().toLowerCase();
    const virustotal = String((data && data.virustotal) || '').trim() || (sha256 ? `https://www.virustotal.com/gui/file/${sha256}` : '');
    return {
      available,
      currentVersion: current,
      version: latest,
      url: downloadUrl,
      sha256,
      virustotal,
      notes: String((data && (data.notes || data.changelog)) || '').trim(),
      publishedAt: String((data && data.publishedAt) || '')
    };
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) throw new Error('Сервер обновлений не ответил вовремя');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

let pendingUpdate = null;
let downloading = false;

function updateDir() {
  const dir = path.join(app.getPath('temp'), 'lymucloud-launcher-update');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function downloadUpdate(info, onProgress) {
  if (!info || !info.url) throw new Error('Нет данных об обновлении');
  if (downloading) throw new Error('Обновление уже скачивается');
  downloading = true;
  const dir = updateDir();
  updateLog(`download start; version=${info.version} url=${info.url}`);
  const safeVer = String(info.version || 'new').replace(/[^A-Za-z0-9._-]/g, '_');
  const dest = path.join(dir, `LymuCloudLauncher-Setup-${safeVer}.exe`);
  const tmp = dest + '.part';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15 * 60 * 1000);
  const report = (p) => { try { onProgress && onProgress(p); } catch (_) {} };
  try {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f !== path.basename(dest) && f !== path.basename(tmp)) {
          try { fs.unlinkSync(path.join(dir, f)); } catch (_) {}
        }
      }
    } catch (_) {}
    const res = await fetch(info.url, {
      headers: { 'User-Agent': userAgent(), Accept: 'application/octet-stream' },
      signal: ctrl.signal,
      redirect: 'follow'
    });
    if (!res.ok || !res.body) throw new Error('Не удалось скачать обновление (HTTP ' + res.status + ')');
    const total = Number(res.headers.get('content-length')) || 0;
    let received = 0;
    let lastEmit = 0;
    const hash = crypto.createHash('sha256');
    report({ pct: 0, received: 0, total });
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        hash.update(chunk);
        const now = Date.now();
        if (now - lastEmit > 150) {
          lastEmit = now;
          const pct = total ? Math.min(99, Math.round((received / total) * 100)) : null;
          report({ pct, received, total });
        }
        cb(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(tmp));
    if (info.sha256) {
      const actual = hash.digest('hex').toLowerCase();
      if (actual !== info.sha256) throw new Error('Скачанный файл повреждён (контрольная сумма не совпала)');
    }
    if (!fs.existsSync(tmp) || fs.statSync(tmp).size < 1024) throw new Error('Скачанный установщик пуст');
    // Проверяем, что это действительно Windows PE-файл (MZ)
    const fd = fs.openSync(tmp, 'r');
    const magic = Buffer.alloc(2);
    try { fs.readSync(fd, magic, 0, 2, 0); } finally { fs.closeSync(fd); }
    if (magic[0] !== 0x4d || magic[1] !== 0x5a) throw new Error('Скачанный файл не является установщиком Windows');
    fs.renameSync(tmp, dest);
    updateLog(`download done; size=${fs.statSync(dest).size}`);
    pendingUpdate = { file: dest, version: info.version };
    report({ pct: 100, received, total: total || received });
    return { ok: true, version: info.version, size: fs.statSync(dest).size };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) throw new Error('Загрузка обновления заняла слишком много времени');
    throw e;
  } finally {
    clearTimeout(timer);
    downloading = false;
  }
}

function updateLogFile() {
  return path.join(updateDir(), 'install.log');
}

function updateLog(message) {
  try {
    fs.appendFileSync(updateLogFile(), `${new Date().toISOString()} ${message}\r\n`);
  } catch (_) {}
}

function buildWindowsInstallScript(file, appExe, logFile) {
  const q = (s) => String(s).replace(/'/g, "''");
  // Отдельный скрипт: ждёт выхода лаунчера, ставит обновление и при успехе запускает новую версию.
  // Запускается через `cmd /c start`, поэтому не зависит от родительского процесса Electron.
  const lines = [
    `$ErrorActionPreference = 'Continue'`,
    `$log = '${q(logFile)}'`,
    `function L($m) { try { Add-Content -Path $log -Value ("$(Get-Date -Format o) " + $m) } catch {} }`,
    `L 'helper started'`,
    `$deadline = (Get-Date).AddSeconds(90)`,
    `while ((Get-Process -Name 'LymuCloud Launcher' -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 300 }`,
    `Start-Sleep -Milliseconds 800`,
    `L 'starting installer'`,
    `try {`,
    `  $p = Start-Process -FilePath '${q(file)}' -ArgumentList '/S','--updated','--force-run' -PassThru`,
    `  $null = $p.WaitForExit(600000)`,
    `  L ("installer exit " + $p.ExitCode)`,
    `  if ($p.ExitCode -eq 0) {`,
    `    Start-Sleep -Milliseconds 1200`,
    `    Start-Process -FilePath '${q(appExe)}' -ArgumentList '--updated'`,
    `    L 'app started'`,
    `  } else { L 'installer failed' }`,
    `} catch { L ("error: " + $_.Exception.Message) }`
  ];
  return lines.join('; ');
}

function installUpdate() {
  if (!pendingUpdate || !fs.existsSync(pendingUpdate.file)) {
    throw new Error('Обновление ещё не скачано');
  }
  const file = pendingUpdate.file;
  updateLog(`install requested; installer=${file} app=${process.execPath}`);
  if (process.platform === 'win32') {
    const script = buildWindowsInstallScript(file, process.execPath, updateLogFile());
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    let spawned = false;
    try {
      const ps = spawn('cmd.exe', [
        '/c', 'start', '',
        'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded
      ], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      ps.on('error', (e) => updateLog('spawn error: ' + (e && e.message)));
      ps.unref();
      spawned = true;
    } catch (e) {
      updateLog('spawn failed: ' + (e && e.message));
    }
    if (!spawned) throw new Error('Не удалось запустить установщик обновления');
  } else {
    const p = spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' });
    p.unref();
  }
  setTimeout(() => { try { app.quit(); } catch (_) {} }, 800);
  return true;
}

module.exports = { checkForUpdates, downloadUpdate, installUpdate, compareVersions, isGithubDownloadUrl };
