'use strict';
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const AIKAR_FLAGS = '-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4 -XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 -XX:G1RSetUpdatingPauseTimePercent=5 -XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem -XX:MaxTenuringThreshold=1';

const DEFAULTS = {
  accounts: [],
  activeAccountId: null,
  profiles: [],
  activeProfileId: null,
  stats: {
    totalPlayMs: 0,
    lastLaunchMs: 0
  },
  settings: {
    gameDir: '',
    javaPath: '',
    minRamMb: 512,
    maxRamMb: 4096,
    autoMemory: true,
    width: 854,
    height: 480,
    fullscreen: false,
    jvmArgs: AIKAR_FLAGS,
    afterLaunch: 'keep',
    closeOnLaunch: false,
    speedLimitKb: 0,
    microsoftClientId: ''
  }
};

let configPath = null;
let cached = null;

function dataDir() {
  if (!configPath) {
    configPath = path.join(app.getPath('userData'), 'launcher-data');
    fs.mkdirSync(configPath, { recursive: true });
  }
  return configPath;
}

function configFile() {
  dataDir();
  return path.join(configPath, 'config.json');
}

function load() {
  if (cached) return cached;
  const file = configFile();
  let raw = {};
  try {
    if (fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    raw = {};
  }
  const settings = { ...DEFAULTS.settings, ...(raw.settings || {}) };
  // Совместимость со старым полем closeOnLaunch
  if (!raw.settings || raw.settings.afterLaunch == null) {
    settings.afterLaunch = settings.closeOnLaunch ? 'minimize' : 'keep';
  }
  const statsRaw = raw.stats || {};
  const accounts = (Array.isArray(raw.accounts) ? raw.accounts : [])
    .filter((a) => a && (a.type === 'offline' || a.type === 'microsoft' || a.type === 'elyby'));
  cached = {
    accounts,
    activeAccountId: accounts.some((a) => a.id === raw.activeAccountId) ? raw.activeAccountId : (accounts[0] ? accounts[0].id : null),
    profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
    activeProfileId: raw.activeProfileId || null,
    stats: {
      totalPlayMs: Math.max(0, Number(statsRaw.totalPlayMs) || 0),
      lastLaunchMs: Math.max(0, Number(statsRaw.lastLaunchMs) || 0)
    },
    settings
  };
  return cached;
}

function save() {
  const cfg = load();
  const file = configFile();
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    try { fs.chmodSync(file, 0o600); } catch (_) {}
  } catch (e) {
    try { fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 }); } catch (_) {}
  }
  return cfg;
}

function baseDir() {
  const cfg = load();
  const dir = cfg.settings.gameDir && cfg.settings.gameDir.trim()
    ? cfg.settings.gameDir.trim()
    : path.join(dataDir(), 'minecraft');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function profileDir(profile) {
  return path.join(baseDir(), 'profiles', profile.id);
}

module.exports = { load, save, baseDir, dataDir, profileDir, DEFAULTS, AIKAR_FLAGS };
