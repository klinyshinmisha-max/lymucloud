'use strict';
// Discord Rich Presence для лаунчера: прямая работа по IPC-пайпу Discord, без зависимостей.
// Активность полностью необязательна: любые ошибки глушатся, лаунчер работает и без Discord.
const net = require('net');
const path = require('path');

const CLIENT_ID = '1478858607356547082'; // приложение LymuCloud (OAuth/бот сайта)

let socket = null;
let ready = false;
let connecting = false;
let retryTimer = null;
let pending = undefined; // последняя желаемая активность: объект / null (очистить) / undefined (не задана)
let nonce = 0;
let rxBuf = Buffer.alloc(0);

function pipePath(i) {
  if (process.platform === 'win32') return '\\\\?\\pipe\\discord-ipc-' + i;
  const base =
    (process.platform === 'darwin'
      ? process.env.TMPDIR
      : process.env.XDG_RUNTIME_DIR || process.env.TMPDIR) || '/tmp';
  return path.join(base, 'discord-ipc-' + i);
}

function send(op, payload) {
  if (!socket || !socket.writable) return false;
  try {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(body.length, 4);
    socket.write(Buffer.concat([head, body]));
    return true;
  } catch (_) {
    return false;
  }
}

function flush() {
  if (!ready || pending === undefined) return;
  send(1, {
    cmd: 'SET_ACTIVITY',
    args: { pid: process.pid, activity: pending },
    nonce: String(++nonce)
  });
}

function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (pending !== undefined) connect(0);
  }, 30000);
  if (retryTimer.unref) retryTimer.unref();
}

function handleFrame(json) {
  if (json && json.evt === 'READY') {
    ready = true;
    flush();
  }
}

function connect(index) {
  if (socket || connecting) return;
  if (index > 9) {
    scheduleRetry();
    return;
  }
  connecting = true;
  const sock = net.connect(pipePath(index));
  sock.once('connect', () => {
    connecting = false;
    socket = sock;
    ready = false;
    rxBuf = Buffer.alloc(0);
    send(0, { v: 1, client_id: CLIENT_ID });
  });
  sock.once('error', () => {
    connecting = false;
    try { sock.destroy(); } catch (_) {}
    if (socket === sock) socket = null;
    connect(index + 1);
  });
  sock.on('close', () => {
    if (socket === sock) {
      socket = null;
      ready = false;
    }
    if (pending !== undefined) scheduleRetry();
  });
  sock.on('data', (chunk) => {
    rxBuf = Buffer.concat([rxBuf, chunk]);
    while (rxBuf.length >= 8) {
      const len = rxBuf.readInt32LE(4);
      if (rxBuf.length < 8 + len) break;
      try {
        handleFrame(JSON.parse(rxBuf.slice(8, 8 + len).toString('utf8')));
      } catch (_) {}
      rxBuf = rxBuf.slice(8 + len);
    }
  });
}

// Запуск: подключаемся к Discord (если он не запущен — тихо повторим позже).
function start() {
  try {
    connect(0);
  } catch (_) {}
}

// Установить активность. clearActivity() передаёт null.
function setActivity(activity) {
  pending = activity || null;
  if (!socket) {
    connect(0);
    return;
  }
  if (ready) flush();
}

function clearActivity() {
  setActivity(null);
}

function stop() {
  try {
    if (socket) socket.destroy();
  } catch (_) {}
  socket = null;
  ready = false;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

module.exports = { start, setActivity, clearActivity, stop, CLIENT_ID };
