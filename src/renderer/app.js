'use strict';

const api = window.launcher;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

let S = null;
let page = 'play';
let game = { status: 'idle', message: '', log: [], pid: null };
let install = { installing: false, progress: { stage: '', pct: 0, name: '' }, log: [], lastOk: null };
let versions = {
  loaded: false, type: 'all', query: '', items: [], latest: null,
  selected: null, loader: 'vanilla', loaders: [], loaderVersion: '',
  loadingLoaders: false, loadersCache: {}, optifinePath: '', listLoading: false, reqId: 0
};
let modsState = {
  loaded: false, source: 'modrinth', type: 'mod', query: '', results: [],
  searching: false, installingId: null, log: [], installed: [], meta: null
};
let msAuth = { active: false, code: '', uri: 'https://microsoft.com/link', status: '', statusKind: '' };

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
  if (t === 'lymucloud') return 'LymuCloud';
  return 'Локальный профиль';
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
   NAVIGATION
   ============================================================ */
function showPage(next) {
  page = next;
  $$('#nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === next));
  $$('.page').forEach((p) => p.classList.toggle('active', p.id === 'page-' + next));
  const main = $('#main');
  if (main) main.scrollTop = 0;
  if (next === 'play') { renderPlay(); refreshInstalled(); }
  if (next === 'versions') {
    if (!versions.loaded && !versions.listLoading) loadVersions(); else renderVersionList();
    renderVersionSide();
  }
  if (next === 'mods') {
    updateModsContext();
    renderModsGrid();
    renderModsLog();
    renderInstalled();
    refreshInstalled();
  }
  if (next === 'accounts') renderAccounts();
  if (next === 'settings') renderSettings();
}

/* ============================================================
   SIDEBAR
   ============================================================ */
function renderSidebar() {
  const acc = activeAccount();
  if (acc) {
    $('#sideAva').textContent = acc.name.slice(0, 1).toUpperCase();
    $('#sideAccName').textContent = acc.name;
    $('#sideAccType').textContent = acctTypeLabel(acc.type);
  } else {
    $('#sideAva').textContent = '?';
    $('#sideAccName').textContent = 'Нет аккаунта';
    $('#sideAccType').textContent = 'Добавьте аккаунт';
  }
  const ver = $('#sideVer');
  if (ver && S) ver.textContent = 'LymuCloud Launcher v' + S.version;
}

/* ============================================================
   PLAY
   ============================================================ */
function renderPlay() {
  if (!S) return;
  const profile = activeProfile();
  const account = activeAccount();
  const nameEl = $('#playProfileName');
  const chipsEl = $('#playChips');
  const accEl = $('#playAccount');

  if (profile) {
    nameEl.textContent = profile.name;
    const chips = [];
    chips.push(`<span class="chip accent">Minecraft ${esc(profile.mcVersion)}</span>`);
    chips.push(`<span class="chip">${esc(loaderLabel(profile.loader))}${profile.loaderVersion && profile.loader !== 'optifine' ? ' ' + esc(profile.loaderVersion) : ''}</span>`);
    if (profile.source === 'modpack') chips.push('<span class="chip">Сборка</span>');
    const mc = modsState.installed.length;
    chips.push(`<span class="chip">${mc} ${plural(mc, 'мод', 'мода', 'модов')}</span>`);
    chipsEl.innerHTML = chips.join('');
  } else {
    nameEl.textContent = 'Профиль не выбран';
    chipsEl.innerHTML = '<span class="chip">Установите версию во вкладке «Версии»</span>';
  }

  if (account) {
    accEl.textContent = `Аккаунт: ${account.name} · ${acctTypeLabel(account.type)}`;
  } else {
    accEl.textContent = 'Аккаунт не выбран — добавьте его во вкладке «Аккаунты»';
  }

  const btn = $('#playBtn');
  const btnText = $('#playBtnText');
  const isRunning = game.status === 'running';
  const isLaunching = game.status === 'launching';
  btn.classList.toggle('is-stop', isRunning);
  btn.disabled = isLaunching;
  btnText.textContent = isRunning ? 'Остановить' : isLaunching ? 'Запуск…' : 'Играть';
  const playIcon = btn.querySelector('svg');
  if (isRunning) {
    playIcon.innerHTML = '<rect x="6" y="6" width="12" height="12" rx="2"/>';
    playIcon.classList.add('fill');
  } else {
    playIcon.innerHTML = '<polygon points="6 4 20 12 6 20 6 4"/>';
    playIcon.classList.add('fill');
  }

  const progCard = $('#playProgressCard');
  if (isLaunching) {
    progCard.classList.remove('hidden');
    $('#playProgStage').textContent = game.message || 'Подготовка…';
    $('#playProgPct').textContent = '';
    $('#playProgBar').style.width = '45%';
  } else if (game.status === 'running') {
    progCard.classList.add('hidden');
  } else {
    progCard.classList.add('hidden');
  }

  const logEl = $('#gameLog');
  const lines = game.log.slice(-400);
  logEl.textContent = lines.length ? lines.join('\n') : 'Готов к запуску. Выберите версию и аккаунт.';
  logEl.scrollTop = logEl.scrollHeight;

  renderProfiles();
}

function plural(n, one, few, many) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}

