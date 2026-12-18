'use strict';

const api = window.launcher;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const AIKAR_FLAGS = '-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4 -XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 -XX:G1RSetUpdatingPauseTimePercent=5 -XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem -XX:MaxTenuringThreshold=1';

let S = null;
let game = { status: 'idle', message: '', pid: null };
let install = { installing: false, progress: { stage: '', pct: 0, name: '' }, log: [], lastOk: null };
let versions = {
  loaded: false, query: '', items: [], latest: null,
  selected: null, loader: 'vanilla', loaders: [], loaderVersion: '',
  loadingLoaders: false, loadersCache: {}, listLoading: false, reqId: 0
};
let boost = { enabled: false };
let modsState = {
  tab: 'catalog', source: 'modrinth', type: 'mod', category: '', query: '', results: [],
  searching: false, loadingMore: false, installingId: null, installed: [], meta: null,
  offset: 0, limit: 40, hasMore: false, reqId: 0,
  statusText: '', statusKind: ''
};
let msAuth = { active: false, code: '', uri: 'https://microsoft.com/link', status: '', statusKind: '' };
let modalStack = [];
let statsTimer = null;
let updateInfo = null;
let updateDismissed = false;
let updateDownloading = false;
let updateReady = false;

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function fmtNum(n) {
  const num = Number(n) || 0;
  try { return num.toLocaleString('ru-RU'); } catch (_) { return String(num); }
}
function fmtDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
  } catch (_) { return String(iso).slice(0, 10); }
}
function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return b + ' Б';
  if (b < 1048576) return (b / 1024).toFixed(0) + ' КБ';
  return (b / 1048576).toFixed(1) + ' МБ';
}
function fmtShortTime(ms) {
  const total = Math.floor(Math.max(0, Number(ms) || 0) / 1000);
  if (total < 60) return total + 'с';
  const m = Math.floor(total / 60);
  if (m < 60) return m + 'м ' + (total % 60) + 'с';
  const h = Math.floor(m / 60);
  return h + 'ч ' + (m % 60) + 'м';
}
function typeLabel(t) {
  switch (t) {
    case 'release': return 'Релиз';
    case 'snapshot': return 'Снапшот';
    case 'old_beta': return 'Beta';
    case 'old_alpha': return 'Alpha';
    default: return t || '';
  }
}
function loaderLabel(id) {
  return (S && S.loaders && S.loaders[id]) || id || '';
}
function acctTypeLabel(t) {
  if (t === 'microsoft') return 'Microsoft';
  if (t === 'elyby') return 'Ely.by';
  return 'Офлайн';
}
function plural(n, one, few, many) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}
function activeProfile() {
  if (!S) return null;
  return S.config.profiles.find((p) => p.id === S.config.activeProfileId) || null;
}
function activeAccount() {
  if (!S) return null;
  return S.config.accounts.find((a) => a.id === S.config.activeAccountId) || null;
}
function toast(msg, kind = 'info', ms = 3800) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = String(msg);
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    el.style.transition = 'opacity .2s, transform .2s';
    setTimeout(() => el.remove(), 220);
  }, ms);
}

/* ============================================================
   MODALS
   ============================================================ */
function openModal(id) {
  const ov = document.getElementById(id);
  if (!ov) return;
  modalStack = modalStack.filter((x) => x !== id);
  modalStack.push(id);
  ov.classList.remove('hidden');
  if (id === 'ovSettings') { renderSettings(); startStatsTicker(); }
  if (id === 'ovAccounts') renderAccountsModal();
  if (id === 'ovVersions') {
    renderVersionList();
    renderVersionSide();
  }
  if (id === 'ovAddons') {
    openAddonsModal();
  }
}
function closeModal(id) {
  const ov = document.getElementById(id);
  if (!ov) return;
  ov.classList.add('hidden');
  modalStack = modalStack.filter((x) => x !== id);
  if (id === 'ovSettings') stopStatsTicker();
}
function closeTopModal() {
  if (!modalStack.length) return;
  const top = modalStack[modalStack.length - 1];
  if (top === 'ovUpdate' && updateDownloading) return;
  if (top === 'ovUpdate') { updateDismissed = true; }
  closeModal(top);
}

/* ============================================================
   MAIN VIEW
   ============================================================ */
// Аватарка аккаунта: голова со скина. Офлайн/Microsoft — через mc-heads (для неизвестных
// ников сервис отдаёт голову Стива/Алекса), Ely.by — скин из скиновой системы Ely.by,
// нарисованный на canvas (если скина нет — голова Стива).
function paintAvatar(el, acc) {
  if (!el) return;
  el.className = 'dd-ava' + (acc && acc.type === 'microsoft' ? ' ms' : '');
  el.style.background = '';
  el.style.color = '';
  el.innerHTML = '';
  if (!acc) {
    el.textContent = '?';
    el.style.background = 'rgba(255,255,255,.08)';
    el.style.color = 'rgba(255,255,255,.5)';
    return;
  }
  const fallback = () => {
    const img = document.createElement('img');
    img.className = 'dd-ava-img';
    img.alt = '';
    img.src = 'https://mc-heads.net/avatar/MHF_Steve/48';
    img.onerror = () => {
      img.remove();
      el.textContent = String(acc.name || '?').slice(0, 1).toUpperCase();
    };
    el.appendChild(img);
  };
  if (acc.customSkin) {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    canvas.className = 'dd-ava-cv';
    el.appendChild(canvas);
    const tex = new Image();
    tex.onload = () => {
      try {
        const f = tex.width / 64;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tex, 8 * f, 8 * f, 8 * f, 8 * f, 0, 0, 8, 8);
        if (tex.height >= 64) ctx.drawImage(tex, 40 * f, 8 * f, 8 * f, 8 * f, 0, 0, 8, 8);
      } catch (_) {
        canvas.remove();
        fallback();
      }
    };
    tex.onerror = () => {
      canvas.remove();
      fallback();
    };
    tex.src = acc.customSkin;
    return;
  }
  if (acc.type === 'elyby') {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    canvas.className = 'dd-ava-cv';
    el.appendChild(canvas);
    const skin = new Image();
    skin.onload = () => {
      try {
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(skin, 8, 8, 8, 8, 0, 0, 8, 8);
        if (skin.width >= 64 && skin.height >= 64) ctx.drawImage(skin, 40, 8, 8, 8, 0, 0, 8, 8);
      } catch (_) {
        canvas.remove();
        fallback();
      }
    };
    skin.onerror = () => {
      canvas.remove();
      fallback();
    };
    skin.src = 'https://skinsystem.ely.by/skins/' + encodeURIComponent(acc.name || '') + '.png';
    return;
  }
  const idPart = acc.type === 'microsoft' && acc.uuid
    ? String(acc.uuid).replace(/-/g, '')
    : String(acc.name || '');
  const img = document.createElement('img');
  img.className = 'dd-ava-img';
  img.alt = '';
  img.src = 'https://mc-heads.net/avatar/' + encodeURIComponent(idPart) + '/48';
  img.onerror = () => { img.remove(); el.textContent = String(acc.name || '?').slice(0, 1).toUpperCase(); };
  el.appendChild(img);
}
/* ============================================================
   СКИН-СЦЕНА: 3D-фигурка игрока на canvas (без внешних библиотек).
   Кубоиды рисуем в косоугольной проекции (видны фронт, верх и правый бок),
   анимации: лёгкое «дыхание» постоянно + случайное действие каждые 15 секунд.
   ============================================================ */
