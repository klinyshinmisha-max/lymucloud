'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const AdmZip = require('adm-zip');
const { pacedStream } = require('./downloader');

const UA = 'LymuCloudLauncher/1.0.0 (+https://launcher.lymucloud.ru)';
const MR = 'https://api.modrinth.com/v2';
const CF = 'https://api.curse.tools/v1/cf';

function mrLoader(loader) {
  switch (loader) {
    case 'fabric': return 'fabric';
    case 'quilt': return 'quilt';
    case 'forge': return 'forge';
    case 'neoforge': return 'neoforge';
    default: return null;
  }
}

function cfLoaderType(loader) {
  switch (loader) {
    case 'forge': return 1;
    case 'fabric': return 4;
    case 'quilt': return 5;
    case 'neoforge': return 6;
    default: return null;
  }
}

async function fetchJson(url, timeoutMs = 25000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    if (!res.ok) {
      const msg = (json && (json.error || json.message || (json.data && json.data.error))) || `HTTP ${res.status}`;
      throw new Error(String(typeof msg === 'string' ? msg : JSON.stringify(msg)));
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

async function downloadFile(url, dest, log, opts = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 180000);
  const tmp = dest + '.part';
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    await pipeline(pacedStream(res.body), fs.createWriteStream(tmp));
    if (opts.sha1) {
      const h = await sha1File(tmp);
      if (h.toLowerCase() !== String(opts.sha1).toLowerCase()) throw new Error('Файл повреждён (не совпала контрольная сумма)');
    }
    fs.renameSync(tmp, dest);
    const size = fs.statSync(dest).size;
    if (size === 0) throw new Error('Пустой файл');
    log && log(`Скачано: ${path.basename(dest)} (${(size / 1048576).toFixed(2)} МБ)`);
    return dest;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function isModdedLoader(loader) {
  return ['fabric', 'quilt', 'forge', 'neoforge'].includes(loader);
}

function safeJoin(root, rel) {
  const target = path.resolve(root, rel);
  const rootResolved = path.resolve(root);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    throw new Error('Недопустимый путь в архиве: ' + rel);
  }
  return target;
}

function extractOverrides(zip, prefix, destDir, log) {
  let count = 0;
  for (const entry of zip.getEntries()) {
    if (!entry.entryName.startsWith(prefix)) continue;
    const rel = entry.entryName.slice(prefix.length);
    if (!rel) continue;
    const target = safeJoin(destDir, rel);
    if (entry.isDirectory) {
      fs.mkdirSync(target, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, entry.getData());
      count++;
    }
  }
  if (count) log && log(`Распаковано файлов из сборки: ${count}`);
}

function searchModrinth({ query, type = 'mod', mcVersion, loader, category, offset = 0, limit = 40 }) {
  const isPack = type === 'modpack';
  const facets = [[`project_type:${type}`]];
  // Модпаки создают собственный профиль, поэтому их поиск не зависит от активного профиля.
  if (!isPack && mcVersion) facets.push([`versions:${mcVersion}`]);
  const l = mrLoader(loader);
  if (!isPack && l && mcVersion) facets.push([`categories:${l}`]);
  if (category && !isPack) facets.push([`categories:${category}`]);
  const lim = Math.max(1, Math.min(100, Number(limit) || 40));
  const off = Math.max(0, Number(offset) || 0);
  const url = `${MR}/search?query=${encodeURIComponent(query || '')}&limit=${lim}&offset=${off}&index=relevance&facets=${encodeURIComponent(JSON.stringify(facets))}`;
  return fetchJson(url).then((data) => (data.hits || []).map((h) => ({
    source: 'modrinth',
    id: h.project_id,
    title: h.title,
    description: h.description,
    icon: h.icon_url || '',
    downloads: h.downloads || 0,
    author: h.author || '',
    type: h.project_type || type,
    slug: h.slug || ''
  })));
}

function searchCurseForge({ query, type = 'mod', mcVersion, loader, offset = 0, limit = 40 }) {
  const isPack = type === 'modpack';
  const classId = isPack ? 4471 : 6;
  const lim = Math.max(1, Math.min(50, Number(limit) || 40));
  const off = Math.max(0, Number(offset) || 0);
  const params = new URLSearchParams({
    gameId: '432',
    classId: String(classId),
    searchFilter: query || '',
    sortField: '2',
    sortOrder: 'desc',
    pageSize: String(lim),
    index: String(off)
  });
  if (!isPack && mcVersion) {
    params.set('gameVersion', mcVersion);
    const lt = cfLoaderType(loader);
    if (lt) params.set('modLoaderType', String(lt));
  }
  return fetchJson(`${CF}/mods/search?${params.toString()}`).then((data) => (data.data || []).map((m) => ({
    source: 'curseforge',
    id: String(m.id),
    title: m.name,
    description: m.summary || '',
    icon: (m.logo && (m.logo.thumbnailUrl || m.logo.url)) || '',
    downloads: m.downloadCount || 0,
    author: (m.authors && m.authors[0] && m.authors[0].name) || '',
    type,
    slug: m.slug || ''
  })));
}

function chooseModrinthVersion(versions, profile, opts = {}) {
  if (!versions || !versions.length) return null;
  const forPack = !!opts.forPack;
  let list = [...versions];
  if (!forPack) {
    const l = profile && mrLoader(profile.loader);
    if (!l) return null;
    list = list.filter((v) => {
      const loaders = (v.loaders || []).map((x) => String(x).toLowerCase());
      const games = v.game_versions || [];
      return loaders.includes(l) && (!profile.mcVersion || games.includes(profile.mcVersion));
    });
    if (!list.length) return null;
  }
  const score = (v) => ((v.version_type || 'release') === 'release' ? 1 : 0);
  return list.sort((a, b) => score(b) - score(a) || String(b.date_published).localeCompare(String(a.date_published)))[0];
}

async function fetchModrinthVersions(projectId, profile) {
  const params = new URLSearchParams();
  const l = profile && profile.loader ? mrLoader(profile.loader) : null;
  if (l) params.set('loaders', JSON.stringify([l]));
  if (profile && profile.mcVersion) params.set('game_versions', JSON.stringify([profile.mcVersion]));
  const qs = params.toString();
  let versions = await fetchJson(`${MR}/project/${encodeURIComponent(projectId)}/version${qs ? '?' + qs : ''}`).catch(() => []);
  if ((!versions || !versions.length) && qs) {
    versions = await fetchJson(`${MR}/project/${encodeURIComponent(projectId)}/version`).catch(() => []);
  }
  return versions || [];
}

async function installModrinthFile(projectId, profile, profileDir, log, visited, depth = 0) {
  const key = 'mr:' + projectId;
  if (visited.has(key) || depth > 5) return [];
  visited.add(key);
  log && log(`Modrinth: ищем файл для ${projectId}…`);
  const versions = await fetchModrinthVersions(projectId, profile);
  const v = chooseModrinthVersion(versions, profile);
  if (!v) throw new Error(`Нет подходящей версии для Minecraft ${profile.mcVersion} (${profile.loader})`);
  const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
  if (!file || !file.url) throw new Error('Файл не найден');
  const target = safeJoin(path.join(profileDir, 'mods'), path.basename(file.filename));
  await downloadFile(file.url, target, log);
  const installed = [path.basename(file.filename)];
  for (const dep of v.dependencies || []) {
    if (dep.dependency_type !== 'required') continue;
    try {
      if (dep.version_id) {
        const dv = await fetchJson(`${MR}/version/${encodeURIComponent(dep.version_id)}`);
        const df = (dv.files || []).find((f) => f.primary) || (dv.files || [])[0];
        if (df && df.url) {
          const dkey = 'mrfile:' + dep.version_id;
          if (!visited.has(dkey)) {
            visited.add(dkey);
            const dt = safeJoin(path.join(profileDir, 'mods'), path.basename(df.filename));
            await downloadFile(df.url, dt, log);
            installed.push(path.basename(df.filename));
          }
        }
      } else if (dep.project_id) {
        const sub = await installModrinthFile(dep.project_id, profile, profileDir, log, visited, depth + 1);
        installed.push(...sub);
      }
    } catch (e) {
      log && log(`Зависимость не установлена: ${e.message}`);
    }
  }
  return installed;
}

async function installMrpackFile(zipPath, { baseDir, installToProfile, log }) {
  const zip = new AdmZip(zipPath);
  const entry = zip.getEntry('modrinth.index.json');
  if (!entry) throw new Error('В файле нет modrinth.index.json — это не .mrpack');
  const index = JSON.parse(zip.readAsText(entry));
  const deps = index.dependencies || {};
  const mcVersion = deps.minecraft;
  if (!mcVersion) throw new Error('В сборке не указана версия Minecraft');
  let loader = 'vanilla';
  let loaderVersion = null;
  if (deps['fabric-loader']) { loader = 'fabric'; loaderVersion = deps['fabric-loader']; }
  else if (deps['quilt-loader']) { loader = 'quilt'; loaderVersion = deps['quilt-loader']; }
  else if (deps['neoforge']) { loader = 'neoforge'; loaderVersion = deps['neoforge']; }
  else if (deps.forge) { loader = 'forge'; loaderVersion = deps.forge; }

  const packName = index.name || path.basename(zipPath, path.extname(zipPath));
  log && log(`Сборка «${packName}»: Minecraft ${mcVersion}, ${loader}${loaderVersion ? ' ' + loaderVersion : ''}`);
  const profile = await installToProfile({
    mcVersion,
    loader,
    loaderVersion,
    name: packName,
    source: 'modpack'
  });
  const profileDir = path.join(baseDir, 'profiles', profile.id);
  fs.mkdirSync(profileDir, { recursive: true });

  const files = (index.files || []).filter((f) => !(f.env && f.env.client === 'unsupported'));
  let i = 0;
  let installed = 0;
  let failed = 0;
  for (const f of files) {
    i++;
    const url = f.downloads && f.downloads[0];
    if (!url) { failed++; continue; }
    log && log(`Файлы сборки ${i}/${files.length}: ${path.basename(f.path)}`);
    try {
      const target = safeJoin(profileDir, f.path);
      await downloadFile(url, target, null, { sha1: f.hashes && f.hashes.sha1 });
      installed++;
    } catch (e) {
      failed++;
      log && log(`Не удалось скачать ${path.basename(f.path)}: ${e.message}`);
    }
  }
  extractOverrides(zip, 'overrides/', profileDir, log);
  extractOverrides(zip, 'client-overrides/', profileDir, log);
  return { profile, installed, failed, packName };
}

async function installModrinthProject({ projectId, projectType, profile, baseDir, log, installToProfile }) {
  if (projectType === 'modpack') {
    // Сборка сама создаёт профиль, активный профиль пользователя тут ни при чём.
    const versions = await fetchModrinthVersions(projectId, null);
    const v = chooseModrinthVersion(versions, null, { forPack: true });
    if (!v) throw new Error('Не найдена версия сборки');
    const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
    if (!file || !file.url) throw new Error('Файл сборки не найден');
    const tmp = path.join(baseDir, 'cache', 'modpacks', `${Date.now()}-${path.basename(file.filename || 'pack.mrpack')}`);
    await downloadFile(file.url, tmp, log, { sha1: file.hashes && file.hashes.sha1 });
    try {
      const res = await installMrpackFile(tmp, { baseDir, installToProfile, log });
      return { modpack: true, ...res };
    } finally {
      try { fs.unlinkSync(tmp); } catch (_) {}
    }
  }
  if (!profile) throw new Error('Сначала установите и выберите версию во вкладке «Версии»');
  if (!isModdedLoader(profile.loader)) {
    throw new Error('Моды можно устанавливать только в профиль Fabric, Quilt, Forge или NeoForge. Выберите модовый профиль или установите модпак.');
  }
  const profileDir = path.join(baseDir, 'profiles', profile.id);
  const files = await installModrinthFile(projectId, profile, profileDir, log, new Set());
  return { modpack: false, files };
}

function cfFileUrl(modId, file) {
  if (file.downloadUrl) return file.downloadUrl;
  const id = Number(file.id);
  return `https://mediafilez.forgecdn.net/files/${Math.floor(id / 1000)}/${id % 1000}/${encodeURIComponent(file.fileName)}`;
}

function pickCfFile(files, profile, opts = {}) {
  if (!files || !files.length) return null;
  const forPack = !!opts.forPack;
  let list = [...files];
  if (!forPack) {
    const mc = profile && String(profile.mcVersion || '').toLowerCase();
    const loaderNames = { forge: 'forge', fabric: 'fabric', quilt: 'quilt', neoforge: 'neoforge' };
    const lname = profile && loaderNames[profile.loader] ? loaderNames[profile.loader] : null;
    if (!lname) return null;
    list = list.filter((f) => {
      const gv = (f.gameVersions || []).map((g) => String(g).toLowerCase());
      return (!mc || gv.includes(mc)) && gv.includes(lname);
    });
    if (!list.length) return null;
  }
  const score = (f) => (f.releaseType === 1 ? 1 : 0);
  return list.sort((a, b) => score(b) - score(a) || String(b.fileDate || '').localeCompare(String(a.fileDate || '')))[0];
}

async function cfGetFile(modId, fileId) {
  const data = await fetchJson(`${CF}/mods/${modId}/files/${fileId}`);
  return data.data || data;
}

async function installCurseForgeModFile(modId, profile, profileDir, log, visited, depth = 0) {
  const key = 'cf:' + modId;
  if (visited.has(key) || depth > 4) return [];
  visited.add(key);
  log && log(`CurseForge: ищем файл мода #${modId}…`);
  const list = await fetchJson(`${CF}/mods/${modId}/files?index=0&pageSize=50`);
  const file = pickCfFile(list.data || [], profile);
  if (!file) throw new Error(`Нет подходящего файла для Minecraft ${profile.mcVersion} (${profile.loader})`);
  const target = safeJoin(path.join(profileDir, 'mods'), path.basename(file.fileName));
  await downloadFile(cfFileUrl(modId, file), target, log);
  const installed = [path.basename(file.fileName)];
  for (const dep of file.dependencies || []) {
    if (dep.relationType !== 3) continue;
    try {
      const sub = await installCurseForgeModFile(dep.modId, profile, profileDir, log, visited, depth + 1);
      installed.push(...sub);
    } catch (e) {
      log && log(`Зависимость не установлена: ${e.message}`);
    }
  }
  return installed;
}

async function installCurseForgeZipFile(zipPath, { baseDir, installToProfile, log }) {
  const zip = new AdmZip(zipPath);
  let manifest = null;
  for (const name of ['manifest.json', 'modlist.html']) {
    const e = zip.getEntry(name);
    if (name === 'manifest.json' && e) { manifest = JSON.parse(zip.readAsText(e)); break; }
  }
  if (!manifest) throw new Error('В архиве нет manifest.json — это не сборка CurseForge');
  const mc = manifest.minecraft || {};
  const mcVersion = mc.version;
  if (!mcVersion) throw new Error('В сборке не указана версия Minecraft');
  const ml = (mc.modLoaders || []).find((x) => x.primary) || (mc.modLoaders || [])[0] || { id: '' };
  const mlId = String(ml.id || '');
  let loader = 'vanilla';
  let loaderVersion = null;
  if (mlId.startsWith('forge-')) { loader = 'forge'; loaderVersion = mlId.slice(6); }
  else if (mlId.startsWith('neoforge-')) { loader = 'neoforge'; loaderVersion = mlId.slice(9); }
  else if (mlId.startsWith('fabric-')) { loader = 'fabric'; loaderVersion = mlId.slice(7); }
  else if (mlId.startsWith('quilt-')) { loader = 'quilt'; loaderVersion = mlId.slice(6); }
  const packName = manifest.name || path.basename(zipPath, path.extname(zipPath));
  log && log(`Сборка «${packName}»: Minecraft ${mcVersion}, ${loader}${loaderVersion ? ' ' + loaderVersion : ''}`);
  const prof = await installToProfile({ mcVersion, loader, loaderVersion, name: packName, source: 'modpack' });
  const profileDir = path.join(baseDir, 'profiles', prof.id);
  fs.mkdirSync(profileDir, { recursive: true });
  const files = manifest.files || [];
  let i = 0;
  const failed = [];
  for (const f of files) {
    i++;
    try {
      const info = await cfGetFile(f.projectID, f.fileID);
      const target = safeJoin(path.join(profileDir, 'mods'), path.basename(info.fileName));
      log && log(`Сборка ${i}/${files.length}: ${info.fileName}`);
      await downloadFile(cfFileUrl(f.projectID, info), target, null);
    } catch (e) {
      failed.push(`${f.projectID}/${f.fileID}: ${e.message}`);
      log && log(`Пропущен файл сборки ${f.projectID}/${f.fileID}: ${e.message}`);
    }
  }
  extractOverrides(zip, (manifest.overrides || 'overrides') + '/', profileDir, log);
  return { modpack: true, profile: prof, installed: files.length - failed.length, failed: failed.length, packName };
}

async function installCurseForgeProject({ projectId, projectType, profile, baseDir, log, installToProfile }) {
  if (projectType === 'modpack') {
    const list = await fetchJson(`${CF}/mods/${projectId}/files?index=0&pageSize=50`);
    const file = pickCfFile(list.data || [], null, { forPack: true });
    if (!file) throw new Error('Файл сборки не найден');
    const tmp = path.join(baseDir, 'cache', 'modpacks', `${Date.now()}-${path.basename(file.fileName || 'pack.zip')}`);
    await downloadFile(cfFileUrl(projectId, file), tmp, log);
    try {
      return await installCurseForgeZipFile(tmp, { baseDir, installToProfile, log });
    } finally {
      try { fs.unlinkSync(tmp); } catch (_) {}
    }
  }
  if (!profile) throw new Error('Сначала установите и выберите версию во вкладке «Версии»');
  if (!isModdedLoader(profile.loader)) {
    throw new Error('Моды можно устанавливать только в профиль Fabric, Quilt, Forge или NeoForge. Выберите модовый профиль или установите модпак.');
  }
  const profileDir = path.join(baseDir, 'profiles', profile.id);
  const files = await installCurseForgeModFile(String(projectId), profile, profileDir, log, new Set());
  return { modpack: false, files };
}

function listProfileMods(profile, baseDir) {
  const modsDir = path.join(baseDir, 'profiles', profile.id, 'mods');
  if (!fs.existsSync(modsDir)) return [];
  return fs.readdirSync(modsDir).filter((f) => fs.statSync(path.join(modsDir, f)).isFile()).map((f) => ({
    name: f,
    size: fs.statSync(path.join(modsDir, f)).size
  }));
}

function removeProfileMod(profile, baseDir, fileName) {
  const base = path.resolve(baseDir, 'profiles', profile.id, 'mods');
  const target = path.resolve(base, fileName);
  if (!target.startsWith(base + path.sep)) throw new Error('Недопустимое имя файла');
  if (fs.existsSync(target)) fs.unlinkSync(target);
  return true;
}

// Разбор ссылки на мод/модпак Modrinth или CurseForge.
async function resolveModUrl(link) {
  let url;
  try {
    url = new URL(String(link || '').trim());
  } catch (_) {
    throw new Error('Некорректная ссылка');
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'modrinth.com') {
    const m = url.pathname.match(/^\/(mod|plugin|modpack|datapack)\/([^/?#]+)/i);
    if (!m) throw new Error('Не удалось распознать ссылку Modrinth');
    return { source: 'modrinth', id: m[2], type: m[1].toLowerCase() === 'modpack' ? 'modpack' : 'mod' };
  }
  if (host === 'curseforge.com') {
    const m = url.pathname.match(/^\/minecraft\/(mc-mods|modpacks|bukkit-plugins|worlds|texture-packs|customization)\/([^/?#]+)/i);
    if (!m) throw new Error('Не удалось распознать ссылку CurseForge');
    const isPack = m[1].toLowerCase() === 'modpacks';
    const params = new URLSearchParams({
      gameId: '432',
      classId: isPack ? '4471' : '6',
      slug: m[2],
      pageSize: '5',
      index: '0'
    });
    const data = await fetchJson(`${CF}/mods/search?${params.toString()}`);
    const found = (data.data || []).find((x) => String(x.slug || '').toLowerCase() === m[2].toLowerCase()) || (data.data || [])[0];
    if (!found) throw new Error('Мод или сборка с такой ссылкой не найдены на CurseForge');
    return { source: 'curseforge', id: String(found.id), type: isPack ? 'modpack' : 'mod' };
  }
  throw new Error('Поддерживаются ссылки modrinth.com и curseforge.com');
}

/* ============================================================
   БУСТ FPS — готовая оптимизированная сборка модов (Fabric)
   ============================================================ */

// Только оптимизация и улучшение FPS. Все моды есть на Modrinth и подбираются
// автоматически под версию Minecraft; чего нет под выбранную версию — пропускается.
const FPS_BOOST_MODS = [
  { slug: 'fabric-api', name: 'Fabric API' },
  { slug: 'sodium', name: 'Sodium' },
  { slug: 'lithium', name: 'Lithium' },
  { slug: 'phosphor', name: 'Phosphor' },
  { slug: 'ferrite-core', name: 'FerriteCore' },
  { slug: 'krypton', name: 'Krypton' },
  { slug: 'entityculling', name: 'EntityCulling' },
  { slug: 'immediatelyfast', name: 'ImmediatelyFast' },
  { slug: 'memoryleakfix', name: 'MemoryLeakFix' }
];

async function installFpsBoostMods({ profile, baseDir, log }) {
  if (!profile || !profile.id) throw new Error('Нет профиля для установки буста');
  const modsDir = path.join(baseDir, 'profiles', profile.id, 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  const installed = [];
  const skipped = [];
  for (const mod of FPS_BOOST_MODS) {
    try {
      const versions = await fetchModrinthVersions(mod.slug, profile);
      const v = chooseModrinthVersion(versions, profile);
      if (!v) {
        skipped.push(mod.name);
        log && log(`Буст FPS: ${mod.name} — нет версии для Minecraft ${profile.mcVersion}, пропускаем`);
        continue;
      }
      const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
      if (!file || !file.url) {
        skipped.push(mod.name);
        continue;
      }
      const target = path.join(modsDir, path.basename(file.filename));
      const sha1 = file.hashes && file.hashes.sha1;
      log && log(`Буст FPS: ${mod.name} ${v.version_number || ''}`.trim());
      await downloadFile(file.url, target, null, { sha1 });
      installed.push(mod.name);
    } catch (e) {
      skipped.push(mod.name);
      log && log(`Буст FPS: ${mod.name} — ошибка: ${e.message}`);
    }
  }
  return { installed, skipped };
}

module.exports = {
  searchModrinth,
  searchCurseForge,
  installModrinthProject,
  installCurseForgeProject,
  installCurseForgeZipFile,
  installMrpackFile,
  listProfileMods,
  removeProfileMod,
  resolveModUrl,
  installFpsBoostMods,
  FPS_BOOST_MODS
};