function renderProfiles() {
  const box = $('#profilesList');
  if (!S) return;
  const profiles = S.config.profiles || [];
  if (!profiles.length) {
    box.innerHTML = '<div class="card empty-line">Пока нет установленных версий. Откройте вкладку «Версии» и установите любую — от 1.7.10 до последних релизов.</div>';
    return;
  }
  box.innerHTML = profiles.map((p) => {
    const isActive = p.id === S.config.activeProfileId;
    return `<div class="profile-row ${isActive ? 'active' : ''}" data-pid="${esc(p.id)}">
      <div class="pr-main">
        <div class="pr-name">${esc(p.name)}</div>
        <div class="pr-meta">
          <span class="badge accent">${esc(p.mcVersion)}</span>
          <span class="badge">${esc(loaderLabel(p.loader))}${p.loaderVersion && p.loader !== 'optifine' ? ' ' + esc(p.loaderVersion) : ''}</span>
          ${p.source === 'modpack' ? '<span class="badge">Сборка</span>' : ''}
          ${isActive ? '<span class="badge accent">Активный</span>' : ''}
        </div>
      </div>
      <div class="pr-acts">
        ${!isActive ? `<button class="btn btn-ghost btn-sm" data-pact="select" data-pid="${esc(p.id)}">Выбрать</button>` : ''}
        <button class="btn btn-white btn-sm" data-pact="play" data-pid="${esc(p.id)}" ${game.status === 'launching' || (game.status === 'running' && !isActive) ? 'disabled' : ''}>${game.status === 'running' && isActive ? 'Остановить' : 'Играть'}</button>
        <button class="mini-btn" data-pact="remove" data-pid="${esc(p.id)}">Удалить</button>
      </div>
    </div>`;
  }).join('');
}

async function startPlay(profileId) {
  if (game.status === 'running') {
    await api.stopGame();
    return;
  }
  if (game.status === 'launching') return;
  const profile = profileId ? S.config.profiles.find((p) => p.id === profileId) : activeProfile();
  if (!profile) {
    toast('Сначала установите версию во вкладке «Версии»', 'err');
    showPage('versions');
    return;
  }
  const account = activeAccount();
  if (!account) {
    toast('Сначала добавьте аккаунт во вкладке «Аккаунты»', 'err');
    showPage('accounts');
    return;
  }
  game.log = [];
  game.status = 'launching';
  game.message = 'Подготовка…';
  renderPlay();
  let res;
  try {
    res = await api.play({ profileId: profile.id, accountId: account.id });
  } catch (e) {
    res = { ok: false, error: String(e && e.message || e) };
  }
  if (res && res.ok) {
    if (res.data && res.data.state) { S = res.data.state; renderSidebar(); renderPlay(); }
  } else {
    const eventAlreadyShown = game.status === 'error';
    game.status = 'error';
    if (!eventAlreadyShown) toast('Ошибка запуска: ' + ((res && res.error) || 'неизвестная ошибка'), 'err', 6000);
    renderPlay();
  }
}

/* ============================================================
   VERSIONS
   ============================================================ */
