'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const AdmZip = require('adm-zip');
const { downloadOne } = require('./downloader');

function majorOf(mcVersion) {
  const v = String(mcVersion || '');
  if (/^\d{2}w/.test(v)) {
    const year = parseInt(v.slice(0, 2), 10);
    if (year >= 24) return 21;
    if (year >= 22) return 17;
    return 8;
  }
  const m = v.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return 17;
  const major = parseInt(m[1], 10);
  const minor = parseInt(m[2], 10);
  const patch = m[3] ? parseInt(m[3], 10) : 0;
  if (major < 1 || (major === 1 && minor < 17)) return 8;
  if (major === 1 && minor === 17) return 16;
  if (major === 1 && (minor < 20 || (minor === 20 && patch <= 4))) return 17;
  if (major > 1) return 21;
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  return 17;
}

function findJavaExe(dir) {
  const names = process.platform === 'win32' ? ['java.exe', 'javaw.exe'] : ['java'];
  let found = null;
  const walk = (d, depth) => {
    if (found || depth > 5) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'bin') {
          for (const n of names) {
            const exe = path.join(p, n);
            if (fs.existsSync(exe)) { found = exe; return; }
          }
        }
        walk(p, depth + 1);
      }
    }
  };
  walk(dir, 0);
  return found;
}

function platformParams() {
  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'ia32' ? 'x86' : 'x64';
  return { os, arch };
}

async function fetchLatestJre(major, os, arch) {
  const url = `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${arch}&image_type=jre&os=${os}&vendor=eclipse`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'LymuCloudLauncher/1.0.0', Accept: 'application/json' }, signal: ctrl.signal });
    if (!res.ok) throw new Error('Adoptium API HTTP ' + res.status);
    const arr = await res.json();
    const list = Array.isArray(arr) ? arr : [arr];
    for (const item of list) {
      const b = item && item.binary;
      if (!b || b.image_type !== 'jre' || b.os !== os || b.architecture !== arch) continue;
      const pkg = b.package || {};
      if (!pkg.link) continue;
      return { url: pkg.link, size: pkg.size, name: pkg.name || path.basename(new URL(pkg.link).pathname), version: item.version && item.version.openjdk_version };
    }
    throw new Error('Adoptium: подходящий JRE не найден');
  } finally {
    clearTimeout(timer);
  }
}

async function ensureJava(mcVersion, baseDir, log, majorOverride) {
  const major = Number(majorOverride) || majorOf(mcVersion);
  const { os, arch } = platformParams();
  const dest = path.join(baseDir, 'runtimes', `temurin-${major}-${os}-${arch}`);
  let exe = findJavaExe(dest);
  if (exe) return exe;

  log && log(`Скачиваем Java ${major} (Temurin JRE, ${os}/${arch})…`);
  const jre = await fetchLatestJre(major, os, arch);
  const ext = jre.name.endsWith('.zip') ? '.zip' : '.tar.gz';
  const archive = path.join(baseDir, 'cache', 'java', `temurin-${major}-${os}-${arch}${ext}`);
  await downloadOne(jre.url, archive, { size: jre.size, timeoutMs: 180000, tries: 4 });
  log && log('Распаковываем Java…');
  fs.mkdirSync(dest, { recursive: true });
  if (ext === '.zip') {
    const zip = new AdmZip(archive);
    const root = path.resolve(dest);
    for (const entry of zip.getEntries()) {
      const target = path.resolve(root, entry.entryName);
      if (target !== root && !target.startsWith(root + path.sep)) continue;
      if (entry.isDirectory) {
        fs.mkdirSync(target, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, entry.getData());
      }
    }
  } else {
    execFileSync('tar', ['-xzf', archive, '-C', dest], { stdio: 'ignore' });
  }
  exe = findJavaExe(dest);
  if (!exe) throw new Error('Java установлена, но исполняемый файл не найден');
  if (process.platform !== 'win32') {
    try { fs.chmodSync(exe, 0o755); } catch (_) {}
  }
  log && log(`Java ${major} готова${jre.version ? ' (' + jre.version + ')' : ''}`);
  return exe;
}

module.exports = { ensureJava, majorOf, findJavaExe };
