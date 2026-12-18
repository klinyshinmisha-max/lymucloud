'use strict';
// Поддержка аккаунтов Ely.by (ely.by).
//
// Игра не умеет работать с чужими системами авторизации напрямую, поэтому запускаем её
// с агентом authlib-injector (https://github.com/yushijinhun/authlib-injector): он подменяет
// адреса авторизации и сессий в authlib на Ely.by, благодаря чему работают вход, скины
// и мультиплеер на серверах с поддержкой Ely.by.
const fs = require('fs');
const path = require('path');
const { downloadOne } = require('./downloader');

const INJECTOR_VERSION = '1.2.8';
const INJECTOR_URL = `https://github.com/yushijinhun/authlib-injector/releases/download/v${INJECTOR_VERSION}/authlib-injector-${INJECTOR_VERSION}.jar`;

// API-адрес Ely.by для authlib-injector (по документации docs.ely.by это алиас «ely.by»).
const ELY_API = 'https://authserver.ely.by/api/authlib-injector';
// База Yggdrasil-авторизации Ely.by.
const ELY_AUTH = 'https://authserver.ely.by';
// Скины/плащи Ely.by.
const ELY_SKINS = 'https://skinsystem.ely.by';
const ELY_SITE = 'https://ely.by';

function isZipHeader(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(2);
    fs.readSync(fd, buf, 0, 2, 0);
    fs.closeSync(fd);
    return buf[0] === 0x50 && buf[1] === 0x4b; // «PK»
  } catch (_) {
    return false;
  }
}

// Скачивает authlib-injector в кэш лаунчера (один раз) и возвращает путь к jar.
async function ensureAuthlibInjector(baseDir, log) {
  const dir = path.join(baseDir, 'cache');
  fs.mkdirSync(dir, { recursive: true });
  const jar = path.join(dir, `authlib-injector-${INJECTOR_VERSION}.jar`);
  if (fs.existsSync(jar) && fs.statSync(jar).size > 100 * 1024 && isZipHeader(jar)) return jar;
  log && log('Ely.by: скачиваем authlib-injector…');
  await downloadOne(INJECTOR_URL, jar, { tries: 4, timeoutMs: 180000 });
  if (!isZipHeader(jar) || fs.statSync(jar).size < 100 * 1024) {
    try { fs.unlinkSync(jar); } catch (_) {}
    throw new Error('authlib-injector скачался повреждённым — попробуйте ещё раз');
  }
  log && log('Ely.by: authlib-injector готов');
  return jar;
}

module.exports = {
  ensureAuthlibInjector,
  INJECTOR_VERSION,
  ELY_API,
  ELY_AUTH,
  ELY_SKINS,
  ELY_SITE
};