const SkinStage = (() => {
  const U = 10;                        // масштаб: px на единицу модели
  const YAW = 5 * Math.PI / 180;       // почти строго спереди, как модель в инвентаре игры
  const COSY = Math.cos(YAW), SINY = Math.sin(YAW);
  const CAMD = 900;                    // «длинный объектив»: без перекоса, линии ровные
  const OX = 41;                       // отступ модели по X (canvas 240x380)
  const OY = 50;                       // отступ сверху (с запасом на прыжок и поднятые руки)
  const FALLBACK = 'https://mc-heads.net/skin/MHF_Steve';
  const cache = new Map();
  let tex = null;
  let texUrl = '';
  let raf = 0;
  let lastDraw = 0;
  let nextAt = 0;
  let act = { name: 'idle', t0: 0, dur: 0 };
  let prevAct = '';
  const ACTS = ['wave', 'walk', 'jump', 'look', 'cheer'];

  // Регионы текстур (64×64): фронт/спина/право/лево/верх/низ + оверлеи (шляпа/куртка).
  const REG = {
    head: { f: [8, 8], b: [24, 8], r: [0, 8], l: [16, 8], t: [8, 0], bt: [16, 0], of: [40, 8], or: [32, 8], ol: [48, 8], ot: [40, 0] },
    body: { f: [20, 20], b: [32, 20], r: [16, 20], l: [28, 20], t: [20, 16], bt: [28, 16], of: [20, 36], or: [16, 36], ol: [28, 36], ot: [20, 32] },
    rarm: { f: [44, 20], b: [52, 20], r: [40, 20], l: [48, 20], t: [44, 16], bt: [48, 16], of: [44, 36], or: [40, 36], ol: [48, 36], ot: [44, 32] },
    larm: { f: [36, 52], b: [44, 52], r: [32, 52], l: [40, 52], t: [36, 48], bt: [40, 48], of: [52, 52], or: [48, 52], ol: [56, 52], ot: [52, 48] },
    rleg: { f: [4, 20], b: [12, 20], r: [0, 20], l: [8, 20], t: [4, 16], bt: [8, 16], of: [4, 36], or: [0, 36], ol: [8, 36], ot: [4, 32] },
    lleg: { f: [20, 52], b: [28, 52], r: [16, 52], l: [24, 52], t: [20, 48], bt: [24, 48], of: [4, 52], or: [0, 52], ol: [8, 52], ot: [4, 48] },
  };
  // Части тела: рамки в единицах модели, глубина и сустав (x, y, z) для поворотов.
  // HDX — компенсация поворота: голова (глубина 8) без неё уезжает влево.
  const HDX = 2 * Math.tan(YAW);
  const PARTS = [
    { key: 'rarm', x0: 0, x1: 4, y0: 8, y1: 20, d: 4, piv: [2, 8, 2] },
    { key: 'rleg', x0: 4, x1: 8, y0: 20, y1: 32, d: 4, piv: [6, 20, 2] },
    { key: 'body', x0: 4, x1: 12, y0: 8, y1: 20, d: 4, piv: null },
    { key: 'lleg', x0: 8, x1: 12, y0: 20, y1: 32, d: 4, piv: [10, 20, 2] },
    { key: 'larm', x0: 12, x1: 16, y0: 8, y1: 20, d: 4, piv: [14, 8, 2] },
    { key: 'head', x0: 4 + HDX, x1: 12 + HDX, y0: 0, y1: 8, d: 8, piv: [8 + HDX, 8, 4] },
  ];
  const PIT = 3 * Math.PI / 180;       // наклон камеры — почти вровень
  const CP = Math.cos(PIT), SP = Math.sin(PIT);
  // Направление НА наблюдателя в системе модели (для отсечения невидимых граней).
  const VIEW = [-SINY * CP, -SP, -COSY * CP];
  function faceVisible(n) {
    return n[0] * VIEW[0] + n[1] * VIEW[1] + n[2] * VIEW[2] > 0.001;
  }
  // Проекция модели на экран: поворот + наклон камеры + перспектива + масштаб.
  function pp(x, y, z) {
    const xr = x * COSY - z * SINY;
    const zr = x * SINY + z * COSY;
    const depth = x * SINY * CP + y * SP + z * COSY * CP;
    const sc = CAMD / (CAMD + depth);
    return [OX + xr * U * sc, OY + (y * CP - zr * SP) * U * sc];
  }

  function canvasEl() { return document.getElementById('skinCanvas'); }

  function setSkin(url) {
    if (url === texUrl) return;
    texUrl = url || '';
    if (!url) {
      tex = null;
      const c = canvasEl();
      if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height);
      return;
    }
    const c0 = cache.get(url);
    if (c0 && c0.complete && c0.naturalWidth) { tex = c0; return; }
    if (c0 && !c0.complete) return;
    const img = new Image();
    cache.set(url, img);
    img.onload = () => { if (texUrl === url) tex = img; };
    img.onerror = () => {
      if (texUrl !== url) return;
      if (url !== FALLBACK) setSkin(FALLBACK);
      else tex = null;
    };
    img.src = url;
  }

  // Аффинная отрисовка грани: угол текстуры (u0,v0) -> точка A, (u0+tw,v0) -> B, (u0,v0+th) -> C.
  function faceDraw(img, u0, v0, tw, th, A, B, C, shade) {
    const ctx = canvasEl().getContext('2d');
    const e1x = (B[0] - A[0]) / tw, e1y = (B[1] - A[1]) / tw;
    const e2x = (C[0] - A[0]) / th, e2y = (C[1] - A[1]) / th;
    ctx.save();
    ctx.transform(e1x, e1y, e2x, e2y, A[0], A[1]);
    ctx.drawImage(img, u0, v0, tw, th, 0, 0, tw, th);
    if (shade) { ctx.fillStyle = shade; ctx.fillRect(0, 0, tw, th); }
    ctx.restore();
  }

  // Поворот точки вокруг сустава (rx — вперёд/назад, rz — поднять в сторону, ry — повернуть голову).
  function partPoint(pt, pv, rot) {
    let ox = pt[0] - pv[0], oy = pt[1] - pv[1], oz = pt[2] - pv[2];
    if (rot.rz) { const c = Math.cos(rot.rz), s = Math.sin(rot.rz); const nx = ox * c - oy * s; oy = ox * s + oy * c; ox = nx; }
    if (rot.rx) { const c = Math.cos(rot.rx), s = Math.sin(rot.rx); const ny = oy * c + oz * s; oz = -oy * s + oz * c; oy = ny; }
    if (rot.ry) { const c = Math.cos(rot.ry), s = Math.sin(rot.ry); const nx = ox * c - oz * s; oz = ox * s + oz * c; ox = nx; }
    return [ox + pv[0], oy + pv[1], oz + pv[2]];
  }
  function partNormal(n, rot) {
    let ox = n[0], oy = n[1], oz = n[2];
    if (rot.rz) { const c = Math.cos(rot.rz), s = Math.sin(rot.rz); const nx = ox * c - oy * s; oy = ox * s + oy * c; ox = nx; }
    if (rot.rx) { const c = Math.cos(rot.rx), s = Math.sin(rot.rx); const ny = oy * c + oz * s; oz = -oy * s + oz * c; oy = ny; }
    if (rot.ry) { const c = Math.cos(rot.ry), s = Math.sin(rot.ry); const nx = ox * c - oz * s; oz = ox * s + oz * c; ox = nx; }
    return [ox, oy, oz];
  }

  // Свет по граням — мягкий, без чёрных боков.
  const SHADE = { f: '', b: 'rgba(0,0,0,.18)', r: 'rgba(0,0,0,.10)', l: 'rgba(0,0,0,.10)', t: 'rgba(255,255,255,.06)', bt: 'rgba(0,0,0,.22)' };

  // Параллелепипед части: рисуем все видимые грани + слой оверлея (шляпа/куртка).
  function drawPart(part, rot, legacy) {
    const flip = legacy && (part.key === 'larm' || part.key === 'lleg');
    const src = flip ? REG[part.key === 'larm' ? 'rarm' : 'rleg'] : REG[part.key];
    const pv = part.piv || [(part.x0 + part.x1) / 2, part.y0, part.d / 2];
    const P = (pt) => { const q = partPoint(pt, pv, rot); return pp(q[0], q[1], q[2]); };
    const vis = (n) => faceVisible(partNormal(n, rot));
    const wSrc = part.x1 - part.x0, hSrc = part.y1 - part.y0;
    const box = (x0, x1, y0, y1, z0, z1, get, shade) => {
      const defs = [
        ['f', [0, 0, -1], [x0, y0, z0], [x1, y0, z0], [x0, y1, z0]],
        ['b', [0, 0, 1], [x1, y0, z1], [x0, y0, z1], [x1, y1, z1]],
        ['r', [-1, 0, 0], [x0, y0, z1], [x0, y0, z0], [x0, y1, z1]],
        ['l', [1, 0, 0], [x1, y0, z0], [x1, y0, z1], [x1, y1, z0]],
        ['t', [0, -1, 0], [x0, y0, z1], [x1, y0, z1], [x0, y0, z0]],
        ['bt', [0, 1, 0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z0]],
      ];
      for (const [k, n, A, B, C] of defs) {
        const reg = get(k);
        if (!reg || !reg.length || !vis(n)) continue;
        let pa = P(A), pb = P(B), pc = P(C);
        if (flip) { const s = pa; pa = pb; pb = s; }
        const tw = k === 'l' || k === 'r' ? part.d : wSrc;
        const th = k === 't' || k === 'bt' ? part.d : hSrc;
        faceDraw(tex, reg[0], reg[1], tw, th, pa, pb, pc, shade ? shade[k] : null);
      }
    };
    box(part.x0, part.x1, part.y0, part.y1, 0, part.d, (k) => src[k], SHADE);
    if (!legacy) {
      const m = part.key === 'head' ? 0.5 : 0.25;
      box(part.x0 - m, part.x1 + m, part.y0 - m, part.y1 + m, -m, part.d + m, (k) => src['o' + k], SHADE);
    }
  }

  function env(t) {
    if (t < 0.18) return t / 0.18;
    if (t > 0.8) return (1 - t) / 0.2;
    return 1;
  }
  const DURS = { wave: 3400, walk: 3600, jump: 1700, look: 2600, cheer: 2800 };
  const D2R = Math.PI / 180;

  function pose(now) {
    const p = {
      dy: Math.sin(now / 1500) * 0.15,   // дыхание
      lim: {
        rarm: { rx: Math.sin(now / 1700) * 1.5 * D2R },
        larm: { rx: -Math.sin(now / 1700) * 1.5 * D2R },
        rleg: {}, lleg: {},
        head: { ry: Math.sin(now / 2600) * 3 * D2R },
      },
    };
    if (now - act.t0 > act.dur + 500) {
      if (!nextAt) nextAt = now + 3000;
      if (now >= nextAt) {
        let name = ACTS[Math.floor(Math.random() * ACTS.length)];
        if (name === prevAct) name = ACTS[(ACTS.indexOf(name) + 1) % ACTS.length];
        prevAct = name;
        act = { name, t0: now, dur: DURS[name] || 3000 };
        nextAt = now + 15000;
      } else {
        return p;
      }
    }
    const t = Math.min(1, (now - act.t0) / act.dur);
    const e = Math.max(0, Math.min(1, env(t)));
    if (act.name === 'wave') {
      const wob = t > 0.2 && t < 0.82 ? Math.sin(now / 105) * 14 : 0;
      p.lim.rarm.rz = (172 * e + wob) * D2R;
      p.lim.head.ry = -7 * e * D2R;
    } else if (act.name === 'walk') {
      const s2 = Math.sin(now / 150);
      p.lim.rleg.rx = s2 * 30 * e * D2R;
      p.lim.lleg.rx = -s2 * 30 * e * D2R;
      p.lim.rarm.rx = -s2 * 24 * e * D2R;
      p.lim.larm.rx = s2 * 24 * e * D2R;
      p.dy += (Math.abs(Math.cos(now / 150)) * 0.5 - 0.25) * e;
    } else if (act.name === 'jump') {
      const up = Math.sin(Math.PI * t);
      p.dy = -up * 2.2;
      p.lim.rarm.rz = 55 * up * D2R;
      p.lim.larm.rz = -55 * up * D2R;
      p.lim.rleg.rx = 20 * up * D2R;
      p.lim.lleg.rx = 20 * up * D2R;
    } else if (act.name === 'look') {
      p.lim.head.ry = Math.sin(now / 260) * 26 * e * D2R;
    } else if (act.name === 'cheer') {
      const wob = Math.sin(now / 150) * 9;
      p.lim.rarm.rz = (162 + wob) * e * D2R;
      p.lim.larm.rz = -(162 + wob) * e * D2R;
      p.dy += -Math.sin(Math.PI * t) * 0.5;
    }
    return p;
  }

  function draw() {
    const c = canvasEl();
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = false;   // чёткие пиксели, как в самой игре
    if (!tex || !tex.naturalWidth) return;
    const now = performance.now();
    const p = pose(now);
    try { window.__skinAct = act.name; } catch (_) { /* ignore */ }
    const legacy = tex.height <= 32;
    // мягкая тень под ногами
    ctx.save();
    const shx = 120, shy = 368;
    const shg = ctx.createRadialGradient(shx, shy, 4, shx, shy, 58);
    shg.addColorStop(0, 'rgba(0,0,0,.42)');
    shg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = shg;
    ctx.translate(shx, shy);
    ctx.scale(1, 0.12);
    ctx.translate(-shx, -shy);
    ctx.beginPath();
    ctx.arc(shx, shy, 58, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.translate(0, p.dy * U);

    // Сортировка частей по глубине: дальние (мин. z больше) рисуем первыми.
    const items = PARTS.map((part) => {
      const rot = p.lim[part.key] || {};
      const pv = part.piv || [(part.x0 + part.x1) / 2, part.y0, part.d / 2];
      let zMin = Infinity;
      for (const cx of [part.x0, part.x1]) {
        for (const cy of [part.y0, part.y1]) {
          for (const cz of [0, part.d]) {
            const q = partPoint([cx, cy, cz], pv, rot);
            const zr = q[0] * SINY + q[2] * COSY;
            if (zr < zMin) zMin = zr;
          }
        }
      }
      return { part, rot, zMin: part.key === 'head' ? zMin - 3 : zMin };
    }).sort((a, b) => b.zMin - a.zMin);
    for (const it of items) drawPart(it.part, it.rot, legacy);
    ctx.restore();
  }

  function loop() {
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastDraw < 32) return;
    lastDraw = now;
    if (document.hidden) return;
    draw();
  }

  return {
    setSkin,
    start() { if (!raf) loop(); },
    force(name) {
      act = { name: String(name || 'idle'), t0: performance.now(), dur: DURS[name] || 3200 };
      nextAt = performance.now() + 60000;
    },
  };
})();
function renderAccountDropdown() {
  const btnText = $('#accDDText');
  const ava = $('#accDDAva');
  const menu = $('#accDDMenu');
  if (!S) return;
  const acc = activeAccount();
  const btnSub = $('#accDDSub');
  if (acc) {
    btnText.textContent = acc.name;
    if (btnSub) btnSub.textContent = acctTypeLabel(acc.type) + '-профиль';
    paintAvatar(ava, acc);
  } else {
    btnText.textContent = 'Нет аккаунта';
    if (btnSub) btnSub.textContent = 'Нажмите «+», чтобы добавить';
    paintAvatar(ava, null);
  }
  const accounts = S.config.accounts || [];
  const extras =
    '<div class="dd-sep"></div>' +
    '<button class="dd-item dd-act" data-act="add"><span class="dd-item-main"><b>Добавить аккаунт</b><small>Офлайн, Microsoft или Ely.by</small></span></button>' +
    (acc
      ? `<button class="dd-item dd-act danger" data-act="del"><span class="dd-item-main"><b>Удалить аккаунт</b><small>${esc(acc.name)}</small></span></button>`
      : '');
  if (!accounts.length) {
    menu.innerHTML = '<div class="dd-empty">Аккаунтов пока нет</div>' + extras;
  } else {
    menu.innerHTML = accounts.map((a) => {
      const isActive = a.id === S.config.activeAccountId;
      return `<button class="dd-item ${isActive ? 'active' : ''}" data-aid="${esc(a.id)}">
        <span class="dd-ava ${a.type === 'microsoft' ? 'ms' : ''}" data-ava-of="${esc(a.id)}"></span>
        <span class="dd-item-main"><b>${esc(a.name)}</b><small>${esc(acctTypeLabel(a.type))}${a.email ? ' · ' + esc(a.email) : ''}</small></span>
        ${isActive ? '<span class="dd-item-check">✓</span>' : ''}
      </button>`;
    }).join('') + extras;
    for (const a of accounts) {
      const slot = menu.querySelector(`[data-ava-of="${a.id}"]`);
      if (slot) paintAvatar(slot, a);
    }
  }
}
function renderVersionDropdown() {
  const btnText = $('#verDDText');
  const menu = $('#verDDMenu');
  if (!S) return;
  const prof = activeProfile();
  btnText.textContent = prof ? prof.name : 'Нет версии';
  const profiles = S.config.profiles || [];
  if (!profiles.length) {
    menu.innerHTML = '<div class="dd-empty">Версий пока нет — нажмите «+»</div>';
  } else {
    menu.innerHTML = profiles.map((p) => {
      const isActive = p.id === S.config.activeProfileId;
      let lv = '';
      if (p.loaderVersion && p.loader !== 'vanilla') {
        lv = ' ' + (p.loader === 'optifine' ? String(p.loaderVersion).replace('/', ' ') : p.loaderVersion);
      }
      return `<button class="dd-item ${isActive ? 'active' : ''}" data-pid="${esc(p.id)}">
        <span class="dd-item-main"><b>${esc(p.name)}</b><small>Minecraft ${esc(p.mcVersion)} · ${esc(loaderLabel(p.loader))}${esc(lv)}${p.source === 'modpack' ? ' · сборка' : ''}</small></span>
        ${isActive ? '<span class="dd-item-check">✓</span>' : ''}
      </button>`;
    }).join('');
  }
}
function renderMain() {
  if (!S) return;
  renderAccountDropdown();
  renderVersionDropdown();
  const acc = activeAccount();
  const prof = activeProfile();
  $('#accDelBtn').disabled = !acc;
  $('#verDelBtn').disabled = !prof;
  const hintText = $('#playTimeHintText');
  if (hintText) {
    const ms = S.stats && S.stats.activePlayMs ? S.stats.activePlayMs : (prof && prof.playMs) || 0;
    hintText.textContent = prof ? 'Сыграно ' + fmtShortTime(ms) : '—';
  }
  // Новая сцена: большой заголовок версии, подпись и статус.
  const heroTitle = $('#heroTitle');
  if (heroTitle) heroTitle.textContent = prof ? prof.name : 'Minecraft';
  const heroSub = $('#heroSub');
  if (heroSub) {
    if (prof) {
      let lv = '';
      if (prof.loaderVersion && prof.loader !== 'vanilla') {
        lv = ' ' + (prof.loader === 'optifine' ? String(prof.loaderVersion).replace('/', ' ') : prof.loaderVersion);
      }
      heroSub.textContent = 'Minecraft ' + prof.mcVersion + ' · ' + loaderLabel(prof.loader) + lv + (acc ? ' · ' + acc.name : '');
    } else {
      heroSub.textContent = 'Выберите или установите версию — и нажмите «Играть»';
    }
  }
  const heroState = $('#heroState');
  if (heroState) heroState.textContent = game.status === 'running' ? 'Игра идёт' : game.status === 'launching' ? 'Запуск…' : 'Готов к запуску';
  const heroChip = $('#heroChip');
  if (heroChip) {
    heroChip.classList.toggle('is-launch', game.status === 'launching');
    heroChip.classList.toggle('is-run', game.status === 'running');
  }
  // Чипы-факты под кнопкой: загрузчик / аккаунт / память.
  const factLoader = $('#factLoader');
  if (factLoader) {
    let lv2 = '';
    if (prof && prof.loaderVersion && prof.loader !== 'vanilla') {
      lv2 = ' ' + (prof.loader === 'optifine' ? String(prof.loaderVersion).replace('/', ' ') : prof.loaderVersion);
    }
    factLoader.textContent = prof ? loaderLabel(prof.loader) + lv2 : '—';
  }
  const factAcc = $('#factAcc');
  if (factAcc) factAcc.textContent = acc ? acc.name : '—';
  const factRam = $('#factRam');
  if (factRam) {
    const stg = S && S.config && S.config.settings ? S.config.settings : null;
    if (stg) {
      if (stg.autoMemory) {
        factRam.textContent = 'Память: авто';
      } else {
        const mb = Number(stg.maxRamMb || 0);
        if (mb >= 1024) {
          const g = Math.round((mb / 1024) * 10) / 10;
          factRam.textContent = String(g).replace('.', ',') + ' ГБ ОЗУ';
        } else {
          factRam.textContent = mb + ' МБ ОЗУ';
        }
      }
    } else {
      factRam.textContent = '—';
    }
  }
  // Панель «Информация»: версия лаунчера и Java.
  const qVersion = $('#qVersion');
  if (qVersion) qVersion.textContent = S && S.version ? 'v' + S.version : '—';
  const qJavaEl = $('#qJava');
  if (qJavaEl) {
    const jp = S && S.config && S.config.settings ? String(S.config.settings.javaPath || '') : '';
    if (jp) {
      const parts = jp.split(/[\\/]/).filter(Boolean);
      qJavaEl.textContent = parts[parts.length - 1] || jp;
      qJavaEl.title = jp;
    } else {
      qJavaEl.textContent = 'Автоматически';
      qJavaEl.title = '';
    }
  }
  // Живая 3D-фигурка в центре сцены: скин активного аккаунта или свой загруженный.
  const skinBox = document.querySelector('.hero-skin');
  if (skinBox) {
    if (acc) {
      const skinKey = acc.type === 'microsoft' && acc.uuid ? String(acc.uuid).replace(/-/g, '') : String(acc.name || '');
      let skinTex;
      if (acc.customSkin) skinTex = acc.customSkin;
      else if (acc.type === 'elyby') skinTex = 'https://skinsystem.ely.by/skins/' + encodeURIComponent(acc.name || '') + '.png';
      else skinTex = 'https://mc-heads.net/skin/' + encodeURIComponent(skinKey);
      SkinStage.setSkin(skinTex);
    } else {
      SkinStage.setSkin('');
    }
  }
  const btn = $('#playBtn');
  const btnText = $('#playBtnText');
  const ico = $('#playIco');
  const prog = $('#playProgress');
  btn.classList.toggle('is-stop', game.status === 'running');
  if (game.status === 'launching') {
    btn.disabled = true;
    btnText.textContent = 'ЗАПУСК…';
    ico.innerHTML = '<svg viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
    prog.classList.remove('hidden');
    $('#playProgStage').textContent = game.message || 'Подготовка…';
    $('#playProgPct').textContent = '';
    $('#playProgBar').style.width = '45%';
  } else if (game.status === 'running') {
    btn.disabled = false;
    btnText.textContent = 'ОСТАНОВИТЬ';
    ico.innerHTML = '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
    prog.classList.add('hidden');
  } else {
    btn.disabled = false;
    btnText.textContent = 'ИГРАТЬ';
    ico.innerHTML = '<svg viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
    prog.classList.add('hidden');
  }
}
function renderAll() {
  if (!S) return;
  renderMain();
  if (modalStack.includes('ovAccounts')) renderAccountsModal();
  if (modalStack.includes('ovVersions')) { renderVersionList(); renderVersionSide(); }
  if (modalStack.includes('ovAddons')) { renderModsGrid(); renderInstalled(); updateAddonCounts(); }
  if (modalStack.includes('ovSettings')) renderSettings();
}

