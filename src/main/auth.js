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

async function loginLymuCloud(email, password) {
  const cleanEmail = String(email || '').trim();
  const res = await fetchWithTimeout('https://lymucloud.ru/api/auth/sign-in/email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': UA,
      'Origin': 'https://lymucloud.ru',
      'Referer': 'https://lymucloud.ru/login'
    },
    body: JSON.stringify({ email: cleanEmail, password: String(password || '') })
  });
  let json = null;
  const text = await res.text();
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    const raw = String((json && (json.message || json.error)) || `HTTP ${res.status}`);
    let msg = raw;
    if (/invalid email or password/i.test(raw)) msg = 'Неверный email или пароль LymuCloud';
    else if (/banned/i.test(raw)) msg = 'Аккаунт LymuCloud заблокирован';
    else if (/too many|rate limit/i.test(raw)) msg = 'Слишком много попыток входа. Попробуйте позже.';
    else if (res.status >= 500) msg = 'Сервер LymuCloud временно недоступен. Попробуйте позже.';
    throw new Error(msg);
  }
  if (json && json.twoFactorRedirect) {
    throw new Error('У аккаунта LymuCloud включена двухфакторная аутентификация. Войдите на сайте lymucloud.ru или отключите 2FA для входа из лаунчера.');
  }
  const user = (json && json.user) || {};
  if (!user.id && !user.email) {
    throw new Error('Сервер LymuCloud вернул неожиданный ответ. Попробуйте позже.');
  }
  const name = sanitizeName(user.username || user.name || cleanEmail.split('@')[0]);
  return {
    id: newId(),
    type: 'lymucloud',
    name,
    uuid: offlineUuid(name),
    accessToken: crypto.randomUUID().replace(/-/g, ''),
    email: user.email || cleanEmail,
    lymuUserId: user.id || null,
    lymuName: user.name || user.username || name,
    createdAt: Date.now()
  };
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

module.exports = {
  sanitizeName,
  validOfflineName,
  makeOfflineAccount,
  loginLymuCloud,
  msDeviceCodeStart,
  msPollOnce,
  msExchangeForMinecraft,
  fetchMinecraftProfile,
  msRefresh
};
