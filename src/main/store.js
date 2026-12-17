'use strict';
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  accounts: [],
  activeAccountId: null,
  profiles: [],
  activeProfileId: null,
  settings: {
    gameDir: '',
    javaPath: '',
    minRamMb: 512,
    maxRamMb: 4096,
    width: 854,
    height: 480,
    fullscreen: false,
    jvmArgs: '-XX:+UseG1GC -XX:+UnlockExperimentalVMOptions -XX:G1NewSizePercent=20 -XX:G1ReservePercent=20 -XX:MaxGCPauseMillis=50 -XX:G1HeapRegionSize=32M',
    closeOnLaunch: false,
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
  cached = {
    accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
    activeAccountId: raw.activeAccountId || null,
    profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
    activeProfileId: raw.activeProfileId || null,
    settings: { ...DEFAULTS.settings, ...(raw.settings || {}) }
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

module.exports = { load, save, baseDir, dataDir, profileDir, DEFAULTS };