async function loadVersions() {
  const reqId = ++versions.reqId;
  versions.listLoading = true;
  renderVersionList();
  const res = await api.listVersions({ type: versions.type, query: versions.query });
  if (reqId !== versions.reqId) return;
  versions.listLoading = false;
  if (!res.ok) {
    versions.loaded = false;
    versions.items = [];
    $('#vList').innerHTML = `<div class="empty-line">Не удалось загрузить версии: ${esc(res.error)}</div>`;
    return;
  }
  versions.loaded = true;
  versions.items = res.data.versions || [];
  versions.latest = res.data.latest || null;
  if (!versions.selected) {
    const rel = versions.items.find((v) => v.type === 'release') || versions.items[0];
    if (rel) {
      versions.selected = rel.id;
      onVersionSelected(true);
    }
  }
  renderVersionList();
  renderVersionSide();
}

function renderVersionList() {
  const box = $('#vList');
  if (!box) return;
  if (versions.listLoading && !versions.items.length) {
    box.innerHTML = '<div class="empty-line">Загрузка версий…</div>';
    return;
  }
  if (!versions.items.length) {
    box.innerHTML = '<div class="empty-line">Ничего не найдено</div>';
    return;
  }
  const list = versions.items.slice(0, 250);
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
  const ofField = $('#optifineField');
  const select = $('#loaderVerSelect');
  const isOpt = versions.loader === 'optifine';
  const isVanilla = versions.loader === 'vanilla';

  ofField.classList.toggle('hidden', !isOpt);
  verField.classList.toggle('hidden', isVanilla || isOpt);

  if (!isVanilla && !isOpt) {
    $('#loaderVerLabel').textContent = `Версия ${loaderLabel(versions.loader)}`;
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
        return `<option value="${esc(l.version)}" ${l.version === versions.loaderVersion ? 'selected' : ''}>${esc(l.version)}${suffix}</option>`;
      }).join('');
    }
  }
  if (isOpt) $('#optifinePath').value = versions.optifinePath || '';

  const btn = $('#installBtn');
  let canInstall = !!versions.selected && !install.installing;
  if (!isVanilla && !isOpt) canInstall = canInstall && !versions.loadingLoaders && versions.loaders.length > 0 && !!versions.loaderVersion;
  if (isOpt) canInstall = canInstall && !!versions.optifinePath;
  btn.disabled = !canInstall;
  btn.textContent = install.installing
    ? 'Установка…'
    : (versions.loader === 'vanilla' ? 'Установить Vanilla' : `Установить ${loaderLabel(versions.loader)}`);
}

async function onVersionSelected(skipFetch) {
  renderVersionList();
  renderVersionSide();
  if (versions.loader !== 'vanilla' && versions.loader !== 'optifine' && !skipFetch) {
    await fetchLoaderVersions();
  }
}

async function fetchLoaderVersions() {
  if (!versions.selected) return;
  const { loader, selected } = versions;
  if (loader === 'vanilla' || loader === 'optifine') return;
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
  const res = await api.loaderVersions(selected, loader);
  // ignore stale responses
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
  if (versions.loader !== 'vanilla' && versions.loader !== 'optifine') params.loaderVersion = versions.loaderVersion;
  if (versions.loader === 'optifine') params.optifineJar = versions.optifinePath;
  install.installing = true;
  install.log = [];
  install.progress = { stage: 'Подготовка…', pct: 0, name: '' };
  install.lastOk = null;
  updateInstallUI();
  renderVersionSide();
  const res = await api.installVersion(params);
  install.installing = false;
  if (res.ok) {
    S = res.data.state;
    install.lastOk = res.data.profile;
    const item = versions.items.find((v) => v.id === versions.selected);
    if (item) item.installed = true;
    install.progress = { stage: 'Готово', pct: 100, name: '' };
    updateInstallUI();
    renderSidebar();
    renderVersionList();
    renderVersionSide();
    toast(`Установлено: ${res.data.profile.name}. Запуск — во вкладке «Играть»`, 'ok', 5000);
  } else {
    install.log.push('Ошибка: ' + res.error);
    updateInstallUI();
    renderVersionSide();
    toast('Ошибка установки: ' + res.error, 'err', 6000);
  }
}

/* ============================================================
   MODS
   ============================================================ */
