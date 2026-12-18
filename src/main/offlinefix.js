'use strict';
// Офлайн-мультиплеер для старых версий Minecraft (1.16.x–1.17.x).
//
// Проблема: клиент 1.16/1.17 спрашивает права аккаунта у
// https://api.minecraftservices.com/privileges и блокирует кнопку «Сетевая игра»
// с текстом «Multiplayer is disabled. Please check your Microsoft account settings.»,
// если запрос не удался. У офлайн-аккаунта запрос всегда отклоняется (401), поэтому
// кнопка заблокирована при любом --userType (legacy/mojang/msa).
//
// Решение: подменяем в authlib класс
// com/mojang/authlib/yggdrasil/YggdrasilSocialInteractionsService (он делает этот
// запрос) на версию, которая всегда разрешает мультиплеер/чат (как штатный
// OfflineSocialInteractions). Патченые варианты компилируются заранее под конкретную
// версию authlib и лежат в src/assets/offline-fix. Оригинальный jar сохраняется рядом
// как «authlib-<версия>.jar.orig».
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const CLASS_ENTRY = 'com/mojang/authlib/yggdrasil/YggdrasilSocialInteractionsService.class';

// Патченые классы по версии authlib (папка libraries/com/mojang/authlib/<версия>).
// Добавлять сюда новые версии можно только вместе с соответствующим .class-файлом,
// скомпилированным против этой же версии authlib (интерфейс может отличаться).
const VARIANTS = {
  '2.1.28': 'YggdrasilSocialInteractionsService-2.1.28.class',
  '2.3.31': 'YggdrasilSocialInteractionsService-2.3.31.class'
};

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function assetsDir() {
  return path.join(__dirname, '..', 'assets', 'offline-fix');
}

function loadVariant(version) {
  const file = VARIANTS[version];
  if (!file) return null;
  try {
    return fs.readFileSync(path.join(assetsDir(), file));
  } catch (_) {
    return null;
  }
}

// Все authlib-jar из libraries/com/mojang/authlib/<версия>, для которых есть патч.
function findAuthlibJars(baseDir) {
  const root = path.join(baseDir, 'libraries', 'com', 'mojang', 'authlib');
  const out = [];
  let versions = [];
  try {
    versions = fs.readdirSync(root);
  } catch (_) {
    return out;
  }
  for (const version of versions) {
    const data = loadVariant(version);
    if (!data) continue;
    const dir = path.join(root, version);
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch (_) {
      continue;
    }
    for (const f of files) {
      if (/^authlib-.*\.jar$/.test(f)) out.push({ jar: path.join(dir, f), version, data });
    }
  }
  return out;
}

function patchOne(entry) {
  const zip = new AdmZip(entry.jar);
  const item = zip.getEntry(CLASS_ENTRY);
  if (!item) return { status: 'skip' };
  const current = item.getData();
  if (current.length === entry.data.length && sha1(current) === sha1(entry.data)) {
    return { status: 'ok' };
  }
  const backup = entry.jar + '.orig';
  try {
    if (!fs.existsSync(backup)) fs.copyFileSync(entry.jar, backup);
  } catch (e) {
    return { status: 'error', message: 'не удалось сохранить оригинал: ' + e.message };
  }
  zip.updateFile(CLASS_ENTRY, entry.data);
  zip.writeZip(entry.jar);
  try {
    fs.writeFileSync(entry.jar + '.lc-offline', sha1(entry.data));
  } catch (_) {}
  return { status: 'patched' };
}

// Патчит все подходящие authlib-jar. Возвращает { patched: [...], errors: [...] }.
function ensureOfflineMultiplayerPatch(baseDir) {
  const patched = [];
  const errors = [];
  for (const entry of findAuthlibJars(baseDir)) {
    const name = 'authlib-' + entry.version;
    try {
      const r = patchOne(entry);
      if (r.status === 'patched') patched.push(name);
      if (r.status === 'error') errors.push(name + ': ' + r.message);
    } catch (e) {
      errors.push(name + ': ' + e.message);
    }
  }
  return { patched, errors };
}

module.exports = { ensureOfflineMultiplayerPatch, CLASS_ENTRY };
