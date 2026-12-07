const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('budgetApp', {
  ping: () => ipcRenderer.invoke('app:ping'),
  platform: process.platform,
  saveData: (data) => ipcRenderer.invoke('app:save-data', data),
  loadData: () => ipcRenderer.invoke('app:load-data'),
  getDataFileInfo: () => ipcRenderer.invoke('app:get-data-file-info'),
  selectDataFile: () => ipcRenderer.invoke('app:select-data-file'),
  chooseSaveDataLocation: (currentData, startInICloud) =>
    ipcRenderer.invoke('app:choose-save-data-location', currentData, startInICloud),
  useICloudDataLocation: (currentData) =>
    ipcRenderer.invoke('app:use-icloud-data-location', currentData),
  openDataFolder: () => ipcRenderer.invoke('app:open-data-folder'),
  listBackups: () => ipcRenderer.invoke('app:list-backups'),
  readBackup: (name) => ipcRenderer.invoke('app:read-backup', name),
  createBackup: (data, reason) => ipcRenderer.invoke('app:create-backup', data, reason),
  openBackupFolder: () => ipcRenderer.invoke('app:open-backup-folder'),
  getTickerPrice: (ticker) => ipcRenderer.invoke('app:get-ticker-price', ticker),
  checkForUpdates: (repo) => ipcRenderer.invoke('app:check-for-updates', repo),
  downloadAndInstallUpdate: (options) => ipcRenderer.invoke('app:download-and-install-update', options),
  sendNotification: (payload) => ipcRenderer.invoke('app:send-notification', payload),
  getNotificationCapability: () => ipcRenderer.invoke('app:notification-capability'),
  getLaunchAtLogin: () => ipcRenderer.invoke('app:get-launch-at-login'),
  setLaunchAtLogin: (enabled) => ipcRenderer.invoke('app:set-launch-at-login', Boolean(enabled)),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  scanReceipt: () => ipcRenderer.invoke('app:scan-receipt'),
  linkPrimaryFile: () => ipcRenderer.invoke('app:link-primary-file'),
  getBiometricStatus: () => ipcRenderer.invoke('app:biometric-status'),
  enableBiometricUnlock: (password) => ipcRenderer.invoke('app:biometric-enable', password),
  unlockWithBiometrics: () => ipcRenderer.invoke('app:biometric-unlock'),
  disableBiometricUnlock: () => ipcRenderer.invoke('app:biometric-disable'),
  onUpdateProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('app:update-progress', listener);
    return () => {
      ipcRenderer.removeListener('app:update-progress', listener);
    };
  },
  onDataUpdatedOnDisk: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('app:data-updated-on-disk', listener);
    return () => {
      ipcRenderer.removeListener('app:data-updated-on-disk', listener);
    };
  },
});
