'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  installVersion,
  installFabric,
  installQuiltVersion,
  installForge,
  installNeoForged,
  installOptifine,
  getForgeVersionList
} = require('@xmcl/installer');
const { Version, MinecraftFolder } = require('@xmcl/core');
const { downloadOne, downloadQueueRobust } = require('./downloader');

const UA = 'LymuCloudLauncher/1.1.0 (+https://launcher.lymucloud.ru)';
const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

let manifestCache = null;
let manifestAt = 0;

async function httpText(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function cacheFile(baseDir, name) {
  const dir = path.join(baseDir, 'cache');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}

async function getManifest(baseDir, force = false) {
  if (!force && manifestCache && Date.now() - manifestAt < 10 * 60 * 1000) return manifestCache;
  const file = cacheFile(baseDir, 'version_manifest_v2.json');
  try {
    const text = await httpText(MANIFEST_URL, 25000);
    const json = JSON.parse(text);
    if (!json.versions) throw new Error('bad manifest');
    fs.writeFileSync(file, text, 'utf8');
    manifestCache = json;
    manifestAt = Date.now();
    return json;
  } catch (e) {
    if (fs.existsSync(file)) {
      try {
        const json = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (json.versions) {
          manifestCache = json;
          manifestAt = Date.now();
          return json;
        }
      } catch (_) {}
    }
    throw e;
  }
}

async function listVersions(baseDir, opts = {}) {
  const manifest = await getManifest(baseDir, !!opts.force);
  const installedRoot = path.join(baseDir, 'versions');
  const installed = new Set();
  try {
    if (fs.existsSync(installedRoot)) {
      for (const n of fs.readdirSync(installedRoot)) {
        if (fs.existsSync(path.join(installedRoot, n, `${n}.json`))) installed.add(n);
      }
    }
  } catch (_) {}
  const typeFilter = opts.type || 'all';
  const q = String(opts.query || '').trim().toLowerCase();
  return {
    latest: manifest.latest,
    versions: (manifest.versions || [])
      .filter((v) => {
        if (opts.releases === false && v.type === 'release') return false;
        if (opts.snapshots === false && v.type === 'snapshot') return false;
        if (opts.old === false && v.type.startsWith('old_')) return false;
        if (typeFilter === 'release' && v.type !== 'release') return false;
        if (typeFilter === 'snapshot' && v.type !== 'snapshot') return false;
        if (typeFilter === 'old' && !v.type.startsWith('old_')) return false;
        if (q && !v.id.toLowerCase().includes(q)) return false;
        return true;
      })
      .map((v) => ({
        id: v.id,
        type: v.type,
        releaseTime: v.releaseTime,
        installed: installed.has(v.id)
      }))
  };
}

async function findVersionMeta(baseDir, id) {
  const manifest = await getManifest(baseDir);
  const meta = (manifest.versions || []).find((v) => v.id === id);
  if (!meta) throw new Error('Версия не найдена: ' + id);
  return meta;
}

// Точная версия Java из version.json (например, для 26.x это Java 25, а не 21).
async function getJavaMajor(baseDir, mcVersion) {
  try {
    const meta = await findVersionMeta(baseDir, mcVersion);
    if (!meta || !meta.url) return null;
    const file = cacheFile(baseDir, 'version-json');
    const safeId = String(mcVersion).replace(/[^A-Za-z0-9._-]/g, '_');
    const dest = path.join(file, `${safeId}.json`);
    let json = null;
    if (fs.existsSync(dest)) {
      try { json = JSON.parse(fs.readFileSync(dest, 'utf8')); } catch (_) { json = null; }
    }
    if (!json) {
      const text = await httpText(meta.url, 25000);
      json = JSON.parse(text);
      try {
        fs.mkdirSync(file, { recursive: true });
        fs.writeFileSync(dest, text, 'utf8');
      } catch (_) {}
    }
    const major = Number(json && json.javaVersion && json.javaVersion.majorVersion);
    if (Number.isFinite(major) && major >= 8) return major;
  } catch (_) {}
  return null;
}

function parseXmlVersions(xml) {
  const out = [];
  const re = /<version>([^<]+)<\/version>/g;
  let m;
  while ((m = re.exec(xml))) out.push(m[1].trim());
  return out;
}

function compareVersionDesc(a, b) {
  const pa = String(a).split(/[.\-+_]/);
  const pb = String(b).split(/[.\-+_]/);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] == null ? '' : pa[i];
    const y = pb[i] == null ? '' : pb[i];
    const nx = /^\d+$/.test(x) ? parseInt(x, 10) : null;
    const ny = /^\d+$/.test(y) ? parseInt(y, 10) : null;
    if (nx != null && ny != null) {
      if (nx !== ny) return ny - nx;
    } else if (x !== y) {
      return y.localeCompare(x);
    }
  }
  return 0;
}

