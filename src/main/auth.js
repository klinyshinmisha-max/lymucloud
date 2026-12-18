'use strict';
const crypto = require('crypto');
const { MicrosoftAuthenticator } = require('@xmcl/user');
const { offlineUuid, UA } = require('./minecraft');

function sanitizeName(input) {
  let n = String(input || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
  if (n.length < 3) n = (n + 'Player').slice(0, 16);
  return n;
}

function validOfflineName(input) {
  return /^[A-Za-z0-9_]{3,16}$/.test(String(input || ''));
}

function newId() {
  return crypto.randomUUID();
}

function makeOfflineAccount(nickname) {
  if (!validOfflineName(nickname)) {
    throw new Error('Никнейм: 3–16 символов, только латинские буквы, цифры и _');
  }
  const name = String(nickname);
  return {
    id: newId(),
    type: 'offline',
    name,
    uuid: offlineUuid(name),
    accessToken: crypto.randomUUID().replace(/-/g, ''),
    createdAt: Date.now()
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
      throw new Error('Сервер не ответил вовремя. Проверьте подключение к интернету и попробуйте ещё раз.');
    }
    throw new Error('Не удалось подключиться к серверу. Проверьте подключение к интернету.');
  } finally {
    clearTimeout(timer);
  }
}

async function msDeviceCodeStart(clientId) {
  if (!clientId || !clientId.trim()) {
    throw new Error('Укажите Azure Client ID в настройках (раздел «Аккаунты» или «Настройки»)');
  }
  const body = new URLSearchParams({
    client_id: clientId.trim(),
    scope: 'XboxLive.signin offline_access'
  });
  const res = await fetchWithTimeout('https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error_description || json.error || 'Не удалось начать вход Microsoft');
  return {
    device_code: json.device_code,
    user_code: json.user_code,
    verification_uri: json.verification_uri || 'https://microsoft.com/link',
    interval: Math.max(3, Number(json.interval) || 5),
    expires_in: Number(json.expires_in) || 900
  };
}

async function msPollOnce(clientId, deviceCode) {
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    client_id: clientId.trim(),
    device_code: deviceCode
  });
  const res = await fetchWithTimeout('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  }, 15000);
  const json = await res.json().catch(() => ({}));
  if (res.ok && json.access_token) return { ok: true, tokens: json };
  return { ok: false, error: json.error || 'unknown', description: json.error_description || '' };
}

function formatUuid(raw) {
  const hex = String(raw || '').replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function fetchMinecraftProfile(accessToken) {
  const res = await fetchWithTimeout('https://api.minecraftservices.com/minecraft/profile', {
    headers: {
      Authorization: 'Bearer ' + accessToken,
      Accept: 'application/json',
      'User-Agent': UA
    }
  }, 15000);
  let json = null;
  const text = await res.text();
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    if (res.status === 404) throw new Error('У этого аккаунта Microsoft нет профиля Minecraft — игра не куплена или профиль ещё не создан.');
    if (res.status === 401 || res.status === 403) throw new Error('Minecraft отклонил вход. Войдите в аккаунт Microsoft заново.');
    throw new Error(`Не удалось получить профиль Minecraft (HTTP ${res.status})`);
  }
  const uuid = formatUuid(json && json.id);
  if (!uuid) throw new Error('Minecraft вернул некорректный профиль игрока.');
  return { uuid, name: sanitizeName(json.name), rawName: json.name };
}

async function msExchangeForMinecraft(msTokens) {
  const authenticator = new MicrosoftAuthenticator();
  const token = await authenticator.acquireXBoxToken(msTokens.access_token);
  const xsts = token.minecraftXstsResponse;
  const xui = xsts && xsts.DisplayClaims && xsts.DisplayClaims.xui && xsts.DisplayClaims.xui[0];
  if (!xui) throw new Error('Xbox не вернул профиль');
  const mc = await authenticator.loginMinecraftWithXBox(xui.uhs, xsts.Token);
  const profile = await fetchMinecraftProfile(mc.access_token);
  const expiresIn = Number(mc.expires_in) || 86400;
  return {
    id: newId(),
    type: 'microsoft',
    name: sanitizeName(profile.rawName || profile.name || mc.username),
    uuid: profile.uuid,
    accessToken: mc.access_token,
    expiresAt: Date.now() + expiresIn * 1000,
    refreshToken: msTokens.refresh_token || null,
    msAccessToken: msTokens.access_token,
    xuid: xui.xid || null,
    createdAt: Date.now()
  };
}