function updateModsContext() {
  const el = $('#modsContext');
  if (!el || !S) return;
  const p = activeProfile();
  if (modsState.type === 'modpack') {
    el.textContent = 'Модпак создаст отдельный профиль и установится со всеми модами и настройками — активный профиль не изменится.';
    return;
  }
  if (!p) {
    el.textContent = 'Нет активного профиля — установите версию во вкладке «Версии», чтобы ставить моды.';
    return;
  }
  let txt = `Установка в активный профиль: ${p.name} · Minecraft ${p.mcVersion} · ${loaderLabel(p.loader)}`;
  if (p.loader === 'vanilla' || p.loader === 'optifine') txt += ' · для модов выберите Fabric, Forge, NeoForge или Quilt';
  el.textContent = txt;
}

function renderModsGrid() {
  const grid = $('#modsGrid');
  if (!grid) return;
  if (modsState.searching) {
    grid.innerHTML = '<div class="empty-line">Ищем в каталоге…</div>';
    return;
  }
  if (!modsState.results.length) {
    grid.innerHTML = '<div class="empty-line">Введите запрос и нажмите «Найти». Можно установить и готовую сборку кнопкой «Файл сборки…».</div>';
    return;
  }
  grid.innerHTML = modsState.results.map((m) => {
    const busy = modsState.installingId === m.id;
    const icon = m.icon
      ? `<img src="${esc(m.icon)}" alt="" loading="lazy">`
      : `<span>${esc((m.title || '?').slice(0, 1).toUpperCase())}</span>`;
    const dl = fmtNum(m.downloads);
    return `<article class="mod-card">
      <div class="mod-ic">${icon}</div>
      <div class="mod-body">
        <div class="mod-title" title="${esc(m.title)}">${esc(m.title)}</div>
        <div class="mod-author">${esc(m.author || '')}${m.author ? ' · ' : ''}${esc(m.type === 'modpack' ? 'Модпак' : 'Мод')}</div>
        <div class="mod-desc" title="${esc(m.description)}">${esc(m.description)}</div>
        <div class="mod-foot">
          <span class="mod-dl">${dl} загрузок</span>
          <button class="btn btn-white btn-sm" data-install="${esc(m.id)}" data-itype="${esc(m.type || modsState.type)}" ${modsState.installingId ? 'disabled' : ''}>${busy ? 'Установка…' : (m.type === 'modpack' ? 'Установить сборку' : 'Установить')}</button>
        </div>
      </div>
    </article>`;
  }).join('');
}

function renderModsLog() {
  const box = $('#modsLog');
  if (!box) return;
  box.textContent = modsState.log.length ? modsState.log.slice(-120).join('\n') : 'Здесь появится ход установки.';
  box.scrollTop = box.scrollHeight;
}

function renderInstalled() {
  const list = $('#modsInstalled');
  const count = $('#modsInstalledCount');
  if (!list) return;
  if (count) count.textContent = String(modsState.installed.length);
  if (!modsState.installed.length) {
    list.innerHTML = '<div class="installed-empty">В активном профиле пока нет модов.</div>';
    return;
  }
  list.innerHTML = modsState.installed.map((f) => `
    <div class="installed-item">
      <span title="${esc(f.name)}">${esc(f.name)}</span>
      <button data-rmmod="${esc(f.name)}" title="Удалить">×</button>
    </div>`).join('');
}

async function refreshInstalled() {
  if (!S) return;
  if (!activeProfile()) {
    modsState.installed = [];
    renderInstalled();
    renderPlay();
    return;
  }
  const res = await api.listMods();
  if (res && res.ok) {
    modsState.installed = res.data || [];
    renderInstalled();
    if (page === 'play') renderPlayChipsOnly();
  }
}

function renderPlayChipsOnly() {
  if (page !== 'play' || !S) return;
  const profile = activeProfile();
  if (!profile) return;
  const mc = modsState.installed.length;
  const chipsEl = $('#playChips');
  if (chipsEl) {
    const chips = [];
    chips.push(`<span class="chip accent">Minecraft ${esc(profile.mcVersion)}</span>`);
    chips.push(`<span class="chip">${esc(loaderLabel(profile.loader))}${profile.loaderVersion && profile.loader !== 'optifine' ? ' ' + esc(profile.loaderVersion) : ''}</span>`);
    if (profile.source === 'modpack') chips.push('<span class="chip">Сборка</span>');
    chips.push(`<span class="chip">${mc} ${plural(mc, 'мод', 'мода', 'модов')}</span>`);
    chipsEl.innerHTML = chips.join('');
  }
}

