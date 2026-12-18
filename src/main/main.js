'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Меньше памяти: без GPU-композитинга, spare-renderer процесса и с ограниченным V8 heap.
if (process.platform === 'win32' || process.platform === 'linux') {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('in-process-gpu');
  app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess,Translate,BackForwardCache,MediaRouter,OptimizationHints,CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=96 --max-semi-space-size=4');
}
const store = require('./store');
const minecraft = require('./minecraft');
const { ensureJava } = require('./java');
const auth = require('./auth');
const mods = require('./mods');
const updater = require('./updater');
const downloader = require('./downloader');
const offlinefix = require('./offlinefix');
const elyby = require('./elyby');
const { Version, MinecraftFolder, launch, LaunchPrecheck } = require('@xmcl/core');

let win = null;
let gameProcess = null;
let gameStartedAt = 0;
let gameProfileId = null;
let msAuthCancelled = false;
let lastUpdateInfo = null;

const LOADER_LABELS = {
  vanilla: 'Vanilla',
  fabric: 'Fabric',
  quilt: 'Quilt',
  forge: 'Forge',
  neoforge: 'NeoForge',
  optifine: 'OptiFine'
};

function send(channel, payload) {
  try {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  } catch (_) {}
}

function clamp(n, min, max, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

// --userType понимают по-разному: 1.18+ знает 'msa', у 1.16–1.17 есть только 'legacy'/'mojang'.
function mcVersionAtLeast(version, major, minor) {
  const m = String(version || '').match(/^(\d+)\.(\d+)/);
  if (!m) return true;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a > major || (a === major && b >= minor);
}

// Физическое разрешение основного монитора (для игры важны реальные пиксели, а не DIP).
function primaryDisplaySize() {
  try {
    const d = screen.getPrimaryDisplay();
    const sf = Number(d.scaleFactor) || 1;
    const w = Math.round((d.size && d.size.width ? d.size.width : 1920) * sf);
    const h = Math.round((d.size && d.size.height ? d.size.height : 1080) * sf);
    return { width: Math.max(320, w), height: Math.max(240, h) };
  } catch (_) {
    return { width: 1920, height: 1080 };
  }
}

// Включён ли полный экран в options.txt профиля (игра применяет его сама после старта).
function profileUsesFullscreen(profileDir) {
  try {
    const file = path.join(profileDir, 'options.txt');
    if (!fs.existsSync(file)) return false;
    const m = fs.readFileSync(file, 'utf8').match(/^fullscreen:(\w+)/m);
    return !!m && m[1] === 'true';
  } catch (_) {
    return false;
  }
}

// v1.0.9: современные версии Minecraft включают «эксклюзивный полный экран» (exclusiveFullscreen),
// из-за которого монитор реально переключает режим (разрешение/частоту) и рабочий стол «ломается».
// Если в options.txt профиля этот параметр есть — выключаем его; для новых версий, где он ещё
// не появился в файле, добавляем его сразу после строки fullscreen (старые версии его игнорируют).
function patchExclusiveFullscreen(profileDir, mcVersion) {
  try {
    const file = path.join(profileDir, 'options.txt');
    if (!fs.existsSync(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    if (/^exclusiveFullscreen:/m.test(text)) {
      const next = text.replace(/^exclusiveFullscreen:\w+/m, 'exclusiveFullscreen:false');
      if (next !== text) fs.writeFileSync(file, next);
      return;
    }
    const m = String(mcVersion || '').match(/^(\d+)\.(\d+)/);
    const major = m ? Number(m[1]) : 0;
    const minor = m ? Number(m[2]) : 0;
    const modern = major >= 2 || (major === 1 && minor >= 21);
    if (!modern || !/^fullscreen:/m.test(text)) return;
    fs.writeFileSync(file, text.replace(/^(fullscreen:\w+)$/m, '$1\nexclusiveFullscreen:false'));
  } catch (_) {}
}

function autoMemoryMb() {
  const totalMb = Math.floor(os.totalmem() / 1048576);
  const half = Math.round((totalMb * 0.5) / 64) * 64;
  return Math.max(1024, Math.min(8192, half));
}

function effectiveMaxMemory(cfg) {
  if (cfg.settings.autoMemory !== false) return autoMemoryMb();
  return Math.round(clamp(cfg.settings.maxRamMb, 512, 65536, 4096));
}

function appStats() {
  const cfg = store.load();
  let memKb = 0;
  try {
    for (const m of app.getAppMetrics()) {
      memKb += Number(m && m.memory && (m.memory.workingSetSize || m.memory.privateBytes) || 0);
    }
  } catch (_) {}
  if (!memKb) {
    try { memKb = process.memoryUsage().rss / 1024; } catch (_) {}
  }
  const runningMs = gameProcess && gameStartedAt ? Date.now() - gameStartedAt : 0;
  const profile = activeProfile();
  const activePlayMs = profile
    ? (Number(profile.playMs) || 0) + (gameProcess && gameProfileId === profile.id ? runningMs : 0)
    : 0;
  return {
    version: app.getVersion(),
    memMb: Math.max(1, Math.round(memKb / 1024)),
    totalPlayMs: Math.max(0, (cfg.stats.totalPlayMs || 0) + runningMs),
    lastLaunchMs: Number(cfg.stats.lastLaunchMs) || 0,
    activePlayMs,
    running: !!gameProcess,
    pid: gameProcess ? gameProcess.pid : null
  };
}

function appState() {
  const cfg = store.load();
  return {
    config: cfg,
    dataDir: store.dataDir(),
    baseDir: store.baseDir(),
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    loaders: LOADER_LABELS,
    stats: appStats(),
    effectiveMemoryMb: effectiveMaxMemory(cfg),
    autoMemoryMb: autoMemoryMb(),
    totalRamMb: Math.floor(os.totalmem() / 1048576)
  };
}

function activeProfile() {
  const cfg = store.load();
  return cfg.profiles.find((p) => p.id === cfg.activeProfileId) || null;
}

function activeAccount() {
  const cfg = store.load();
  return cfg.accounts.find((a) => a.id === cfg.activeAccountId) || null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    frame: false,
    backgroundColor: '#08080a',
    show: false,
    title: 'LymuCloud Launcher',
    icon: path.join(__dirname, '..', 'renderer', 'assets', 'logo.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: true
    }
  });
  win.once('ready-to-show', () => win.show());
  // Никаких новых окон и переходов внутри приложения: внешние ссылки открываем в браузере.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(String(url || ''))) shell.openExternal(String(url));
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const cur = win && win.webContents ? win.webContents.getURL() : '';
    if (url !== cur) {
      e.preventDefault();
      if (/^https?:\/\//i.test(String(url || ''))) shell.openExternal(String(url));
    }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
}

async function refreshMicrosoftIfNeeded(account, cfg, log) {
  if (!account || account.type !== 'microsoft') return account;
  const clientId = String(cfg.settings.microsoftClientId || '').trim();
  const expiresAt = Number(account.expiresAt) || 0;
  const nearExpiry = !expiresAt || Date.now() >= expiresAt - 5 * 60 * 1000;
  if (!nearExpiry || !account.refreshToken || !clientId) return account;
  log && log('Обновляем сессию Microsoft…');
  try {
    const tokens = await auth.msRefresh(account.refreshToken, clientId);
    const fresh = await auth.msExchangeForMinecraft(tokens);
    const updated = {
      ...account,
      ...fresh,
      id: account.id,
      createdAt: account.createdAt || fresh.createdAt
    };
    const idx = cfg.accounts.findIndex((a) => a.id === account.id);
    if (idx >= 0) {
      cfg.accounts[idx] = updated;
      store.save();
    }
    return updated;
  } catch (e) {
    // Если старый токен ещё формально жив — пробуем запустить с ним, иначе просим войти заново.
    if (expiresAt && Date.now() < expiresAt - 60 * 1000) {
      log && log('Не удалось обновить токен Microsoft (' + e.message + '), пробуем текущий…');
      return account;
    }
    throw new Error('Сессия Microsoft истекла. Войдите в аккаунт Microsoft заново. (' + e.message + ')');
  }
}

async function createOrUpdateProfile({ mcVersion, loader = 'vanilla', loaderVersion, versionId, name, source = 'manual' }) {
  const cfg = store.load();
  const baseDir = store.baseDir();
  const isPack = source === 'modpack';
  const id = isPack
    ? `${mcVersion}-${loader}-${Date.now().toString(36)}`
    : `${mcVersion}-${loader}`.replace(/[^a-zA-Z0-9._-]/g, '_');
  const profile = {
    id,
    name: name || `${mcVersion} ${LOADER_LABELS[loader] || loader}`,
    mcVersion,
    loader,
    loaderVersion: loaderVersion || '',
    versionId,
    source,
    createdAt: Date.now()
  };
  const idx = cfg.profiles.findIndex((p) => p.id === id);
  if (idx >= 0) cfg.profiles[idx] = { ...cfg.profiles[idx], ...profile, createdAt: cfg.profiles[idx].createdAt || Date.now(), playMs: cfg.profiles[idx].playMs || 0 };
  else cfg.profiles.unshift({ ...profile, playMs: 0 });
  cfg.activeProfileId = id;
  store.save();
  const profileDir = path.join(baseDir, 'profiles', id);
  fs.mkdirSync(path.join(profileDir, 'mods'), { recursive: true });
  return cfg.profiles.find((p) => p.id === id);
}

async function handleInstall({ mcVersion, loader = 'vanilla', loaderVersion, optifineJar, name, source, boost }) {
  const cfg = store.load();
  const baseDir = store.baseDir();
  const log = (text) => send('install:log', { text: String(text) });
  let javaExe = cfg.settings.javaPath && fs.existsSync(cfg.settings.javaPath) ? cfg.settings.javaPath : null;
  if (!javaExe && ['forge', 'neoforge', 'optifine'].includes(loader)) {
    send('install:progress', { stage: 'Java', pct: 0, name: '' });
    const major = await minecraft.getJavaMajor(baseDir, mcVersion);
    javaExe = await ensureJava(mcVersion, baseDir, log, major);
  }
  const res = await minecraft.installProfile({
    mcVersion,
    loader,
    loaderVersion,
    optifineJar,
    javaExe,
    baseDir,
    log,
    onProgress: (p) => send('install:progress', p)
  });
  const profile = await createOrUpdateProfile({
    mcVersion,
    loader,
    loaderVersion: res.loaderVersion,
    versionId: res.versionId,
    name,
    source: source || 'manual'
  });
  // Готовая оптимизированная сборка: после установки версии добавляем моды на FPS.
  let boostResult = null;
  if (boost) {
    if (profile.loader === 'fabric') {
      try {
        send('install:progress', { stage: 'Буст FPS', pct: 97, name: '' });
        boostResult = await mods.installFpsBoostMods({ profile, baseDir, log });
        log(`Буст FPS: установлено модов — ${boostResult.installed.length}` +
          (boostResult.skipped.length ? `, пропущено: ${boostResult.skipped.join(', ')}` : ''));
        send('install:progress', { stage: 'Готово', pct: 100, name: '' });
      } catch (e) {
        log('Буст FPS: ошибка — ' + e.message);
        boostResult = { installed: [], skipped: [], error: e.message };
      }
    } else {
      log('Буст FPS: доступен только для Fabric — пропущен');
      boostResult = { installed: [], skipped: [], error: 'Буст доступен только для Fabric' };
    }
  }
  return { profile, state: appState(), boost: boostResult };
}

async function handlePlay({ profileId, accountId } = {}) {
  if (gameProcess) throw new Error('Игра уже запущена');
  const cfg = store.load();
  const profile = profileId ? cfg.profiles.find((p) => p.id === profileId) : activeProfile();
  let account = accountId ? cfg.accounts.find((a) => a.id === accountId) : activeAccount();
  if (!profile) throw new Error('Сначала установите версию');
  if (!account) throw new Error('Сначала добавьте аккаунт (Офлайн или Microsoft)');
  const baseDir = store.baseDir();
  const profileDir = store.profileDir(profile);
  fs.mkdirSync(path.join(profileDir, 'mods'), { recursive: true });
  const log = (text) => send('game:log', { text: String(text) });

  send('game:state', { status: 'launching', message: 'Подготовка…' });
  account = await refreshMicrosoftIfNeeded(account, cfg, (t) => {
    log(t);
    send('game:state', { status: 'launching', message: t });
  });
  let javaPath = cfg.settings.javaPath && fs.existsSync(cfg.settings.javaPath) ? cfg.settings.javaPath : null;
  if (!javaPath) {
    const major = await minecraft.getJavaMajor(baseDir, profile.mcVersion);
    javaPath = await ensureJava(profile.mcVersion, baseDir, (t) => {
      log(t);
      send('game:state', { status: 'launching', message: t });
    }, major);
  }

  // Ely.by: тихо обновляем токен и подключаем authlib-injector (подмена адресов authlib на Ely.by).
  let yggdrasilAgent = null;
  if (account.type === 'elyby') {
    try {
      const refreshed = await auth.elyRefresh(account);
      if (refreshed && refreshed.accessToken && refreshed.accessToken !== account.accessToken) {
        const c2 = store.load();
        const idx = c2.accounts.findIndex((a) => a.id === account.id);
        if (idx >= 0) { c2.accounts[idx] = { ...c2.accounts[idx], ...refreshed }; store.save(); }
        account = { ...account, ...refreshed };
      }
    } catch (_) {}
    const jar = await elyby.ensureAuthlibInjector(baseDir, (t) => {
      log(t);
      send('game:state', { status: 'launching', message: t });
    });
    yggdrasilAgent = { jar, server: elyby.ELY_API };
  }

  // Офлайн-аккаунтам и аккаунтам Ely.by включаем мультиплеер патчем authlib (в 1.16–1.17 клиент
  // блокирует кнопку «Сетевая игра», пока сервер прав не ответит, а этим аккаунтам он не отвечает).
  if (account.type === 'offline' || account.type === 'elyby') {
    try {
      const fix = offlinefix.ensureOfflineMultiplayerPatch(baseDir);
      if (fix.patched.length) log('Офлайн-мультиплеер включён (' + fix.patched.join(', ') + ')');
      for (const err of fix.errors) log('Офлайн-мультиплеер: ' + err);
    } catch (e) {
      log('Офлайн-мультиплеер: не удалось применить патч — ' + e.message);
    }
  }

  const folder = MinecraftFolder.from(baseDir);
  log(`Запуск ${profile.name} (${profile.versionId})…`);
  const version = await Version.parse(folder, profile.versionId);

  const extraJVMArgs = String(cfg.settings.jvmArgs || '')
    .split(/\s+/).map((s) => s.trim()).filter(Boolean);
  const maxMemory = effectiveMaxMemory(cfg);
  const minMemory = Math.min(Number(cfg.settings.minRamMb) || 512, maxMemory);

  // Разрешение игры: окно всегда создаём в размере рабочего стола (если включён «полный экран»
  // или он включён в самой игре), иначе — настроенный размер. ВАЖНО: аргумент --fullscreen
  // игре НЕ передаём (см. resolution.fullscreen: false ниже) — раньше он принудительно включал
  // полный экран на каждом запуске, а это переключало режим монитора (разрешение/частоту)
  // и «ломало» рабочий стол. В полный экран игрок при желании уходит сам по F11 — игра
  // запомнит это в options.txt.
  const desk = primaryDisplaySize();
  const bigWindow = !!cfg.settings.fullscreen || profileUsesFullscreen(profileDir);
  const winW = bigWindow ? desk.width : (Number(cfg.settings.width) || 854);
  const winH = bigWindow ? desk.height : (Number(cfg.settings.height) || 480);
  // Эксклюзивный полный экран новых версий (SDL) тоже переключает режим монитора — выключаем.
  patchExclusiveFullscreen(profileDir, profile.mcVersion);

  const opts = {
    version,
    gamePath: profileDir,
    resourcePath: baseDir,
    javaPath,
    gameProfile: { name: account.name, id: account.uuid },
    accessToken: account.accessToken,
    // Офлайн-аккаунты: 'msa' понимают только версии 1.18+ (как HMCL), у 1.16–1.17 в --userType
    // есть лишь legacy/mojang, иначе игра ругается на неизвестный тип. Мультиплеер для 1.16–1.17
    // всё равно включается патчем authlib (offlinefix), а не типом аккаунта.
    // Ely.by работает через authlib-injector и для всех версий использует 'mojang'.
    userType: account.type === 'elyby' ? 'mojang' : (mcVersionAtLeast(profile.mcVersion, 1, 18) ? 'msa' : 'mojang'),
    launcherName: 'LymuCloud Launcher',
    launcherBrand: 'LymuCloud',
    gameName: 'Minecraft',
    minMemory,
    maxMemory,
    extraJVMArgs,
    extraExecOption: { cwd: profileDir, windowsHide: false },
    // Проверку sha1 у библиотек пропускаем: для офлайн-аккаунтов authlib патчится
    // (включает мультиплеер), и его контрольная сумма уже не совпадает с манифестом.
    // Версию клиента, нативы и legacy-ассеты по-прежнему проверяем/распаковываем.
    prechecks: [LaunchPrecheck.checkVersion, LaunchPrecheck.checkNatives, LaunchPrecheck.linkAssets],
    resolution: {
      width: winW,
      height: winH,
      // v1.0.9: никогда не передаём --fullscreen игре принудительно (это переключало режим
      // монитора при запуске). Полный экран — только по F11 из самой игры.
      fullscreen: false
    }
  };
  if (yggdrasilAgent) opts.yggdrasilAgent = yggdrasilAgent;

  send('game:state', { status: 'launching', message: 'Запуск Java…' });
  const launchT0 = Date.now();
  const proc = await launch(opts);
  const lastLaunchMs = Date.now() - launchT0;
  gameProcess = proc;
  gameStartedAt = Date.now();
  gameProfileId = profile.id;
  const cfgNow = store.load();
  cfgNow.stats.lastLaunchMs = lastLaunchMs;
  store.save();
  send('game:state', { status: 'running', pid: proc.pid, message: 'Игра запущена', stats: appStats() });

  // Обновляем статистику при завершении игры
  let finished = false;
  const finish = (kind, code, message) => {
    if (finished) return;
    finished = true;
    const durationMs = gameStartedAt ? Math.max(0, Date.now() - gameStartedAt) : 0;
    if (gameProcess === proc) gameProcess = null;
    gameStartedAt = 0;
    gameProfileId = null;
    try {
      const c = store.load();
      c.stats.totalPlayMs = Math.max(0, (c.stats.totalPlayMs || 0) + durationMs);
      const p = c.profiles.find((x) => x.id === profile.id);
      if (p) p.playMs = (p.playMs || 0) + durationMs;
      store.save();
    } catch (_) {}
    send('game:state', {
      status: kind,
      code,
      message,
      stats: appStats(),
      state: appState()
    });
  };

  if (proc.stdout) proc.stdout.on('data', (d) => log(d.toString('utf8')));
  if (proc.stderr) proc.stderr.on('data', (d) => log(d.toString('utf8')));
  proc.on('error', (err) => {
    log('Ошибка процесса: ' + err.message);
    finish('error', null, err.message);
  });
  proc.on('exit', (code, signal) => {
    log(`Игра завершилась (код ${code}${signal ? ', сигнал ' + signal : ''})`);
    finish(code === 0 ? 'exited' : 'error', code, code === 0 ? 'Игра закрыта' : `Игра завершилась с кодом ${code}`);
  });

  const after = cfg.settings.afterLaunch || (cfg.settings.closeOnLaunch ? 'minimize' : 'keep');
  if (after === 'minimize') {
    try { win && win.minimize(); } catch (_) {}
  } else if (after === 'close') {
    setTimeout(() => { try { win && win.close(); } catch (_) {} }, 900);
  }
  return { pid: proc.pid, state: appState() };
}

function setupIpc() {
  ipcMain.handle('app:state', () => appState());
  ipcMain.handle('app:stats', () => appStats());

  ipcMain.handle('window:minimize', () => { win && win.minimize(); });
  ipcMain.handle('window:maximize', () => {
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle('window:close', () => { win && win.close(); });

  ipcMain.handle('shell:open', (_e, url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(String(url));
  });

  ipcMain.handle('settings:save', (_e, patch) => {
    const cfg = store.load();
    const next = { ...cfg.settings, ...(patch || {}) };
    next.autoMemory = next.autoMemory !== false;
    next.maxRamMb = Math.round(clamp(next.maxRamMb, 512, 65536, 4096));
    next.minRamMb = Math.round(clamp(next.minRamMb, 256, 65536, 512));
    if (next.minRamMb > next.maxRamMb) next.minRamMb = Math.min(512, next.maxRamMb);
    next.width = Math.round(clamp(next.width, 320, 7680, 854));
    next.height = Math.round(clamp(next.height, 240, 4320, 480));
    next.fullscreen = !!next.fullscreen;
    next.afterLaunch = ['keep', 'minimize', 'close'].includes(next.afterLaunch) ? next.afterLaunch : 'keep';
    next.closeOnLaunch = next.afterLaunch !== 'keep';
    next.speedLimitKb = Math.round(clamp(next.speedLimitKb, 0, 1000000, 0));
    next.gameDir = String(next.gameDir || '').trim();
    next.javaPath = String(next.javaPath || '').trim();
    next.microsoftClientId = String(next.microsoftClientId || '').trim();
    next.jvmArgs = String(next.jvmArgs || '');
    cfg.settings = next;
    store.save();
    downloader.setSpeedLimit(next.speedLimitKb);
    return appState();
  });

  ipcMain.handle('dialog:pickDir', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return res.canceled ? null : res.filePaths[0];
  });
  ipcMain.handle('dialog:pickFile', async (_e, opts = {}) => {
    const res = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: opts.filters || [{ name: 'Все файлы', extensions: ['*'] }]
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('versions:list', async (_e, opts) => {
    try {
      // Всегда показываем только релизы — без снапшотов и старых Alpha/Beta.
      return { ok: true, data: await minecraft.listVersions(store.baseDir(), { ...(opts || {}), releases: true, snapshots: false, old: false }) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('versions:loaders', async (_e, { mcVersion, loader }) => {
    try {
      return { ok: true, data: await minecraft.listLoaderVersions(loader, mcVersion) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('versions:install', async (_e, params) => {
    try {
      return { ok: true, data: await handleInstall(params || {}) };
    } catch (e) {
      send('install:log', { text: 'Ошибка: ' + e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('profiles:select', (_e, id) => {
    const cfg = store.load();
    if (cfg.profiles.some((p) => p.id === id)) {
      cfg.activeProfileId = id;
      store.save();
    }
    return appState();
  });

  ipcMain.handle('profiles:remove', (_e, id) => {
    const cfg = store.load();
    const p = cfg.profiles.find((x) => x.id === id);
    if (p) {
      cfg.profiles = cfg.profiles.filter((x) => x.id !== id);
      if (cfg.activeProfileId === id) cfg.activeProfileId = cfg.profiles[0] ? cfg.profiles[0].id : null;
      store.save();
      try { fs.rmSync(path.join(store.baseDir(), 'profiles', id), { recursive: true, force: true }); } catch (_) {}
    }
    return appState();
  });

  ipcMain.handle('game:play', async (_e, opts) => {
    try {
      return { ok: true, data: await handlePlay(opts || {}) };
    } catch (e) {
      send('game:state', { status: 'error', message: e.message, stats: appStats() });
      send('game:log', { text: 'Ошибка: ' + e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('game:stop', () => {
    if (gameProcess) {
      try { gameProcess.kill(); } catch (_) {}
    }
    return true;
  });
  ipcMain.handle('game:openDir', () => {
    const p = activeProfile();
    shell.openPath(p ? store.profileDir(p) : store.baseDir());
  });

  ipcMain.handle('mods:search', async (_e, params) => {
    try {
      const profile = activeProfile();
      const mcVersion = (params && params.mcVersion) || (profile && profile.mcVersion) || '';
      const loader = (params && params.loader) || (profile && profile.loader) || 'vanilla';
      const q = {
        query: (params && params.query) || '',
        type: (params && params.type) || 'mod',
        mcVersion,
        loader,
        category: (params && params.category) || '',
        offset: Math.max(0, Number(params && params.offset) || 0),
        limit: Math.max(1, Math.min(100, Number(params && params.limit) || 40))
      };
      const list = params.source === 'curseforge'
        ? await mods.searchCurseForge(q)
        : await mods.searchModrinth(q);
      return { ok: true, data: list, meta: { mcVersion, loader, hasProfile: !!profile } };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('mods:resolveUrl', async (_e, link) => {
    try {
      return { ok: true, data: await mods.resolveModUrl(link) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('mods:install', async (_e, { source, id, type }) => {
    const plog = (text) => send('mods:log', { text: String(text) });
    try {
      const baseDir = store.baseDir();
      const profile = activeProfile();
      const installToProfile = async (p) => {
        const r = await handleInstall({
          mcVersion: p.mcVersion,
          loader: p.loader,
          loaderVersion: p.loaderVersion,
          name: p.name,
          source: p.source || 'modpack'
        });
        return r.profile;
      };
      plog(`Установка из ${source === 'curseforge' ? 'CurseForge' : 'Modrinth'}…`);
      const res = source === 'curseforge'
        ? await mods.installCurseForgeProject({ projectId: id, projectType: type, profile, baseDir, log: plog, installToProfile })
        : await mods.installModrinthProject({ projectId: id, projectType: type, profile, baseDir, log: plog, installToProfile });
      return { ok: true, data: res, state: appState() };
    } catch (e) {
      plog('Ошибка: ' + e.message);
      return { ok: false, error: e.message, state: appState() };
    }
  });

  ipcMain.handle('modpack:installFile', async () => {
    const plog = (text) => send('mods:log', { text: String(text) });
    try {
      const res = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: 'Сборки', extensions: ['mrpack', 'zip'] }]
      });
      if (res.canceled || !res.filePaths[0]) return { ok: true, data: { cancelled: true } };
      const file = res.filePaths[0];
      const baseDir = store.baseDir();
      const installToProfile = async (p) => {
        const r = await handleInstall({
          mcVersion: p.mcVersion,
          loader: p.loader,
          loaderVersion: p.loaderVersion,
          name: p.name,
          source: 'modpack'
        });
        return r.profile;
      };
      let out;
      if (file.toLowerCase().endsWith('.mrpack')) {
        out = { modpack: true, ...(await mods.installMrpackFile(file, { baseDir, installToProfile, log: plog })) };
      } else {
        out = await mods.installCurseForgeZipFile(file, { baseDir, installToProfile, log: plog });
      }
      return { ok: true, data: out, state: appState() };
    } catch (e) {
      plog('Ошибка: ' + e.message);
      return { ok: false, error: e.message, state: appState() };
    }
  });

  ipcMain.handle('mods:list', () => {
    const p = activeProfile();
    if (!p) return { ok: true, data: [] };
    try { return { ok: true, data: mods.listProfileMods(p, store.baseDir()) }; }
    catch (e) { return { ok: false, error: e.message, data: [] }; }
  });
  ipcMain.handle('mods:remove', (_e, fileName) => {
    const p = activeProfile();
    if (!p) return { ok: false, error: 'Нет активного профиля' };
    try { mods.removeProfileMod(p, store.baseDir(), fileName); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------- Updates ----------
  ipcMain.handle('update:check', async () => {
    try {
      const info = await updater.checkForUpdates();
      lastUpdateInfo = info.available ? info : null;
      return { ok: true, info };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('update:download', async () => {
    try {
      if (!lastUpdateInfo) throw new Error('Обновление не найдено — проверьте обновления ещё раз');
      const res = await updater.downloadUpdate(lastUpdateInfo, (p) => send('update:progress', p));
      return { ok: true, data: res };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('update:install', () => {
    try {
      updater.installUpdate();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // ---------- Accounts ----------
  ipcMain.handle('accounts:addOffline', (_e, nickname) => {
    try {
      const cfg = store.load();
      const acc = auth.makeOfflineAccount(nickname);
      cfg.accounts.push(acc);
      cfg.activeAccountId = acc.id;
      store.save();
      return { ok: true, data: acc, state: appState() };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('accounts:elyLogin', async (_e, params) => {
    try {
      const acc = await auth.elyAuthenticate(params && params.username, params && params.password);
      const cfg = store.load();
      const ex = cfg.accounts.findIndex((a) => a.type === 'elyby' && a.name.toLowerCase() === acc.name.toLowerCase());
      if (ex >= 0) cfg.accounts[ex] = { ...acc, id: cfg.accounts[ex].id };
      else cfg.accounts.push(acc);
      cfg.activeAccountId = ex >= 0 ? cfg.accounts[ex].id : acc.id;
      store.save();
      return { ok: true, data: acc, state: appState() };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('accounts:select', (_e, id) => {
    const cfg = store.load();
    if (cfg.accounts.some((a) => a.id === id)) {
      cfg.activeAccountId = id;
      store.save();
    }
    return appState();
  });

  ipcMain.handle('accounts:remove', (_e, id) => {
    const cfg = store.load();
    cfg.accounts = cfg.accounts.filter((a) => a.id !== id);
    if (cfg.activeAccountId === id) cfg.activeAccountId = cfg.accounts[0] ? cfg.accounts[0].id : null;
    store.save();
    return appState();
  });

  ipcMain.handle('accounts:microsoftStart', async (_e, clientIdFromUi) => {
    const cfg = store.load();
    const clientId = String(clientIdFromUi || cfg.settings.microsoftClientId || '').trim();
    if (!clientId) return { ok: false, error: 'Укажите Azure Client ID (Application ID) для входа Microsoft' };
    try {
      const code = await auth.msDeviceCodeStart(clientId);
      if (clientId !== cfg.settings.microsoftClientId) {
        cfg.settings.microsoftClientId = clientId;
        store.save();
      }
      msAuthCancelled = false;
      send('auth:ms', { stage: 'code', user_code: code.user_code, verification_uri: code.verification_uri, expires_in: code.expires_in });
      // Poll in background
      (async () => {
        const started = Date.now();
        let interval = code.interval;
        let netFails = 0;
        while (!msAuthCancelled && Date.now() - started < code.expires_in * 1000) {
          await new Promise((r) => setTimeout(r, interval * 1000));
          if (msAuthCancelled) return;
          try {
            const r = await auth.msPollOnce(clientId, code.device_code);
            netFails = 0;
            if (r.ok) {
              send('auth:ms', { stage: 'exchanging' });
              try {
                const acc = await auth.msExchangeForMinecraft(r.tokens);
                const c = store.load();
                const ex = c.accounts.findIndex((a) => a.type === 'microsoft' && a.name === acc.name);
                if (ex >= 0) c.accounts[ex] = { ...c.accounts[ex], ...acc, id: c.accounts[ex].id };
                else c.accounts.push(acc);
                c.activeAccountId = ex >= 0 ? c.accounts[ex].id : acc.id;
                store.save();
                send('auth:ms', { stage: 'success', account: acc, state: appState() });
              } catch (exErr) {
                send('auth:ms', { stage: 'error', error: exErr.message || 'Ошибка входа Xbox/Minecraft' });
              }
              return;
            }
            if (r.error === 'authorization_pending') continue;
            if (r.error === 'slow_down') { interval += 5; continue; }
            if (r.error === 'expired_token') { send('auth:ms', { stage: 'error', error: 'Код устарел — начните вход заново' }); return; }
            if (r.error === 'authorization_declined') { send('auth:ms', { stage: 'error', error: 'Вход отклонён' }); return; }
            send('auth:ms', { stage: 'error', error: r.description || r.error || 'Ошибка авторизации' });
            return;
          } catch (pollErr) {
            netFails++;
            if (netFails <= 5 && !msAuthCancelled) {
              await new Promise((r) => setTimeout(r, 3000));
              continue;
            }
            send('auth:ms', { stage: 'error', error: pollErr.message || 'Ошибка сети при входе Microsoft' });
            return;
          }
        }
        if (!msAuthCancelled) send('auth:ms', { stage: 'error', error: 'Время ожидания входа истекло — начните заново' });
      })();
      return { ok: true, data: { user_code: code.user_code, verification_uri: code.verification_uri } };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('accounts:microsoftCancel', () => { msAuthCancelled = true; return true; });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    store.dataDir();
    try { downloader.setSpeedLimit(store.load().settings.speedLimitKb); } catch (_) {}
    setupIpc();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