async function msRefresh(refreshToken, clientId) {
  if (!refreshToken || !clientId) throw new Error('Нет refresh token');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId.trim(),
    refresh_token: refreshToken,
    scope: 'XboxLive.signin offline_access'
  });
  const res = await fetchWithTimeout('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) throw new Error(json.error_description || 'Не удалось обновить токен Microsoft');
  return json;
}

/* ============================================================
   ELY.BY (Yggdrasil-совместимая авторизация)
   ============================================================ */

function elyErrorMessage(json, status) {
  const msg = String((json && (json.errorMessage || json.error)) || '');
  if (/invalid credentials/i.test(msg)) return 'Неверный ник/e-mail или пароль Ely.by.';
  if (/account not found/i.test(msg)) return 'Аккаунт Ely.by с таким ником/почтой не найден.';
  if (/not (confirmed|verified|activated)/i.test(msg)) return 'Почта на Ely.by не подтверждена — подтвердите её на сайте ely.by и попробуйте снова.';
  if (/two.?factor|totp|2fa/i.test(msg)) return 'На аккаунте Ely.by включена двухэтапная защита — отключите её в настройках ely.by или используйте пароль приложения.';
  if (/banned|blocked/i.test(msg)) return 'Этот аккаунт Ely.by заблокирован.';
  if (status === 401 || status === 403) return 'Ely.by отклонил вход — проверьте ник/e-mail и пароль.';
  return msg || `Ely.by вернул ошибку (HTTP ${status || '—'})`;
}

async function elyPost(pathname, body) {
  const res = await fetchWithTimeout('https://authserver.ely.by' + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify(body)
  }, 20000);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(elyErrorMessage(json, res.status));
  return json;
}

// Вход по нику/почте и паролю. Возвращает аккаунт лаунчера (type: 'elyby').
async function elyAuthenticate(username, password) {
  const user = String(username || '').trim();
  if (!user) throw new Error('Укажите ник или e-mail Ely.by');
  if (!password) throw new Error('Укажите пароль Ely.by');
  const clientToken = crypto.randomUUID().replace(/-/g, '');
  const json = await elyPost('/auth/authenticate', {
    username: user,
    password: String(password),
    clientToken,
    requestUser: true
  });
  const profile = json && json.selectedProfile;
  if (!json.accessToken || !profile || !profile.name) {
    throw new Error('Ely.by не вернул профиль игрока — в аккаунте нет персонажа? Зайдите на ely.by и создайте персонажа.');
  }
  return {
    id: newId(),
    type: 'elyby',
    name: sanitizeName(profile.name),
    uuid: formatUuid(profile.id) || profile.id,
    accessToken: json.accessToken,
    clientToken: json.clientToken || clientToken,
    email: /@/.test(user) ? user : null,
    createdAt: Date.now()
  };
}

// Тихое обновление токена Ely.by (не требует пароля). null — если не получилось.
async function elyRefresh(account) {
  try {
    const json = await elyPost('/auth/refresh', {
      accessToken: account.accessToken,
      clientToken: account.clientToken,
      requestUser: true
    });
    if (!json || !json.accessToken) return null;
    return {
      ...account,
      accessToken: json.accessToken,
      clientToken: json.clientToken || account.clientToken
    };
  } catch (_) {
    return null;
  }
}

module.exports = {
  sanitizeName,
  validOfflineName,
  makeOfflineAccount,
  msDeviceCodeStart,
  msPollOnce,
  msExchangeForMinecraft,
  fetchMinecraftProfile,
  msRefresh,
  elyAuthenticate,
  elyRefresh
};
