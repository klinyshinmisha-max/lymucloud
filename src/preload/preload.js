'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel, cb) => {
  const handler = (_event, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('launcher', {
  state: () => invoke('app:state'),
  minimize: () => invoke('window:minimize'),
  maximize: () => invoke('window:maximize'),
  close: () => invoke('window:close'),
  openExternal: (url) => invoke('shell:open', url),

  saveSettings: (patch) => invoke('settings:save', patch),
  pickDir: () => invoke('dialog:pickDir'),
  pickFile: (opts) => invoke('dialog:pickFile', opts),

  listVersions: (opts) => invoke('versions:list', opts),
  loaderVersions: (mcVersion, loader) => invoke('versions:loaders', { mcVersion, loader }),
  installVersion: (params) => invoke('versions:install', params),
  selectProfile: (id) => invoke('profiles:select', id),
  removeProfile: (id) => invoke('profiles:remove', id),

  play: (opts) => invoke('game:play', opts),
  stopGame: () => invoke('game:stop'),
  openGameDir: () => invoke('game:openDir'),

  searchMods: (params) => invoke('mods:search', params),
  installMod: (params) => invoke('mods:install', params),
  installModpackFile: () => invoke('modpack:installFile'),
  listMods: () => invoke('mods:list'),
  removeMod: (fileName) => invoke('mods:remove', fileName),

  addOfflineAccount: (nickname) => invoke('accounts:addOffline', nickname),
  loginLymu: (email, password) => invoke('accounts:loginLymu', { email, password }),
  selectAccount: (id) => invoke('accounts:select', id),
  removeAccount: (id) => invoke('accounts:remove', id),
  startMicrosoft: (clientId) => invoke('accounts:microsoftStart', clientId),
  cancelMicrosoft: () => invoke('accounts:microsoftCancel'),

  onInstallProgress: (cb) => on('install:progress', cb),
  onInstallLog: (cb) => on('install:log', cb),
  onGameLog: (cb) => on('game:log', cb),
  onGameState: (cb) => on('game:state', cb),
  onModsLog: (cb) => on('mods:log', cb),
  onAuthMs: (cb) => on('auth:ms', cb)
});