async function runModsSearch() {
  modsState.query = $('#modsQuery').value.trim();
  modsState.searching = true;
  renderModsGrid();
  const res = await api.searchMods({
    source: modsState.source,
    type: modsState.type,
    query: modsState.query
  });
  modsState.searching = false;
  if (res.ok) {
    modsState.results = res.data || [];
    modsState.meta = res.meta || null;
  } else {
    modsState.results = [];
    toast('Ошибка поиска: ' + res.error, 'err', 6000);
  }
  renderModsGrid();
}

async function installModById(id, type) {
  if (modsState.installingId) return;
  modsState.installingId = id;
  modsState.log = [];
  renderModsGrid();
  renderModsLog();
  const res = await api.installMod({ source: modsState.source, id, type });
  modsState.installingId = null;
  if (res.state) S = res.state;
  if (res.ok) {
    if (res.data && res.data.modpack) {
      const failed = Number(res.data.failed) || 0;
      toast(`Сборка «${res.data.packName}» установлена и выбрана${failed ? ' (не скачано файлов: ' + failed + ')' : ''}`, failed ? 'info' : 'ok', 5000);
    } else {
      toast(`Установлено файлов: ${(res.data && res.data.files ? res.data.files.length : 0)}`, 'ok');
    }
    if (res.data && res.data.modpack && page === 'mods') {
      // profile changed - switch to play so user can launch
    }
  } else {
    toast('Ошибка установки: ' + res.error, 'err', 6000);
  }
  updateModsContext();
  renderSidebar();
  await refreshInstalled();
  if (page === 'play') renderPlay();
  renderModsGrid();
  renderModsLog();
}

async function installModpackFromFile() {
  if (modsState.installingId) return;
  modsState.installingId = 'file';
  modsState.log = [];
  renderModsGrid();
  renderModsLog();
  const res = await api.installModpackFile();
  modsState.installingId = null;
  if (res.state) S = res.state;
  if (res.ok) {
    if (res.data && res.data.cancelled) {
      renderModsLog();
      renderModsGrid();
      return;
    }
    const failed = Number(res.data.failed) || 0;
    toast(`Сборка «${res.data.packName}» установлена и выбрана${failed ? ' (не скачано файлов: ' + failed + ')' : ''}`, failed ? 'info' : 'ok', 5000);
  } else {
    toast('Ошибка установки сборки: ' + res.error, 'err', 6000);
  }
  updateModsContext();
  renderSidebar();
  await refreshInstalled();
  renderModsGrid();
  renderModsLog();
}

/* ============================================================
   ACCOUNTS
   ============================================================ */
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

function renderAccounts() {
  if (!S) return;
  const acc = activeAccount();
  const row = $('#activeAccRow');
  if (acc) {
    row.innerHTML = `<span class="acc-ava">${esc(acc.name.slice(0, 1).toUpperCase())}</span>
      <div><b>${esc(acc.name)}</b><small>${esc(acctTypeLabel(acc.type))}${acc.email ? ' · ' + esc(acc.email) : ''}</small></div>`;
  } else {
    row.innerHTML = '<div><b>Аккаунт не выбран</b><small>Войдите или добавьте локальный профиль ниже.</small></div>';
  }

  const list = $('#accList');
  const accounts = S.config.accounts || [];
  if (!accounts.length) {
    list.innerHTML = '<div class="card empty-line">Сохранённых аккаунтов пока нет.</div>';
  } else {
    list.innerHTML = accounts.map((a) => {
      const isActive = a.id === S.config.activeAccountId;
      return `<div class="acc-row ${isActive ? 'active' : ''}">
        <span class="acc-ava">${esc(a.name.slice(0, 1).toUpperCase())}</span>
        <div class="acc-row-main">
          <b>${esc(a.name)}</b>
          <small>${esc(acctTypeLabel(a.type))}${a.email ? ' · ' + esc(a.email) : ''}</small>
        </div>
        ${isActive ? '<span class="badge accent">Активный</span>' : `<button class="btn btn-ghost btn-sm" data-aact="select" data-aid="${esc(a.id)}">Выбрать</button>`}
        <button class="mini-btn" data-aact="remove" data-aid="${esc(a.id)}">Удалить</button>
      </div>`;
    }).join('');
  }

  const msInput = $('#msClientId');
  if (msInput && document.activeElement !== msInput) {
    msInput.value = S.config.settings.microsoftClientId || '';
  }
  renderMsBox();
}

