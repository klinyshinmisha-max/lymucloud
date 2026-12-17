'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const UA = 'LymuCloudLauncher/1.0.0 (+https://launcher.lymucloud.ru)';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let speedLimitBps = 0;
let winStart = Date.now();
let winBytes = 0;

function setSpeedLimit(kbPerSec) {
  speedLimitBps = Math.max(0, Number(kbPerSec) || 0) * 1024;
  winStart = Date.now();
  winBytes = 0;
}

async function throttleBytes(n) {
  if (!speedLimitBps) return;
  const now = Date.now();
  if (now - winStart >= 1000) {
    winStart = now;
    winBytes = 0;
  }
  winBytes += n;
  const targetMs = (winBytes / speedLimitBps) * 1000;
  const wait = targetMs - (Date.now() - winStart);
  if (wait > 10) await sleep(Math.min(wait, 5000));
}

function pacedStream(webBody) {
  return Readable.from((async function* () {
    const src = Readable.fromWeb(webBody);
    for await (const chunk of src) {
      await throttleBytes(chunk.length);
      yield chunk;
    }
  })());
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

async function fileMatches(dest, opts) {
  try {
    const st = fs.statSync(dest);
    if (!st.isFile()) return false;
    if (opts.size != null && opts.size >= 0 && st.size !== opts.size) return false;
    if (opts.sha1) {
      if (st.size === 0) return false;
      const h = await sha1File(dest);
      if (h !== opts.sha1) return false;
    } else if (st.size === 0) {
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

async function downloadOne(url, dest, opts = {}) {
  const timeoutMs = opts.timeoutMs || 60000;
  const tries = opts.tries || 4;
  const urls = (Array.isArray(url) ? url : [url]).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
  if (!urls.length) throw new Error('Нет ссылки для скачивания');
  if (await fileMatches(dest, opts)) return { skipped: true, dest };
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let lastErr = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const currentUrl = urls[(attempt - 1) % urls.length];
    const tmp = dest + '.part';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(currentUrl, {
        headers: { 'User-Agent': UA },
        signal: ctrl.signal,
        redirect: 'follow'
      });
      if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
      await pipeline(pacedStream(res.body), fs.createWriteStream(tmp));
      clearTimeout(timer);
      const st = fs.statSync(tmp);
      if (opts.size != null && opts.size >= 0 && st.size !== opts.size) throw new Error(`size mismatch ${st.size}/${opts.size}`);
      if (opts.sha1) {
        const h = await sha1File(tmp);
        if (h !== opts.sha1) throw new Error('sha1 mismatch');
      }
      if (st.size === 0 && opts.size !== 0) throw new Error('empty file');
      fs.renameSync(tmp, dest);
      return { ok: true, dest, attempts: attempt };
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
      try { fs.unlinkSync(tmp); } catch (_) {}
      if (attempt < tries) await sleep(300 * attempt);
    }
  }
  throw lastErr || new Error('download failed');
}

async function downloadQueue(items, concurrency, onProgress) {
  const total = items.length;
  let next = 0;
  let done = 0;
  let bytes = 0;
  const failed = [];
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= total) return;
      const it = items[i];
      try {
        await downloadOne(it.url, it.dest, it);
      } catch (e) {
        failed.push({ item: it, error: e });
      }
      done++;
      if (onProgress) onProgress(done, total, it);
    }
  };
  const n = Math.max(1, Math.min(concurrency || 8, total));
  await Promise.all(Array.from({ length: n }, worker));
  return { total, done, failed };
}

// Скачивает очередь с повторами для неудачных файлов (до 3 раундов)
async function downloadQueueRobust(items, concurrency, onProgress, log) {
  let pending = items;
  let failed = [];
  for (let round = 1; round <= 3 && pending.length; round++) {
    const r = await downloadQueue(pending, concurrency, onProgress);
    failed = r.failed;
    if (!failed.length) return { ok: true, failed: [] };
    log && log(`Не скачано файлов: ${failed.length} (раунд ${round}): ${failed[0].item.label} — ${failed[0].error && (failed[0].error.message || failed[0].error.code || failed[0].error)}${round < 3 ? ', повторяем…' : ''}`);
    pending = failed.map((f) => f.item);
  }
  return { ok: pending.length === 0, failed };
}

module.exports = { downloadOne, downloadQueue, downloadQueueRobust, fileMatches, sha1File, sleep, UA, setSpeedLimit, throttleBytes, pacedStream };