async function startPlay() {
  if (game.status === 'running') { await api.stopGame(); return; }
  if (game.status === 'launching') return;
  const prof = activeProfile();
  const acc = activeAccount();
  if (!acc) { openModal('ovAccounts'); return; }
  if (!prof) { openModal('ovVersions'); if (!versions.loaded && !versions.listLoading) loadVersions(); return; }
  game.status = 'launching';
  game.message = 'Подготовка…';
  renderMain();
  let res;
  try {
    res = await api.play({ profileId: prof.id, accountId: acc.id });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }
  if (res && res.ok) {
    if (res.data && res.data.state) { S = res.data.state; renderMain(); }
  } else {
    const shown = game.status === 'error';
    game.status = 'error';
    if (!shown) toast('Ошибка запуска: ' + ((res && res.error) || 'неизвестная ошибка'), 'err', 6000);
    renderMain();
  }
}

/* ============================================================
   ACCOUNTS MODAL
   ============================================================ */
function setAccTab(tab) {
  $$('#accTabs .seg-tab').forEach((b) => b.classList.toggle('active', b.dataset.atab === tab));
  $('#accPaneOffline').classList.toggle('hidden', tab !== 'offline');
  $('#accPaneMicrosoft').classList.toggle('hidden', tab !== 'microsoft');
  $('#accPaneEly').classList.toggle('hidden', tab !== 'elyby');
  renderMsBox();
}
function renderMsBox() {
  const box = $('#msBox');
  const btn = $('#msStart');
  if (!box || !btn) return;
  if (msAuth.active) {
    box.classList.remove('hidden');
    $('#msCode').textContent = msAuth.code || '—';
    const st = $('#msStatus');
    st.textContent = msAuth.status || 'Ожидаем подтверждение…';
    st.className = 'ms-status ' + (msAuth.statusKind || '');
    btn.textContent = 'Отменить вход';
  } else {
    box.classList.add('hidden');
    btn.textContent = 'Войти через Microsoft';
  }
}
function renderAccountsModal() {
  if (!S) return;
  const msInput = $('#msClientId');
  if (msInput && document.activeElement !== msInput) msInput.value = S.config.settings.microsoftClientId || '';
  renderMsBox();
}
async function addOfflineAccount() {
  const nick = $('#offlineNick').value.trim();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) {
    toast('Никнейм: 3–16 символов, только латинские буквы, цифры и _', 'err');
    return;
  }
  let res;
  try { res = await api.addOfflineAccount(nick); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
  if (res.ok) {
    S = res.state;
    $('#offlineNick').value = '';
    closeModal('ovAccounts');
    renderAll();
    refreshInstalled();
    toast('Профиль добавлен: ' + res.data.name, 'ok');
  } else {
    toast(res.error || 'Ошибка', 'err');
  }
}
async function elyLogin() {
  const username = $('#elyUser').value.trim();
  const password = $('#elyPass').value;
  if (!username) { toast('Введите ник или e-mail Ely.by', 'err'); return; }
  if (!password) { toast('Введите пароль Ely.by', 'err'); return; }
  const btn = $('#elyLogin');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Вход…';
  let res;
  try { res = await api.elyLogin({ username, password }); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
  btn.disabled = false;
  btn.textContent = oldText;
  if (res.ok) {
    S = res.state;
    $('#elyUser').value = '';
    $('#elyPass').value = '';
    closeModal('ovAccounts');
    renderAll();
    refreshInstalled();
    toast('Профиль Ely.by добавлен: ' + res.data.name, 'ok', 4500);
  } else {
    toast(res.error || 'Ошибка входа Ely.by', 'err', 6500);
  }
}

/* ============================================================
   VERSIONS MODAL
   ============================================================ */
async function openVersionsModal() {
  openModal('ovVersions');
  const p = activeProfile();
  setBoost(boost.enabled);
  if (!versions.loaded && !versions.listLoading) {
    if (p && !versions.selected) {
      versions.selected = p.mcVersion;
      versions.loader = p.loader || 'vanilla';
      versions.loaderVersion = p.loader !== 'vanilla' ? (p.loaderVersion || '') : '';
    }
    loadVersions();
  } else {
    renderVersionList();
    renderVersionSide();
  }
}
// Буст FPS: включает готовую оптимизированную сборку (Fabric + моды на FPS).
// При включении загрузчик принудительно переключается на Fabric.
function setBoost(on) {
  boost.enabled = !!on;
  const btn = $('#boostToggle');
  if (btn) {
    btn.classList.toggle('on', boost.enabled);
    btn.setAttribute('aria-pressed', String(boost.enabled));
  }
  const mods = $('#boostMods');
  if (mods) mods.classList.toggle('hidden', !boost.enabled);
  const note = $('#boostLoaderNote');
  if (note) note.classList.toggle('hidden', !boost.enabled);
  const grid = $('#loaderGrid');
  if (grid) {
    grid.classList.toggle('locked', boost.enabled);
    $$('#loaderGrid .loader-item').forEach((b) => { b.disabled = boost.enabled; });
  }
  if (boost.enabled && versions.loader !== 'fabric') {
    versions.loader = 'fabric';
    versions.loaders = [];
    versions.loaderVersion = '';
    if (versions.selected && !versions.loadersCache[versions.selected + '|fabric']) fetchLoaderVersions();
    else if (versions.loadersCache[versions.selected + '|fabric']) {
      versions.loaders = versions.loadersCache[versions.selected + '|fabric'];
      versions.loaderVersion = versions.loaders[0] ? versions.loaders[0].version : '';
    }
  }
  renderVersionSide();
}
async function loadVersions() {
  const reqId = ++versions.reqId;
  versions.listLoading = true;
  renderVersionList();
  let res;
  try {
    res = await api.listVersions({ query: versions.query });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }
  if (reqId !== versions.reqId) return;
  versions.listLoading = false;
  if (!res.ok) {
    versions.loaded = false;
    versions.items = [];
    const list = $('#vList');
    if (list) list.innerHTML = `<div class="empty-line">Не удалось загрузить версии: ${esc(res.error)}</div>`;
    renderVersionSide();
    return;
  }
  versions.loaded = true;
  versions.items = res.data.versions || [];
  versions.latest = res.data.latest || null;
  const p = activeProfile();
  if (!versions.selected) {
    const preferred = p ? versions.items.find((v) => v.id === p.mcVersion) : null;
    const rel = preferred || versions.items.find((v) => v.type === 'release') || versions.items[0];
    if (rel) {
      versions.selected = rel.id;
      if (preferred && p && !boost.enabled) versions.loader = p.loader || 'vanilla';
      versions.loaders = [];
      versions.loaderVersion = '';
    }
  }
  renderVersionList();
  renderVersionSide();
  if (versions.selected && versions.loader !== 'vanilla' && !versions.loaders.length && !versions.loadingLoaders) {
    fetchLoaderVersions();
  }
}
function renderVersionList() {
  const box = $('#vList');
  if (!box) return;
  if (versions.listLoading && !versions.items.length) {
    box.innerHTML = '<div class="empty-line">Загрузка версий…</div>';
    return;
  }
  if (!versions.items.length) {
    box.innerHTML = '<div class="empty-line">Версия не найдена. Попробуйте изменить запрос.</div>';
    return;
  }
  const list = versions.items.slice(0, 300);
  box.innerHTML = list.map((v) => `
    <div class="v-row ${v.id === versions.selected ? 'active' : ''}" data-vid="${esc(v.id)}" tabindex="0">
      <span class="v-id">${esc(v.id)}</span>
      <span class="v-type">${esc(typeLabel(v.type))}</span>
      ${v.installed ? '<svg class="v-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>' : ''}
      <span class="v-date">${esc(fmtDate(v.releaseTime))}</span>
    </div>`).join('');
}
function renderVersionSide() {
  const sel = $('#vSelected');
  if (!sel) return;
  sel.textContent = versions.selected || 'Выберите версию';
  $$('#loaderGrid .loader-item').forEach((b) => b.classList.toggle('active', b.dataset.loader === versions.loader));
  const verField = $('#loaderVerField');
  const select = $('#loaderVerSelect');
  const isVanilla = versions.loader === 'vanilla';
  verField.classList.toggle('hidden', isVanilla);
  if (!isVanilla) {
    $('#loaderVerLabel').textContent = versions.loader === 'optifine' ? 'Версия OptiFine (установится автоматически)' : `Версия ${loaderLabel(versions.loader)}`;
    if (versions.loadingLoaders) {
      select.innerHTML = '<option>Загрузка…</option>';
      select.disabled = true;
    } else if (!versions.loaders.length) {
      select.innerHTML = '<option value="">Нет версий для Minecraft ' + esc(versions.selected || '') + '</option>';
      select.disabled = true;
    } else {
      select.disabled = false;
      select.innerHTML = versions.loaders.map((l) => {
        const suffix = l.type === 'recommended' ? ' · рекомендуемая' : l.type === 'latest' ? ' · последняя' : l.type === 'beta' ? ' · beta' : '';
        return `<option value="${esc(l.version)}" ${l.version === versions.loaderVersion ? 'selected' : ''}>${esc(l.label || l.version)}${suffix}</option>`;
      }).join('');
    }
  }
  const btn = $('#installBtn');
  let canInstall = !!versions.selected && !install.installing;
  if (!isVanilla) canInstall = canInstall && !versions.loadingLoaders && versions.loaders.length > 0 && !!versions.loaderVersion;
  btn.disabled = !canInstall;
  btn.textContent = install.installing ? 'Установка…' : (isVanilla ? 'Установить Vanilla' : `Установить ${loaderLabel(versions.loader)}`);
}
async function onVersionSelected(skipFetch) {
  renderVersionList();
  renderVersionSide();
  if (!skipFetch && versions.loader !== 'vanilla') {
    await fetchLoaderVersions();
  }
}
async function fetchLoaderVersions() {
  if (!versions.selected) return;
  const { loader, selected } = versions;
  if (loader === 'vanilla') return;
  const key = selected + '|' + loader;
  if (versions.loadersCache[key]) {
    versions.loaders = versions.loadersCache[key];
    versions.loaderVersion = versions.loaders[0] ? versions.loaders[0].version : '';
    versions.loadingLoaders = false;
    renderVersionSide();
    return;
  }
  versions.loadingLoaders = true;
  versions.loaders = [];
  versions.loaderVersion = '';
  renderVersionSide();
  let res;
  try { res = await api.loaderVersions(selected, loader); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
  if (versions.selected !== selected || versions.loader !== loader) return;
  versions.loadingLoaders = false;
  if (res.ok) {
    versions.loaders = res.data || [];
    versions.loadersCache[key] = versions.loaders;
    versions.loaderVersion = versions.loaders[0] ? versions.loaders[0].version : '';
  } else {
    versions.loaders = [];
    toast('Не удалось получить версии ' + loaderLabel(loader) + ': ' + res.error, 'err');
  }
  renderVersionSide();
}
function updateInstallUI() {
  const card = $('#installProgressCard');
  const logBox = $('#installLog');
  if (!card) return;
  if (!install.installing && !install.log.length) {
    card.classList.add('hidden');
    logBox.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  $('#installStage').textContent = install.progress.stage || 'Установка…';
  $('#installPct').textContent = (install.progress.pct || 0) + '%';
  $('#installBar').style.width = (install.progress.pct || 0) + '%';
  $('#installFile').textContent = install.progress.name || '';
  if (install.log.length) {
    logBox.classList.remove('hidden');
    logBox.textContent = install.log.slice(-80).join('\n');
    logBox.scrollTop = logBox.scrollHeight;
  } else {
    logBox.classList.add('hidden');
  }
  const btn = $('#installBtn');
  if (btn) btn.disabled = install.installing;
}
async function doInstall() {
  if (install.installing || !versions.selected) return;
  const params = {
    mcVersion: versions.selected,
    loader: versions.loader,
    source: 'manual'
  };
  if (versions.loader !== 'vanilla') params.loaderVersion = versions.loaderVersion;
  if (boost.enabled) params.boost = true;
  install.installing = true;
  install.log = [];
  install.progress = { stage: 'Подготовка…', pct: 0, name: '' };
  install.lastOk = null;
  updateInstallUI();
  renderVersionSide();
  let res;
  try { res = await api.installVersion(params); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
  install.installing = false;
  if (res.ok) {
    S = res.data.state;
    install.lastOk = res.data.profile;
    install.progress = { stage: 'Готово', pct: 100, name: '' };
    const item = versions.items.find((v) => v.id === versions.selected);
    if (item) item.installed = true;
    updateInstallUI();
    renderVersionList();
    renderVersionSide();
    renderAll();
    refreshInstalled();
    const b = res.data.boost;
    let boostNote = '';
    if (b && b.installed && b.installed.length) boostNote = ` + Буст FPS (${b.installed.length} модов)`;
    else if (b && b.error) boostNote = ` (Буст FPS: ${b.error})`;
    toast(`Установлено: ${res.data.profile.name}${boostNote}. Можно играть!`, 'ok', 5000);
    setTimeout(() => { if (modalStack.includes('ovVersions')) closeModal('ovVersions'); }, 450);
  } else {
    install.log.push('Ошибка: ' + res.error);
    updateInstallUI();
    renderVersionSide();
    toast('Ошибка установки: ' + res.error, 'err', 6000);
  }
}

/* ============================================================
   ADDONS
   ============================================================ */
function setAddonStatus(text, kind = '') {
  modsState.statusText = text || '';
  modsState.statusKind = kind || '';
  renderAddonsStatus();
}
function renderAddonsStatus() {
  const el = $('#addonsStatus');
  if (!el) return;
  if (!modsState.statusText) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.className = 'addons-status' + (modsState.statusKind ? ' ' + modsState.statusKind : '');
  el.textContent = modsState.statusText;
}
function updateAddonCounts() {
  const c1 = $('#addonCatalogCount');
  const c2 = $('#addonInstalledCount');
  if (c1) c1.textContent = `(${modsState.results.length}${modsState.hasMore ? '+' : ''})`;
  if (c2) c2.textContent = `(${modsState.installed.length})`;
}
function renderAddonsMore() {
  const btn = $('#addonsMore');
  if (!btn) return;
  const show = modsState.tab === 'catalog' && modsState.results.length > 0 && (modsState.hasMore || modsState.loadingMore);
  btn.classList.toggle('hidden', !show);
  btn.disabled = modsState.loadingMore || modsState.searching;
  btn.textContent = modsState.loadingMore ? 'Загружаем…' : 'Показать ещё';
}
function openAddonsModal() {
  syncAddonControls();
  setAddonsTab(modsState.tab);
  refreshInstalled();
  if (modsState.tab === 'catalog' && !modsState.results.length && !modsState.searching) {
    runModsSearch();
  } else {
    renderModsGrid();
  }
}
function syncAddonControls() {
  $$('#modsSourceSeg button').forEach((b) => b.classList.toggle('active', b.dataset.source === modsState.source));
  $$('#modsTypeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.mtype === modsState.type));
  $$('#catPills .cat-pill').forEach((b) => b.classList.toggle('active', (b.dataset.cat || '') === (modsState.category || '')));
  const cats = $('#catPills');
  if (cats) cats.classList.toggle('hidden', modsState.type === 'modpack');
}
function setAddonsTab(tab) {
  modsState.tab = tab === 'installed' ? 'installed' : 'catalog';
  $$('#addonsTabs .seg-tab').forEach((b) => b.classList.toggle('active', b.dataset.atab === modsState.tab));
  $('#addonsCatalog').classList.toggle('hidden', modsState.tab !== 'catalog');
  $('#addonsInstalledPane').classList.toggle('hidden', modsState.tab !== 'installed');
  const cats = $('#addonsCats');
  if (cats) cats.classList.toggle('hidden', modsState.tab !== 'catalog');
  if (modsState.tab === 'installed') refreshInstalled();
  updateAddonCounts();
}
function renderModsGrid() {
  const grid = $('#modsGrid');
  if (!grid) return;
  updateAddonCounts();
  renderAddonsMore();
  if (modsState.searching) {
    grid.innerHTML = '<div class="empty-line">Ищем в каталоге…</div>';
    return;
  }
  if (!modsState.results.length) {
    grid.innerHTML = '<div class="empty-line">Ничего не найдено. Попробуйте изменить запрос, категорию или источник.</div>';
    return;
  }
  grid.innerHTML = modsState.results.map((m) => {
    const busy = modsState.installingId === m.id;
    const icon = m.icon
      ? `<img src="${esc(m.icon)}" alt="" loading="lazy">`
      : `<span>${esc((m.title || '?').slice(0, 1).toUpperCase())}</span>`;
    const isPack = m.type === 'modpack';
    return `<article class="addon-card" data-source="${esc(m.source || modsState.source)}">
      <div class="addon-ic">${icon}</div>
      <div class="addon-main">
        <div class="addon-title-row">
          <b>${esc(m.title)}</b>
          <span class="addon-ver">${isPack ? 'Модпак' : 'Мод'}</span>
          ${m.author ? `<span class="addon-dot">•</span><span class="addon-author">${esc(m.author)}</span>` : ''}
          <span class="addon-badge ${isPack ? 'pack' : 'official'}">${esc((m.source || modsState.source) === 'curseforge' ? 'CurseForge' : 'Modrinth')}</span>
        </div>
        <div class="addon-desc">${esc(m.description || 'Без описания')}</div>
        <div class="addon-tags">
          <span>${fmtNum(m.downloads)} загрузок</span>
          ${m.slug ? `<span>${esc(m.slug)}</span>` : ''}
          ${modsState.meta && modsState.meta.hasProfile && !isPack ? `<span>Minecraft ${esc(modsState.meta.mcVersion)}</span>` : ''}
          ${m.id ? `<span>#${esc(String(m.id).slice(0, 12))}</span>` : ''}
        </div>
      </div>
      <button class="addon-install" data-install="${esc(m.id)}" data-itype="${esc(m.type || modsState.type)}" data-isource="${esc(m.source || modsState.source)}" ${modsState.installingId ? 'disabled' : ''}>${busy ? 'Установка…' : 'Установить'}</button>
    </article>`;
  }).join('');
}
function addonKey(m) {
  return String((m && m.source) || modsState.source) + ':' + String((m && m.id) || '');
}
async function fetchModsPage(offset, append) {
  if (append && (modsState.loadingMore || modsState.searching)) return;
  const input = $('#modsQuery');
  if (input && !append) modsState.query = input.value.trim();
  const reqId = append ? modsState.reqId : ++modsState.reqId;
  if (append) {
    modsState.loadingMore = true;
    renderAddonsMore();
  } else {
    modsState.searching = true;
    modsState.loadingMore = false;
    modsState.results = [];
    modsState.offset = 0;
    modsState.hasMore = false;
    setAddonStatus('', '');
    renderModsGrid();
  }
  let res;
  try {
    res = await api.searchMods({
      source: modsState.source,
      type: modsState.type,
      query: modsState.query,
      category: modsState.type === 'modpack' ? '' : modsState.category,
      offset,
      limit: modsState.limit
    });
  } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
  if (reqId !== modsState.reqId) return;
  modsState.searching = false;
  modsState.loadingMore = false;
  if (res.ok) {
    const items = Array.isArray(res.data) ? res.data : [];
    if (append) {
      const seen = new Set(modsState.results.map(addonKey));
      const added = items.filter((m) => !seen.has(addonKey(m)));
      modsState.results = modsState.results.concat(added);
    } else {
      modsState.results = items;
    }
    modsState.meta = res.meta || null;
    modsState.offset = offset + items.length;
    modsState.hasMore = items.length >= modsState.limit;
  } else {
    if (!append) modsState.results = [];
    modsState.hasMore = false;
    setAddonStatus('Ошибка поиска: ' + res.error, 'err');
    toast('Ошибка поиска: ' + res.error, 'err', 6000);
  }
  renderModsGrid();
}
async function runModsSearch() {
  return fetchModsPage(0, false);
}
async function loadMoreMods() {
  if (!modsState.hasMore || modsState.searching || modsState.loadingMore) return;
  return fetchModsPage(modsState.offset, true);
}
async function refreshInstalled() {
  if (!S) return;
  if (!activeProfile()) {
    modsState.installed = [];
    renderInstalled();
    updateAddonCounts();
    return;
  }
  let res;
  try { res = await api.listMods(); } catch (e) { res = { ok: false, data: [] }; }
  if (res && res.ok) {
    modsState.installed = res.data || [];
  }
  renderInstalled();
  updateAddonCounts();
}
function renderInstalled() {
  const list = $('#modsInstalled');
  const hint = $('#installedProfileHint');
  if (!list) return;
  const p = activeProfile();
  if (hint) {
    if (!p) {
      hint.className = 'installed-profile warn';
      hint.textContent = 'Нет активной версии — установите версию, чтобы ставить моды и сборки.';
    } else if (p.loader === 'vanilla' || p.loader === 'optifine') {
      hint.className = 'installed-profile warn';
      hint.textContent = `Активная версия: ${p.name} · Minecraft ${p.mcVersion} · ${loaderLabel(p.loader)}. Моды недоступны для ${loaderLabel(p.loader)} — установите Fabric, Forge, NeoForge или Quilt, либо установите модпак.`;
    } else {
      hint.className = 'installed-profile';
      hint.textContent = `Активная версия: ${p.name} · Minecraft ${p.mcVersion} · ${loaderLabel(p.loader)}`;
    }
  }
  if (!modsState.installed.length) {
    list.innerHTML = '<div class="installed-empty">В активной версии пока нет модов.</div>';
    return;
  }
  list.innerHTML = modsState.installed.map((f) => `
    <div class="installed-item">
      <span title="${esc(f.name)}">${esc(f.name)}<small>${esc(fmtBytes(f.size))}</small></span>
      <button data-rmmod="${esc(f.name)}">Удалить</button>
    </div>`).join('');
}
async function installModById(id, type, sourceOverride) {
  if (modsState.installingId) return;
  const src = sourceOverride || modsState.source;
  const t = type || modsState.type;
  modsState.installingId = id;
  setAddonStatus('Установка…', '');
  renderModsGrid();
  let res;
  try {
    res = await api.installMod({ source: src, id, type: t });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }
  modsState.installingId = null;
  if (res.state) S = res.state;
  if (res.ok) {
    if (res.data && res.data.modpack) {
      const failed = Number(res.data.failed) || 0;
      setAddonStatus(`Сборка «${res.data.packName}» установлена и выбрана${failed ? ' (не скачано файлов: ' + failed + ')' : ''}`, 'ok');
      toast(`Сборка «${res.data.packName}» установлена и выбрана${failed ? ' (не скачано: ' + failed + ')' : ''}`, failed ? 'info' : 'ok', 5000);
      renderAll();
      await refreshInstalled();
      if (modalStack.includes('ovAddons')) closeModal('ovAddons');
      return;
    }
    const count = res.data && res.data.files ? res.data.files.length : 0;
    setAddonStatus(`Установлено файлов: ${count}`, 'ok');
    toast(`Установлено файлов: ${count}`, 'ok');
  } else {
    setAddonStatus('Ошибка: ' + res.error, 'err');
    toast('Ошибка установки: ' + res.error, 'err', 6000);
  }
  renderAll();
  await refreshInstalled();
  renderModsGrid();
}
async function installModpackFromFile() {
  if (modsState.installingId) return;
  modsState.installingId = 'file';
  setAddonStatus('Установка сборки из файла…', '');
  let res;
  try { res = await api.installModpackFile(); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
  modsState.installingId = null;
  if (res.state) S = res.state;
  if (res.ok) {
    if (res.data && res.data.cancelled) { setAddonStatus('', ''); return; }
    const failed = Number(res.data && res.data.failed) || 0;
    toast(`Сборка «${res.data.packName}» установлена и выбрана${failed ? ' (не скачано: ' + failed + ')' : ''}`, failed ? 'info' : 'ok', 5000);
    renderAll();
    await refreshInstalled();
    if (modalStack.includes('ovAddons')) closeModal('ovAddons');
  } else {
    setAddonStatus('Ошибка установки сборки: ' + res.error, 'err');
    toast('Ошибка установки сборки: ' + res.error, 'err', 6000);
  }
}

/* ============================================================
   SETTINGS
   ============================================================ */
function setToggle(el, on) {
  if (!el) return;
  el.classList.toggle('active', !!on);
  el.setAttribute('aria-pressed', on ? 'true' : 'false');
}
function updateFooterStats(st) {
  if (!st) return;
  const ver = $('#setVersion');
  if (ver) ver.textContent = 'v' + (st.version || (S && S.version) || '');
  const played = $('#statPlayed');
  if (played) played.textContent = 'Сыграно: ' + fmtShortTime(st.totalPlayMs || 0);
  const launch = $('#statLaunch');
  if (launch) launch.textContent = st.lastLaunchMs ? 'Запуск: ' + Math.round(st.lastLaunchMs) + ' мс' : 'Запуск: —';
  const ram = $('#statRam');
  if (ram) ram.textContent = 'RAM: ' + Math.max(0, Math.round(st.memMb || 0)) + ' МБ';
  const qLast = $('#qLast');
  if (qLast) qLast.textContent = st.lastLaunchMs ? Math.round(st.lastLaunchMs) + ' мс' : '—';
}
function renderSettings() {
  if (!S) return;
  const st = S.config.settings;
  const range = $('#setMaxRamRange');
  const totalRam = Number(S.totalRamMb) || 16384;
  const maxSlider = Math.max(1024, Math.min(32768, Math.floor((totalRam * 0.75) / 128) * 128));
  const auto = st.autoMemory !== false;
  const ramValue = Math.max(1024, Math.min(maxSlider, auto ? (Number(S.autoMemoryMb) || 4096) : (Number(st.maxRamMb) || 4096)));
  range.min = '1024';
  range.max = String(maxSlider);
  range.step = '128';
  range.value = String(ramValue);
  range.disabled = auto;
  $('#memVal').textContent = ramValue + ' МБ';
  setToggle($('#setAutoMemory'), auto);
  $('#setJvmArgs').value = st.jvmArgs || '';
  $('#setJavaPath').value = st.javaPath || '';
  $('#setAfterLaunch').value = ['keep', 'minimize', 'close'].includes(st.afterLaunch) ? st.afterLaunch : 'keep';
  const speed = Math.max(0, Number(st.speedLimitKb) || 0);
  $('#setSpeedLimit').value = String(speed);
  $('#speedHint').textContent = speed > 0 ? speed + ' КБ/с' : 'Без лимита';
  updateFooterStats(S.stats || { version: S.version, memMb: 0, totalPlayMs: 0, lastLaunchMs: 0 });
}
async function saveSettingsPatch(patch) {
  let res;
  try {
    res = await api.saveSettings(patch);
  } catch (e) {
    toast('Не удалось сохранить настройки: ' + ((e && e.message) || e), 'err');
    return;
  }
  if (res && res.config) S = res;
  renderSettings();
  renderMain();
}
function startStatsTicker() {
  stopStatsTicker();
  statsTimer = setInterval(async () => {
    if (!modalStack.includes('ovSettings')) return;
    try {
      const st = await api.stats();
      if (st && modalStack.includes('ovSettings')) updateFooterStats(st);
    } catch (_) {}
  }, 1500);
}
function stopStatsTicker() {
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
}

/* ============================================================
   UPDATES
   ============================================================ */
function showUpdateModal(info) {
  updateInfo = info;
  updateReady = false;
  updateDownloading = false;
  $('#updSubtitle').textContent = `Вышла новая версия — у вас установлена v${info.currentVersion}`;
  $('#updVersion').textContent = 'Версия ' + info.version;
  $('#updNotes').textContent = info.notes || 'Улучшения стабильности, производительности и исправления ошибок.';
  const sha = String(info.sha256 || '').trim().toLowerCase();
  const vt = String(info.virustotal || (sha ? 'https://www.virustotal.com/gui/file/' + sha : '')).trim();
  const meta = $('#updMeta');
  if (meta) {
    const shaEl = $('#updSha');
    const vtBtn = $('#updVt');
    if (shaEl) { shaEl.textContent = sha || '—'; shaEl.title = sha || ''; }
    if (vtBtn) {
      vtBtn.classList.toggle('hidden', !vt);
      vtBtn.disabled = !vt;
    }
    meta.classList.toggle('hidden', !sha && !vt);
  }
  $('#updProgress').classList.add('hidden');
  $('#updProgressBar').style.width = '0%';
  $('#updProgressPct').textContent = '0%';
  $('#updInstall').textContent = 'Обновить';
  $('#updInstall').disabled = false;
  $('#updLater').disabled = false;
  $('#updClose').disabled = false;
  openModal('ovUpdate');
}
async function checkUpdates(silent = true) {
  let res;
  try { res = await api.checkUpdate(); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
  if (res && res.ok && res.info) {
    if (res.info.available) {
      if (!silent) updateDismissed = false;
      if ((!updateDismissed || !silent) && !updateDownloading) showUpdateModal(res.info);
    } else if (!silent) {
      toast('У вас последняя версия LymuCloud Launcher', 'ok');
    }
    return;
  }
  if (!silent) toast('Не удалось проверить обновления: ' + ((res && res.error) || 'неизвестная ошибка'), 'err', 5000);
}
async function startUpdateDownload() {
  if (updateDownloading) return;
  if (updateReady) {
    const r = await api.installUpdate();
    if (r && r.ok) {
      $('#updProgress').classList.remove('hidden');
      $('#updProgressBar').style.width = '100%';
      $('#updProgressPct').textContent = '100%';
      $('#updProgressText').textContent = 'Устанавливаем обновление… Лаунчер перезапустится.';
      $('#updInstall').disabled = true;
      $('#updLater').disabled = true;
      $('#updClose').disabled = true;
    } else {
      toast('Не удалось запустить установщик: ' + ((r && r.error) || 'ошибка'), 'err', 6000);
    }
    return;
  }
  if (!updateInfo) return;
  updateDownloading = true;
  $('#updProgress').classList.remove('hidden');
  $('#updProgressBar').style.width = '0%';
  $('#updProgressPct').textContent = '0%';
  $('#updProgressText').textContent = 'Загрузка обновления…';
  $('#updInstall').disabled = true;
  $('#updLater').disabled = true;
  $('#updClose').disabled = true;
  let res;
  try { res = await api.downloadUpdate(); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
  updateDownloading = false;
  if (res && res.ok) {
    updateReady = true;
    $('#updProgressBar').style.width = '100%';
    $('#updProgressPct').textContent = '100%';
    $('#updProgressText').textContent = 'Загрузка завершена. Устанавливаем…';
    const r = await api.installUpdate();
    if (r && r.ok) {
      $('#updProgressText').textContent = 'Устанавливаем обновление… Лаунчер перезапустится.';
      return;
    }
    updateReady = true;
    $('#updProgressText').textContent = 'Загрузка завершена — нажмите «Установить».';
    $('#updInstall').textContent = 'Установить';
    $('#updInstall').disabled = false;
    $('#updLater').disabled = false;
    $('#updClose').disabled = false;
    toast('Не удалось запустить установщик: ' + ((r && r.error) || 'ошибка'), 'err', 6000);
    return;
  }
  $('#updProgressText').textContent = 'Ошибка загрузки: ' + ((res && res.error) || 'неизвестная ошибка');
  $('#updInstall').disabled = false;
  $('#updInstall').textContent = 'Повторить';
  $('#updLater').disabled = false;
  $('#updClose').disabled = false;
  toast('Не удалось скачать обновление: ' + ((res && res.error) || 'ошибка'), 'err', 6500);
}

/* ============================================================
   EVENT BINDING
   ============================================================ */
function bind() {
  // window controls
  $('#winMin').addEventListener('click', () => api.minimize());
  $('#winMax').addEventListener('click', () => api.maximize());
  $('#winClose').addEventListener('click', () => api.close());

  // topbar
  $('#btnSettings').addEventListener('click', () => openModal('ovSettings'));

  // main launch card
  $('#accDDBtn').addEventListener('click', () => {
    $('#verDDMenu').classList.add('hidden');
    $('#accDDMenu').classList.toggle('hidden');
  });
  $('#verDDBtn').addEventListener('click', () => {
    $('#accDDMenu').classList.add('hidden');
    $('#verDDMenu').classList.toggle('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#accDD')) $('#accDDMenu').classList.add('hidden');
    if (!e.target.closest('#verDD')) $('#verDDMenu').classList.add('hidden');
  });
  $('#accDDMenu').addEventListener('click', async (e) => {
    const act = e.target.closest('.dd-item[data-act]');
    if (act) {
      $('#accDDMenu').classList.add('hidden');
      if (act.dataset.act === 'add') {
        openModal('ovAccounts');
      } else if (act.dataset.act === 'del') {
        const a = activeAccount();
        if (!a) return;
        if (!confirm(`Удалить аккаунт «${a.name}»?`)) return;
        S = await api.removeAccount(a.id);
        renderAll();
        refreshInstalled();
        toast('Аккаунт удалён');
      }
      return;
    }
    const item = e.target.closest('.dd-item[data-aid]');
    if (!item) return;
    $('#accDDMenu').classList.add('hidden');
    S = await api.selectAccount(item.dataset.aid);
    renderAll();
    refreshInstalled();
  });
  $('#verDDMenu').addEventListener('click', async (e) => {
    const item = e.target.closest('.dd-item[data-pid]');
    if (!item) return;
    $('#verDDMenu').classList.add('hidden');
    S = await api.selectProfile(item.dataset.pid);
    renderAll();
    refreshInstalled();
  });
  $('#accAddBtn').addEventListener('click', () => openModal('ovAccounts'));
  $('#accDelBtn').addEventListener('click', async () => {
    const acc = activeAccount();
    if (!acc) return;
    if (!confirm(`Удалить аккаунт «${acc.name}»?`)) return;
    S = await api.removeAccount(acc.id);
    renderAll();
    refreshInstalled();
    toast('Аккаунт удалён');
  });
  $('#verAddBtn').addEventListener('click', openVersionsModal);
  $('#verFolderBtn').addEventListener('click', () => api.openGameDir());
  $('#verDelBtn').addEventListener('click', async () => {
    const p = activeProfile();
    if (!p) return;
    if (!confirm(`Удалить версию «${p.name}» вместе с файлами (моды, настройки, сохранения)?`)) return;
    S = await api.removeProfile(p.id);
    renderAll();
    refreshInstalled();
    toast('Версия удалена');
  });
  $('#playBtn').addEventListener('click', startPlay);
  $('#btnMods').addEventListener('click', () => openModal('ovAddons'));
  $('#navVersions').addEventListener('click', openVersionsModal);
  $('#navFolder').addEventListener('click', () => api.openGameDir());
  $('#navSupport').addEventListener('click', () => api.openExternal('https://lymucloud.ru/support'));
  SkinStage.start();
  // modal common close
  document.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-close]');
    if (closer) {
      closeModal(closer.dataset.close);
      return;
    }
    const ov = e.target.closest('.overlay');
    if (ov && e.target === ov) {
      if (ov.id === 'ovUpdate') {
        if (updateDownloading) return;
        updateDismissed = true;
      }
      closeModal(ov.id);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeTopModal();
    if (e.key === 'Enter') {
      if (!$('#ovAccounts').classList.contains('hidden')) {
        if (!$('#accPaneOffline').classList.contains('hidden') && document.activeElement === $('#offlineNick')) addOfflineAccount();
        else if (!$('#accPaneMicrosoft').classList.contains('hidden') && document.activeElement === $('#msClientId')) $('#msStart').click();
        else if (!$('#accPaneEly').classList.contains('hidden') && (document.activeElement === $('#elyUser') || document.activeElement === $('#elyPass'))) elyLogin();
      } else if (!$('#ovUrl').classList.contains('hidden') && document.activeElement === $('#modUrlInput')) {
        $('#modUrlInstall').click();
      }
    }
  });

  // accounts modal
  $('#accTabs').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-tab');
    if (b) setAccTab(b.dataset.atab);
  });
  $('#offlineAdd').addEventListener('click', addOfflineAccount);
  $('#elyLogin').addEventListener('click', elyLogin);
  $('#elyRegister').addEventListener('click', () => api.openExternal('https://ely.by'));
  $('#msStart').addEventListener('click', async () => {
    if (msAuth.active) {
      await api.cancelMicrosoft();
      msAuth.active = false;
      msAuth.status = '';
      renderMsBox();
      toast('Вход отменён');
      return;
    }
    const clientId = $('#msClientId').value.trim();
    if (!clientId) { toast('Укажите Azure Client ID для входа Microsoft', 'err'); return; }
    let res;
    try { res = await api.startMicrosoft(clientId); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
    if (res.ok) {
      msAuth.active = true;
      msAuth.code = res.data.user_code;
      msAuth.uri = res.data.verification_uri || 'https://microsoft.com/link';
      msAuth.status = 'Ожидаем подтверждение в браузере…';
      msAuth.statusKind = '';
      renderMsBox();
      try { S = await api.state(); } catch (_) {}
      try { await api.openExternal(msAuth.uri); } catch (_) {}
    } else {
      toast(res.error || 'Ошибка входа Microsoft', 'err', 6000);
    }
  });
  $('#msOpenLink').addEventListener('click', () => api.openExternal(msAuth.uri || 'https://microsoft.com/link'));

  // versions modal
  let vSearchTimer = null;
  $('#vSearch').addEventListener('input', () => {
    clearTimeout(vSearchTimer);
    vSearchTimer = setTimeout(() => {
      versions.query = $('#vSearch').value.trim();
      loadVersions();
    }, 280);
  });
  $('#vRefresh').addEventListener('click', () => { loadVersions(); });
  $('#vList').addEventListener('click', (e) => {
    const row = e.target.closest('.v-row');
    if (!row) return;
    versions.selected = row.dataset.vid;
    versions.loaders = [];
    versions.loaderVersion = '';
    onVersionSelected();
  });
  $('#vList').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('.v-row');
    if (!row) return;
    e.preventDefault();
    versions.selected = row.dataset.vid;
    versions.loaders = [];
    versions.loaderVersion = '';
    onVersionSelected();
  });
  $('#loaderGrid').addEventListener('click', async (e) => {
    const b = e.target.closest('.loader-item');
    if (!b || b.dataset.loader === versions.loader) return;
    versions.loader = b.dataset.loader;
    versions.loaders = [];
    versions.loaderVersion = '';
    renderVersionSide();
    if (versions.loader !== 'vanilla') await fetchLoaderVersions();
  });
  $('#loaderVerSelect').addEventListener('change', (e) => {
    versions.loaderVersion = e.target.value;
    renderVersionSide();
  });
  $('#boostToggle').addEventListener('click', () => setBoost(!boost.enabled));
  $('#installBtn').addEventListener('click', doInstall);

  // addons
  $('#addonsTabs').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-tab');
    if (b) setAddonsTab(b.dataset.atab);
  });
  $('#modsSourceSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-source]');
    if (!b || b.dataset.source === modsState.source) return;
    modsState.source = b.dataset.source;
    syncAddonControls();
    runModsSearch();
  });
  $('#modsTypeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mtype]');
    if (!b || b.dataset.mtype === modsState.type) return;
    modsState.type = b.dataset.mtype;
    if (modsState.type === 'modpack') modsState.category = '';
    syncAddonControls();
    runModsSearch();
  });
  $('#catPills').addEventListener('click', (e) => {
    const b = e.target.closest('.cat-pill');
    if (!b || (b.dataset.cat || '') === (modsState.category || '')) return;
    modsState.category = b.dataset.cat || '';
    syncAddonControls();
    if (modsState.tab !== 'catalog') setAddonsTab('catalog');
    runModsSearch();
  });
  let modsSearchTimer = null;
  $('#modsQuery').addEventListener('input', () => {
    clearTimeout(modsSearchTimer);
    modsSearchTimer = setTimeout(() => { if (modsState.tab === 'catalog') runModsSearch(); }, 450);
  });
  $('#modsQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') runModsSearch(); });
  $('#modsSearchBtn').addEventListener('click', runModsSearch);
  $('#modsRefreshBtn').addEventListener('click', () => {
    if (modsState.tab === 'installed') refreshInstalled(); else runModsSearch();
  });
  $('#addonsMore').addEventListener('click', loadMoreMods);
  $('#modsGrid').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-install]');
    if (!b) return;
    installModById(b.dataset.install, b.dataset.itype, b.dataset.isource);
  });
  $('#modsInstalled').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-rmmod]');
    if (!b) return;
    const res = await api.removeMod(b.dataset.rmmod);
    if (res.ok) {
      toast('Мод удалён');
      await refreshInstalled();
    } else toast('Не удалось удалить: ' + res.error, 'err');
  });
  $('#addonByFile').addEventListener('click', installModpackFromFile);
  $('#addonByUrl').addEventListener('click', () => {
    openModal('ovUrl');
    setTimeout(() => { const inp = $('#modUrlInput'); if (inp) inp.focus(); }, 60);
  });
  $('#modUrlInstall').addEventListener('click', async () => {
    const link = $('#modUrlInput').value.trim();
    if (!link) { toast('Вставьте ссылку на мод или модпак', 'err'); return; }
    $('#modUrlInstall').disabled = true;
    let res;
    try { res = await api.resolveModUrl(link); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
    $('#modUrlInstall').disabled = false;
    if (!res.ok) { toast(res.error || 'Не удалось распознать ссылку', 'err', 5500); return; }
    $('#modUrlInput').value = '';
    closeModal('ovUrl');
    if (modalStack.includes('ovAddons')) setAddonsTab('catalog');
    await installModById(res.data.id, res.data.type, res.data.source);
  });

  // settings
  $('#setAutoMemory').addEventListener('click', async () => {
    const st = S.config.settings;
    if (st.autoMemory !== false) {
      const cur = Math.max(1024, Math.min(32768, Number(S.autoMemoryMb) || 4096));
      await saveSettingsPatch({ autoMemory: false, maxRamMb: cur });
    } else {
      await saveSettingsPatch({ autoMemory: true });
    }
  });
  $('#setMaxRamRange').addEventListener('input', (e) => {
    $('#memVal').textContent = e.target.value + ' МБ';
  });
  $('#setMaxRamRange').addEventListener('change', (e) => {
    saveSettingsPatch({ autoMemory: false, maxRamMb: Number(e.target.value) || 4096 });
  });
  $('#aikarBtn').addEventListener('click', async () => {
    $('#setJvmArgs').value = AIKAR_FLAGS;
    await saveSettingsPatch({ jvmArgs: AIKAR_FLAGS });
    toast('Флаги Aikar\'s Flags применены', 'ok');
  });
  $('#setJvmArgs').addEventListener('change', (e) => saveSettingsPatch({ jvmArgs: e.target.value }));
  $('#setJavaPick').addEventListener('click', async () => {
    const file = await api.pickFile({ filters: [{ name: 'Java', extensions: ['exe', ''] }, { name: 'Все файлы', extensions: ['*'] }] });
    if (file) { $('#setJavaPath').value = file; await saveSettingsPatch({ javaPath: file }); }
  });
  $('#setJavaClear').addEventListener('click', async () => {
    $('#setJavaPath').value = '';
    await saveSettingsPatch({ javaPath: '' });
  });
  $('#setAfterLaunch').addEventListener('change', (e) => saveSettingsPatch({ afterLaunch: e.target.value }));
  $('#setSpeedLimit').addEventListener('change', (e) => saveSettingsPatch({ speedLimitKb: Math.max(0, Number(e.target.value) || 0) }));
  $('#checkUpdatesBtn').addEventListener('click', () => checkUpdates(false));

  // update modal
  $('#updLater').addEventListener('click', () => { if (updateDownloading) return; updateDismissed = true; closeModal('ovUpdate'); });
  $('#updClose').addEventListener('click', () => { if (updateDownloading) return; updateDismissed = true; closeModal('ovUpdate'); });
  $('#updInstall').addEventListener('click', startUpdateDownload);
  $('#updVt').addEventListener('click', () => {
    if (!updateInfo) return;
    const sha = String(updateInfo.sha256 || '').trim().toLowerCase();
    const url = String(updateInfo.virustotal || (sha ? 'https://www.virustotal.com/gui/file/' + sha : '')).trim();
    if (/^https:\/\//i.test(url)) api.openExternal(url);
  });
}

/* ============================================================
   MAIN EVENTS
   ============================================================ */
function setupListeners() {
  api.onInstallProgress((p) => {
    if (!install.installing) return;
    install.progress = p || install.progress;
    updateInstallUI();
  });
  api.onInstallLog((ev) => {
    if (!ev || ev.text == null) return;
    install.log.push(String(ev.text));
    if (install.log.length > 300) install.log = install.log.slice(-300);
    if (install.installing) updateInstallUI();
  });
  api.onGameState((st) => {
    if (!st) return;
    game.status = st.status;
    game.message = st.message || '';
    if (st.pid) game.pid = st.pid;
    if (st.state) S = st.state;
    else if (st.stats && S) S.stats = st.stats;
    if (st.status === 'exited') toast(st.message || 'Игра закрыта');
    if (st.status === 'error') toast(st.message || 'Ошибка запуска', 'err', 5500);
    renderAll();
    if (st.status === 'exited' || st.status === 'error') refreshInstalled();
  });
  api.onModsLog((ev) => {
    if (!ev || ev.text == null) return;
    if (modsState.installingId) setAddonStatus(String(ev.text), '');
  });
  api.onAuthMs((ev) => {
    if (!ev) return;
    if (ev.stage === 'code') {
      msAuth.active = true;
      msAuth.code = ev.user_code;
      msAuth.uri = ev.verification_uri || 'https://microsoft.com/link';
      msAuth.status = 'Ожидаем подтверждение в браузере…';
      msAuth.statusKind = '';
      renderMsBox();
    } else if (ev.stage === 'exchanging') {
      msAuth.status = 'Получаем токен Minecraft…';
      msAuth.statusKind = '';
      renderMsBox();
    } else if (ev.stage === 'success') {
      msAuth.active = false;
      msAuth.status = '';
      if (ev.state) S = ev.state;
      renderAll();
      refreshInstalled();
      if (modalStack.includes('ovAccounts')) closeModal('ovAccounts');
      toast('Вход выполнен: ' + (ev.account ? ev.account.name : 'Microsoft'), 'ok');
    } else if (ev.stage === 'error') {
      msAuth.active = false;
      msAuth.status = ev.error || 'Ошибка входа';
      msAuth.statusKind = 'err';
      renderMsBox();
      toast('Microsoft: ' + (ev.error || 'Ошибка входа'), 'err', 6500);
    }
  });
  api.onUpdateProgress((p) => {
    if (!p) return;
    const bar = $('#updProgressBar');
    const pct = $('#updProgressPct');
    const txt = $('#updProgressText');
    if (bar) bar.style.width = (p.pct != null ? p.pct : 30) + '%';
    if (pct) pct.textContent = p.pct != null ? p.pct + '%' : '';
    if (txt) {
      const mb = p.total ? `${(p.received / 1048576).toFixed(1)} / ${(p.total / 1048576).toFixed(1)} МБ` : `${((p.received || 0) / 1048576).toFixed(1)} МБ`;
      txt.textContent = 'Загрузка обновления… ' + mb;
    }
  });
}

/* ============================================================
   INIT
   ============================================================ */
async function init() {
  S = await api.state();
  bind();
  setupListeners();
  renderAll();
  refreshInstalled();
  setTimeout(() => checkUpdates(true), 900);
  setInterval(() => { if (!updateDownloading && !updateDismissed) checkUpdates(true); }, 30 * 60 * 1000);
}

init().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;left:12px;bottom:12px;color:#f87171;font:12px monospace;z-index:9999">Ошибка запуска интерфейса: ${esc(String((e && e.message) || e))}</div>`);
});