async function listLoaderVersions(loader, mcVersion) {
  if (loader === 'vanilla') return [{ version: 'latest', type: 'release' }];

  if (loader === 'optifine') {
    const hosts = ['https://bmclapi2.bangbang93.com', 'https://bmclapi.bangbang93.com', 'https://bmclapi.inth.ink'];
    for (const host of hosts) {
      try {
        const data = JSON.parse(await httpText(`${host}/optifine/${encodeURIComponent(mcVersion)}`, 15000));
        if (!Array.isArray(data) || !data.length) continue;
        const list = data
          .filter((x) => x && x.filename && x.type && x.patch && !/^preview_/i.test(x.filename) && !/preview/i.test(String(x.patch)))
          .map((x) => ({
            version: `${x.type}/${x.patch}`,
            label: `${String(x.type).replace(/_/g, ' ')} ${x.patch}`,
            type: 'release',
            filename: x.filename
          }));
        list.sort((a, b) => String(b.filename).localeCompare(String(a.filename), undefined, { numeric: true }));
        if (list.length) return list.slice(0, 40);
      } catch (_) {}
    }
    return [];
  }

  if (loader === 'fabric') {
    const data = JSON.parse(await httpText(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`));
    if (!Array.isArray(data) || !data.length) return [];
    const mapped = data.map((x) => ({ version: x.loader.version, type: x.loader.stable ? 'stable' : 'beta' }));
    mapped.sort((a, b) => (a.type === 'stable' ? 0 : 1) - (b.type === 'stable' ? 0 : 1) || compareVersionDesc(a.version, b.version));
    return mapped.slice(0, 40);
  }

  if (loader === 'quilt') {
    const data = JSON.parse(await httpText(`https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mcVersion)}`));
    if (!Array.isArray(data) || !data.length) return [];
    const mapped = data.map((x) => ({ version: x.loader.version, type: x.loader.stable ? 'stable' : 'beta' }));
    mapped.sort((a, b) => compareVersionDesc(a.version, b.version));
    return mapped.slice(0, 30);
  }

  if (loader === 'forge') {
    try {
      const xml = await httpText('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml');
      const all = parseXmlVersions(xml);
      const pref = mcVersion + '-';
      const seen = new Set();
      const list = [];
      for (const raw of all) {
        if (!raw.startsWith(pref)) continue;
        let v = raw.slice(pref.length);
        // В старых версиях (1.7.10 и т.п.) в конце дублируется версия MC: 1.7.10-10.13.4.1614-1.7.10
        if (v.endsWith('-' + mcVersion)) v = v.slice(0, -(mcVersion.length + 1));
        if (!v || seen.has(v)) continue;
        seen.add(v);
        list.push({ version: v, type: 'release' });
      }
      list.sort((a, b) => compareVersionDesc(a.version, b.version));
      if (list.length) return list.slice(0, 60);
    } catch (_) {}
    try {
      const list = await getForgeVersionList({ minecraft: mcVersion });
      if (list && Array.isArray(list.versions) && list.versions.length) {
        return [...list.versions].sort((a, b) => compareVersionDesc(a.version, b.version)).slice(0, 60)
          .map((v) => ({ version: v.version, type: v.type || 'common' }));
      }
    } catch (_) {}
    return [];
  }

  if (loader === 'neoforge') {
    const m = String(mcVersion).match(/^1\.(\d+)(?:\.(\d+))?/);
    if (!m) return [];
    const minor = parseInt(m[1], 10);
    const patch = m[2] ? parseInt(m[2], 10) : 0;
    if (minor < 20 || (minor === 20 && patch < 2)) return [];
    const prefix = `${minor}.${patch}.`;
    try {
      const xml = await httpText('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
      const all = parseXmlVersions(xml).filter((v) => v.startsWith(prefix));
      all.sort(compareVersionDesc);
      return all.slice(0, 50).map((v) => ({ version: v, type: 'release' }));
    } catch (e) {
      return [];
    }
  }
  return [];
}

function errText(e) {
  if (!e) return 'unknown';
  if (e.message) return e.message;
  if (Array.isArray(e.errors) && e.errors.length) return errText(e.errors[0]) + ` (+${e.errors.length})`;
  return String(e);
}

async function withRetries(label, fn, tries, log) {
  let lastErr = null;
  for (let i = 1; i <= tries; i++) {
    try {
      return await fn(i);
    } catch (e) {
      lastErr = e;
      log && log(`${label}: ошибка (${errText(e)})${i < tries ? ', повторяем…' : ''}`);
      if (i < tries) await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
  throw lastErr;
}

function isJarFile(file) {
  try {
    if (!fs.existsSync(file) || fs.statSync(file).size < 100000) return false;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(2);
    try { fs.readSync(fd, buf, 0, 2, 0); } finally { fs.closeSync(fd); }
    return buf[0] === 0x50 && buf[1] === 0x4b;
  } catch (_) {
    return false;
  }
}

async function downloadOptifineInstaller(baseDir, mcVersion, ofType, ofPatch, log) {
  const filename = `OptiFine_${mcVersion}_${ofType}_${ofPatch}.jar`;
  const safeName = filename.replace(/[^A-Za-z0-9._-]/g, '_');
  const dest = path.join(baseDir, 'cache', 'optifine', safeName);
  if (isJarFile(dest)) return dest;
  let lastErr = null;
  // 1) Официальный optifine.net: получаем ссылку с токеном на странице adloadx
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const adHtml = await httpText(`https://optifine.net/adloadx?f=${encodeURIComponent(filename)}`, 25000);
      const m = adHtml.match(/downloadx\?f=[^"'<\s]+/);
      if (!m) throw new Error('не найден токен загрузки');
      const dlUrl = 'https://optifine.net/' + m[0].replace(/&amp;/g, '&');
      log && log('Скачиваем OptiFine с optifine.net…');
      await downloadOne(dlUrl, dest, { timeoutMs: 180000, tries: 2 });
      if (isJarFile(dest)) return dest;
      throw new Error('файл повреждён');
    } catch (e) {
      lastErr = e;
      try { fs.unlinkSync(dest); } catch (_) {}
      log && log('optifine.net: ' + (e.message || e));
    }
  }
  // 2) Запасные зеркала BMCLAPI
  const urls = [
    `https://bmclapi2.bangbang93.com/optifine/${encodeURIComponent(mcVersion)}/${encodeURIComponent(ofType)}/${encodeURIComponent(ofPatch)}`,
    `https://bmclapi.bangbang93.com/optifine/${encodeURIComponent(mcVersion)}/${encodeURIComponent(ofType)}/${encodeURIComponent(ofPatch)}`
  ];
  try {
    log && log('Скачиваем OptiFine с зеркала…');
    await downloadOne(urls, dest, { timeoutMs: 180000, tries: 4 });
    if (isJarFile(dest)) return dest;
    throw new Error('файл повреждён');
  } catch (e) {
    lastErr = e;
    try { fs.unlinkSync(dest); } catch (_) {}
  }
  throw new Error(`Не удалось скачать OptiFine ${filename}: ${(lastErr && lastErr.message) || 'ошибка сети'}`);
}

const ASSET_HOSTS = [
  'https://resources.download.minecraft.net',
  'https://bmclapi2.bangbang93.com/assets'
];
const LIBRARY_HOSTS = [
  'https://libraries.minecraft.net/',
  'https://bmclapi2.bangbang93.com/maven/',
  'https://maven.minecraftforge.net/',
  'https://maven.neoforged.net/releases/',
  'https://maven.fabricmc.net/'
];

// Скачивание библиотек/нативов и ресурсов с ограничением параллелизма и запасными зеркалами.
async function installDependenciesCustom(versionId, folder, emit, log) {
  const resolved = await Version.parse(folder, versionId);

  // --- Libraries ---
  const libItems = [];
  const seen = new Set();
  let skipped = 0;
  for (const lib of resolved.libraries || []) {
    const dl = lib.download || {};
    const rel = dl.path || lib.path;
    if (!rel) { skipped++; continue; }
    const dest = path.join(folder.libraries, rel);
    if (seen.has(dest)) continue;
    seen.add(dest);
    const urls = [];
    if (dl.url) urls.push(dl.url);
    for (const host of LIBRARY_HOSTS) urls.push(host + rel);
    const uniqueUrls = [...new Set(urls)];
    libItems.push({ url: uniqueUrls.length === 1 ? uniqueUrls[0] : uniqueUrls, dest, sha1: dl.sha1, size: dl.size, label: lib.name || rel });
  }
  if (skipped) log && log(`Пропущено библиотек без пути: ${skipped}`);
  if (libItems.length) {
    log && log(`Загрузка библиотек: ${libItems.length}`);
    let lastEmit = 0;
    const res = await downloadQueueRobust(libItems, 6, (done, total, it) => {
      const now = Date.now();
      if (now - lastEmit < 130) return;
      lastEmit = now;
      emit('Библиотеки', 20 + Math.round((done / total) * 25), it.label);
    }, log);
    if (!res.ok) {
      throw new Error(`Не удалось скачать библиотеки: ${res.failed.length} (${res.failed[0].item.label}: ${errText(res.failed[0].error)})`);
    }
  }
  emit('Библиотеки', 46, '');

  // --- Assets ---
  const ai = resolved.assetIndex;
  if (ai && ai.url) {
    const assetsRoot = path.join(folder.root, 'assets');
    const indexDest = path.join(assetsRoot, 'indexes', `${ai.id}.json`);
    await withRetries('Индекс ресурсов', async () => {
      await downloadOne(ai.url, indexDest, { sha1: ai.sha1, size: ai.size, tries: 4, timeoutMs: 60000 });
    }, 3, log);
    const idx = JSON.parse(fs.readFileSync(indexDest, 'utf8'));
    const objects = idx.objects || {};
    const itemsByHash = new Map();
    for (const [name, obj] of Object.entries(objects)) {
      if (!obj || !obj.hash) continue;
      if (!itemsByHash.has(obj.hash)) {
        const h = obj.hash;
        const urls = ASSET_HOSTS.map((host) => `${host}/${h.slice(0, 2)}/${h}`);
        itemsByHash.set(h, {
          url: urls,
          dest: path.join(assetsRoot, 'objects', h.slice(0, 2), h),
          sha1: h,
          size: obj.size,
          label: name
        });
      }
    }
    const assetItems = Array.from(itemsByHash.values());
    log && log(`Загрузка ресурсов: ${assetItems.length} файлов`);
    let lastEmit = 0;
    const res = await downloadQueueRobust(assetItems, 10, (done, total, it) => {
      const now = Date.now();
      if (now - lastEmit < 130) return;
      lastEmit = now;
      emit('Ресурсы', 46 + Math.round((done / total) * 50), it.label);
    }, log);
    if (!res.ok) {
      throw new Error(`Не удалось скачать ресурсы: ${res.failed.length} (${res.failed[0].item.label}: ${errText(res.failed[0].error)})`);
    }
    // Legacy virtual assets
    if (idx.virtual) {
      for (const [name, obj] of Object.entries(objects)) {
        if (!obj || !obj.hash) continue;
        const src = path.join(assetsRoot, 'objects', obj.hash.slice(0, 2), obj.hash);
        const dst = path.join(assetsRoot, 'virtual', ai.id, ...name.split('/'));
        try {
          if (!fs.existsSync(dst)) {
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
          }
        } catch (_) {}
      }
    }
    if (idx.map_to_resources) {
      for (const [name, obj] of Object.entries(objects)) {
        if (!obj || !obj.hash) continue;
        const src = path.join(assetsRoot, 'objects', obj.hash.slice(0, 2), obj.hash);
        const dst = path.join(folder.root, 'resources', ...name.split('/'));
        try {
          if (!fs.existsSync(dst)) {
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
          }
        } catch (_) {}
      }
    }
  }
  emit('Ресурсы', 98, '');
  return resolved;
}

async function installProfile({ mcVersion, loader = 'vanilla', loaderVersion, optifineJar, javaExe, baseDir, onProgress, log }) {
  const folder = MinecraftFolder.from(baseDir);
  const emit = (stage, pct, name) => onProgress && onProgress({ stage, pct: Math.max(0, Math.min(100, pct)), name: name || '' });
  const say = (s) => log && log(s);

  say(`Установка Minecraft ${mcVersion}${loader !== 'vanilla' ? ' · ' + loader : ''}…`);
  const meta = await findVersionMeta(baseDir, mcVersion);

  // 1. Version json + client jar
  emit('Minecraft', 1);
  await withRetries('Minecraft', async () => {
    await installVersion(meta, folder, { side: 'client' });
  }, 3, log);
  emit('Minecraft', 8);
  say('Базовые файлы Minecraft установлены');

  let versionId = mcVersion;
  let resolvedLoaderVersion = loaderVersion || 'latest';

  if (loader !== 'vanilla') {
    if (loader === 'fabric') {
      if (!loaderVersion) {
        const list = await listLoaderVersions('fabric', mcVersion);
        if (!list.length) throw new Error('Fabric не поддерживает версию ' + mcVersion);
        resolvedLoaderVersion = list[0].version;
      }
      emit('Fabric', 10);
      say(`Установка Fabric ${resolvedLoaderVersion}…`);
      versionId = await installFabric({ minecraftVersion: mcVersion, version: resolvedLoaderVersion, minecraft: folder });
    } else if (loader === 'quilt') {
      if (!loaderVersion) {
        const list = await listLoaderVersions('quilt', mcVersion);
        if (!list.length) throw new Error('Quilt не поддерживает версию ' + mcVersion);
        resolvedLoaderVersion = list[0].version;
      }
      emit('Quilt', 10);
      say(`Установка Quilt ${resolvedLoaderVersion}…`);
      versionId = await installQuiltVersion({ minecraftVersion: mcVersion, version: resolvedLoaderVersion, minecraft: folder });
    } else if (loader === 'forge') {
      if (!loaderVersion) throw new Error('Не выбрана версия Forge');
      emit('Forge', 10);
      say(`Установка Forge ${loaderVersion}…`);
      const opts = { side: 'client', librariesDownloadConcurrency: 6 };
      if (javaExe) opts.java = javaExe;
      versionId = await installForge({ mcversion: mcVersion, version: loaderVersion }, folder, opts);
    } else if (loader === 'neoforge') {
      if (!loaderVersion) throw new Error('Не выбрана версия NeoForge');
      emit('NeoForge', 10);
      say(`Установка NeoForge ${loaderVersion}…`);
      const opts = { side: 'client', librariesDownloadConcurrency: 6 };
      if (javaExe) opts.java = javaExe;
      versionId = await installNeoForged('neoforge', loaderVersion, folder, opts);
    } else if (loader === 'optifine') {
      let opt = loaderVersion;
      if (!opt) {
        const list = await listLoaderVersions('optifine', mcVersion);
        if (!list.length) throw new Error('OptiFine не найден для Minecraft ' + mcVersion);
        opt = list[0].version;
      }
      let jar = optifineJar;
      if (!jar) {
        const parts = String(opt).split('/');
        const ofType = parts[0];
        const ofPatch = parts.slice(1).join('/');
        if (!ofType || !ofPatch) throw new Error('Некорректная версия OptiFine: ' + opt);
        emit('OptiFine', 11, `OptiFine_${mcVersion}_${ofType}_${ofPatch}.jar`);
        say('Скачиваем OptiFine ' + ofType + ' ' + ofPatch + '…');
        jar = await downloadOptifineInstaller(baseDir, mcVersion, ofType, ofPatch, log);
      }
      if (!jar || !fs.existsSync(jar)) throw new Error('Файл установщика OptiFine не найден');
      emit('OptiFine', 12);
      say('Установка OptiFine…');
      const opts = {};
      if (javaExe) opts.java = javaExe;
      versionId = await installOptifine(jar, folder, opts);
      resolvedLoaderVersion = opt;
    } else {
      throw new Error('Неизвестный загрузчик: ' + loader);
    }
    emit('Загрузчик', 15, '');
  }

  // 2. Библиотеки, нативы и ресурсы (ограниченный параллелизм + зеркала + проверка SHA-1)
  await installDependenciesCustom(versionId, folder, emit, log);

  emit('Готово', 100);
  say(`Установлено: ${versionId}`);
  return {
    versionId,
    loader,
    loaderVersion: resolvedLoaderVersion,
    mcVersion
  };
}

function offlineUuid(name) {
  const hash = crypto.createHash('md5').update('OfflinePlayer:' + name).digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

module.exports = {
  getManifest,
  findVersionMeta,
  getJavaMajor,
  listVersions,
  listLoaderVersions,
  installProfile,
  offlineUuid,
  httpText,
  UA
};