/* ============================================================
   SETTINGS
   ============================================================ */
function renderSettings() {
  if (!S) return;
  const st = S.config.settings;
  $('#setMinRam').value = st.minRamMb;
  $('#setMinRamRange').value = Math.min(Number($('#setMinRamRange').max), st.minRamMb);
  $('#setMaxRam').value = st.maxRamMb;
  $('#setMaxRamRange').value = Math.min(Number($('#setMaxRamRange').max), st.maxRamMb);
  $('#setJavaPath').value = st.javaPath || '';
  $('#setGameDir').value = st.gameDir || '';
  $('#setDataDir').textContent = `Данные лаунчера: ${S.dataDir} · База Minecraft: ${S.baseDir}`;
  $('#setWidth').value = st.width;
  $('#setHeight').value = st.height;
  $('#setFullscreen').checked = !!st.fullscreen;
  $('#setJvmArgs').value = st.jvmArgs || '';
  $('#setCloseOnLaunch').checked = !!st.closeOnLaunch;
}

async function saveSettingsFromForm() {
  const patch = {
    minRamMb: Number($('#setMinRam').value) || 512,
    maxRamMb: Number($('#setMaxRam').value) || 4096,
    javaPath: ($('#setJavaPath').value || '').trim(),
    gameDir: ($('#setGameDir').value || '').trim(),
    width: Number($('#setWidth').value) || 854,
    height: Number($('#setHeight').value) || 480,
    fullscreen: $('#setFullscreen').checked,
    jvmArgs: $('#setJvmArgs').value,
    closeOnLaunch: $('#setCloseOnLaunch').checked
  };
  const res = await api.saveSettings(patch);
  S = res;
  renderSettings();
  renderSidebar();
  renderPlay();
  $('#settingsNote').textContent = 'Сохранено';
  setTimeout(() => { const n = $('#settingsNote'); if (n) n.textContent = ''; }, 2500);
  toast('Настройки сохранены', 'ok');
}

/* ============================================================
   EVENT BINDING
   ============================================================ */
function bind() {
  // window controls
  $('#winMin').addEventListener('click', () => api.minimize());
  $('#winMax').addEventListener('click', () => api.maximize());
  $('#winClose').addEventListener('click', () => api.close());

  // nav
  $$('#nav .nav-item').forEach((b) => b.addEventListener('click', () => showPage(b.dataset.page)));
  $('#sideAcc').addEventListener('click', () => showPage('accounts'));

  // play
  $('#playBtn').addEventListener('click', () => startPlay());
  $('#openGameDir').addEventListener('click', () => api.openGameDir());
  $('#gotoVersions').addEventListener('click', () => showPage('versions'));
  $('#addVersionBtn').addEventListener('click', () => showPage('versions'));
  $('#clearGameLog').addEventListener('click', () => { game.log = []; renderPlay(); });
  $('#profilesList').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-pact]');
    if (!btn) return;
    const id = btn.dataset.pid;
    if (btn.dataset.pact === 'select') {
      S = await api.selectProfile(id);
      renderPlay();
      renderSidebar();
      refreshInstalled();
      updateModsContext();
      toast('Профиль выбран: ' + (activeProfile() ? activeProfile().name : ''), 'info');
    } else if (btn.dataset.pact === 'play') {
      if (S.config.activeProfileId !== id) S = await api.selectProfile(id);
      renderPlay();
      startPlay(id);
    } else if (btn.dataset.pact === 'remove') {
      const p = S.config.profiles.find((x) => x.id === id);
      if (!p) return;
      if (!confirm(`Удалить профиль «${p.name}» вместе с файлами (моды, настройки, сохранения профиля)?`)) return;
      S = await api.removeProfile(id);
      renderPlay();
      renderSidebar();
      refreshInstalled();
      updateModsContext();
      toast('Профиль удалён');
    }
  });

  // versions
  $('#vTypeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-item');
    if (!b || b.dataset.vtype === versions.type) return;
    versions.type = b.dataset.vtype;
    $$('#vTypeSeg .seg-item').forEach((x) => x.classList.toggle('active', x === b));
    loadVersions();
  });
  let searchTimer = null;
  $('#vSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      versions.query = $('#vSearch').value.trim();
      loadVersions();
    }, 280);
  });
  $('#vList').addEventListener('click', (e) => {
    const row = e.target.closest('.v-row');
    if (!row) return;
    versions.selected = row.dataset.vid;
    onVersionSelected();
  });
  $('#vList').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('.v-row');
    if (!row) return;
    e.preventDefault();
    versions.selected = row.dataset.vid;
    onVersionSelected();
  });
  $('#loaderGrid').addEventListener('click', async (e) => {
    const b = e.target.closest('.loader-item');
    if (!b || b.dataset.loader === versions.loader) return;
    versions.loader = b.dataset.loader;
    versions.loaders = [];
    versions.loaderVersion = '';
    renderVersionSide();
    if (versions.loader !== 'vanilla' && versions.loader !== 'optifine') await fetchLoaderVersions();
  });
  $('#loaderVerSelect').addEventListener('change', (e) => {
    versions.loaderVersion = e.target.value;
    renderVersionSide();
  });
  $('#optifinePick').addEventListener('click', async () => {
    const file = await api.pickFile({ filters: [{ name: 'OptiFine installer', extensions: ['jar'] }] });
    if (file) {
      versions.optifinePath = file;
      renderVersionSide();
    }
  });
  $('#installBtn').addEventListener('click', doInstall);

  // mods
  $('#modsSourceSeg').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-item');
    if (!b || b.dataset.source === modsState.source) return;
    modsState.source = b.dataset.source;
    $$('#modsSourceSeg .seg-item').forEach((x) => x.classList.toggle('active', x === b));
    if (modsState.results.length || modsState.query) runModsSearch();
    updateModsContext();
  });
  $('#modsTypeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-item');
    if (!b || b.dataset.mtype === modsState.type) return;
    modsState.type = b.dataset.mtype;
    $$('#modsTypeSeg .seg-item').forEach((x) => x.classList.toggle('active', x === b));
    updateModsContext();
    if (modsState.results.length || modsState.query) runModsSearch();
  });
  $('#modsSearchBtn').addEventListener('click', runModsSearch);
  $('#modsQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') runModsSearch(); });
  $('#modsInstallFile').addEventListener('click', installModpackFromFile);
  $('#modsGrid').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-install]');
    if (!b) return;
    installModById(b.dataset.install, b.dataset.itype);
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

  // accounts
  const addOffline = async () => {
    const nick = $('#offlineNick').value.trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) { toast('Никнейм: 3–16 символов, только латинские буквы, цифры и _', 'err'); return; }
    const res = await api.addOfflineAccount(nick);
    if (res.ok) {
      S = res.state;
      $('#offlineNick').value = '';
      renderAccounts();
      renderSidebar();
      renderPlay();
      toast('Профиль добавлен: ' + res.data.name, 'ok');
    } else toast(res.error || 'Ошибка', 'err');
  };
  $('#offlineAdd').addEventListener('click', addOffline);
  $('#offlineNick').addEventListener('keydown', (e) => { if (e.key === 'Enter') addOffline(); });
  const lmuLogin = async () => {
    const email = $('#lmuEmail').value.trim();
    const password = $('#lmuPassword').value;
    if (!email || !password) { toast('Введите email и пароль LymuCloud', 'err'); return; }
    const btn = $('#lmuLogin');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Вход…';
    let res;
    try {
      res = await api.loginLymu(email, password);
    } catch (e) {
      res = { ok: false, error: String(e && e.message || e) };
    }
    btn.disabled = false;
    btn.textContent = 'Войти';
    if (res.ok) {
      S = res.state;
      $('#lmuPassword').value = '';
      renderAccounts();
      renderSidebar();
      renderPlay();
      toast('Вход выполнен: ' + res.data.name, 'ok');
    } else {
      toast('Не удалось войти: ' + res.error, 'err', 5500);
    }
  };
  $('#lmuLogin').addEventListener('click', lmuLogin);
  $('#lmuPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') lmuLogin(); });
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
    const res = await api.startMicrosoft(clientId);
    if (res.ok) {
      msAuth.active = true;
      msAuth.code = res.data.user_code;
      msAuth.uri = res.data.verification_uri || 'https://microsoft.com/link';
      msAuth.status = 'Ожидаем подтверждение в браузере…';
      msAuth.statusKind = '';
      renderMsBox();
      try { await api.openExternal(msAuth.uri); } catch (_) {}
    } else {
      toast(res.error || 'Ошибка входа Microsoft', 'err', 6000);
    }
  });
  $('#msOpenLink').addEventListener('click', () => api.openExternal(msAuth.uri || 'https://microsoft.com/link'));
  $('#accList').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-aact]');
    if (!b) return;
    const id = b.dataset.aid;
    if (b.dataset.aact === 'select') {
      S = await api.selectAccount(id);
      renderAccounts();
      renderSidebar();
      renderPlay();
      toast('Аккаунт: ' + (activeAccount() ? activeAccount().name : ''));
    } else if (b.dataset.aact === 'remove') {
      S = await api.removeAccount(id);
      renderAccounts();
      renderSidebar();
      renderPlay();
      toast('Аккаунт удалён');
    }
  });

  // settings
  const bindRange = (numId, rangeId) => {
    const num = $('#' + numId);
    const range = $('#' + rangeId);
    range.addEventListener('input', () => { num.value = range.value; });
    num.addEventListener('input', () => {
      const v = Number(num.value);
      if (!Number.isNaN(v)) range.value = Math.min(Number(range.max), Math.max(Number(range.min), v));
    });
  };
  bindRange('setMinRam', 'setMinRamRange');
  bindRange('setMaxRam', 'setMaxRamRange');
  $('#setJavaPick').addEventListener('click', async () => {
    const file = await api.pickFile({ filters: [{ name: 'Java', extensions: ['exe', ''] }, { name: 'Все файлы', extensions: ['*'] }] });
    if (file) $('#setJavaPath').value = file;
  });
  $('#setJavaClear').addEventListener('click', () => { $('#setJavaPath').value = ''; });
  $('#setGameDirPick').addEventListener('click', async () => {
    const dir = await api.pickDir();
    if (dir) $('#setGameDir').value = dir;
  });
  $('#setGameDirClear').addEventListener('click', () => { $('#setGameDir').value = ''; });
  $('#saveSettings').addEventListener('click', saveSettingsFromForm);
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
  api.onGameLog((ev) => {
    if (!ev || ev.text == null) return;
    const text = String(ev.text).replace(/\r/g, '');
    const parts = text.split('\n').filter((l) => l.length);
    for (const l of parts) game.log.push(l);
    if (game.log.length > 800) game.log = game.log.slice(-800);
    if (page === 'play') {
      const logEl = $('#gameLog');
      if (logEl) {
        logEl.textContent = game.log.join('\n');
        logEl.scrollTop = logEl.scrollHeight;
      }
    }
  });
  api.onGameState((st) => {
    if (!st) return;
    game.status = st.status;
    game.message = st.message || '';
    if (st.pid) game.pid = st.pid;
    if (st.status === 'exited') toast(st.message || 'Игра закрыта');
    if (st.status === 'error') toast(st.message || 'Ошибка запуска', 'err', 5500);
    renderPlay();
  });
  api.onModsLog((ev) => {
    if (!ev || ev.text == null) return;
    modsState.log.push(String(ev.text));
    if (modsState.log.length > 300) modsState.log = modsState.log.slice(-300);
    if (page === 'mods') renderModsLog();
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
      renderAccounts();
      renderSidebar();
      renderPlay();
      toast('Вход выполнен: ' + (ev.account ? ev.account.name : 'Microsoft'), 'ok');
    } else if (ev.stage === 'error') {
      msAuth.active = false;
      msAuth.status = ev.error || 'Ошибка входа';
      msAuth.statusKind = 'err';
      renderMsBox();
      toast('Microsoft: ' + (ev.error || 'Ошибка входа'), 'err', 6500);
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
  renderSidebar();
  renderPlay();
  renderAccounts();
  renderSettings();
  updateModsContext();
  refreshInstalled();
  // Preload version manifest in background
  loadVersions().catch(() => {});
}

init().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;left:12px;bottom:12px;color:#f87171;font:12px monospace;z-index:9999">Ошибка запуска интерфейса: ${String(e && e.message || e)}</div>`);
});
