const { contextBridge, ipcRenderer } = require('electron');

function onEvent(channel, cb) {
  const listener = (_event, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('ottPlay', {
  // App lifecycle
  notifyRendererReady: () => ipcRenderer.send('app:renderer-ready'),
  openProfile: () => ipcRenderer.invoke('app:open-profile'),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  getLogStatus: () => ipcRenderer.invoke('app:get-log-status'),
  forceQuit: () => ipcRenderer.invoke('window:force-quit'),

  // Updates (GitHub Releases — main process owns URL, checksum & downloaded path!)
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  cancelUpdateDownload: () => ipcRenderer.invoke('updater:cancel-download'),
  runInstaller: () => ipcRenderer.invoke('updater:run-installer'),
  openReleaseUrl: () => ipcRenderer.invoke('updater:open-release'),
  openAllReleases: () => ipcRenderer.invoke('updater:open-all-releases'),
  onUpdateProgress: (cb) => onEvent('updater:progress', cb),

  // Library
  getLibrary: () => ipcRenderer.invoke('library:get-all'),
  addFolder: () => ipcRenderer.invoke('library:add-folder'),
  removeFolder: (folderId) => ipcRenderer.invoke('library:remove-folder', folderId),
  refreshLibrary: () => ipcRenderer.invoke('library:refresh'),
  removeContinueWatching: (videoPath) => ipcRenderer.invoke('library:remove-continue-watching', videoPath),
  showInFolder: (filePath) => ipcRenderer.invoke('library:show-in-folder', filePath),
  openVideoWithFolder: (filePath) => ipcRenderer.invoke('library:open-file-playlist', filePath),
  requestThumb: (video) => ipcRenderer.invoke('library:request-thumb', video),
  setWatched: (videoPath, watched) => ipcRenderer.invoke('library:set-watched', { videoPath, watched }),
  hideFolder: (folderPath) => ipcRenderer.invoke('library:hide-folder', folderPath),
  unhideFolder: (folderPath) => ipcRenderer.invoke('library:unhide-folder', folderPath),
  getHiddenFolders: () => ipcRenderer.invoke('library:get-hidden-folders'),
  resetSavedTracks: () => ipcRenderer.invoke('library:reset-saved-tracks'),
  checkSiblingSub: (videoPath) => ipcRenderer.invoke('library:check-sibling-sub', videoPath),
  renameVideo: (payload) => ipcRenderer.invoke('library:rename-video', payload),
  trashVideos: (filePaths) => ipcRenderer.invoke('library:trash-videos', filePaths),
  hashDuplicateCandidates: (filePaths) => ipcRenderer.invoke('library:hash-candidates', filePaths),

  // PC Video Scanner
  getPcScanRoots: (includeAppData) => ipcRenderer.invoke('pcscan:get-roots', Boolean(includeAppData)),
  getPcScanCache: () => ipcRenderer.invoke('pcscan:get-cache'),
  startPcScan: (opts) => ipcRenderer.invoke('pcscan:start', opts),
  startAutoPcScan: () => ipcRenderer.invoke('pcscan:start-auto'),
  cancelPcScan: () => ipcRenderer.invoke('pcscan:cancel'),

  // Playback
  playVideo: (payload) => ipcRenderer.invoke('player:play', payload),
  stopPlayback: () => ipcRenderer.invoke('player:stop'),
  setDrawerWidth: (widthDip) => ipcRenderer.invoke('player:set-drawer-width', widthDip),
  togglePause: () => ipcRenderer.invoke('player:toggle-pause'),
  setPaused: (paused) => ipcRenderer.invoke('player:set-paused', paused),
  seekAbsolute: (sec) => ipcRenderer.invoke('player:seek-abs', sec),
  seekRelative: (delta) => ipcRenderer.invoke('player:seek-rel', delta),
  setVolume: (vol) => ipcRenderer.invoke('player:set-volume', vol),
  setVolumeTransient: (volume, suppressPersist) => ipcRenderer.invoke('player:set-volume-transient', { volume, suppressPersist }),
  toggleMute: () => ipcRenderer.invoke('player:toggle-mute'),
  setSpeed: (speed) => ipcRenderer.invoke('player:set-speed', speed),
  setAudioTrack: (aid) => ipcRenderer.invoke('player:set-audio', aid),
  setSubtitleTrack: (sid) => ipcRenderer.invoke('player:set-subtitle', sid),
  loadExternalSubtitle: () => ipcRenderer.invoke('player:load-subtitle-file'),
  setSubtitleScale: (scale) => ipcRenderer.invoke('player:set-sub-scale', scale),
  setGamma: (val) => ipcRenderer.invoke('player:set-gamma', val),
  setRotate: (deg) => ipcRenderer.invoke('player:set-rotate', deg),
  setDialogueNormalizer: (enabled) => ipcRenderer.invoke('player:set-dialogue-normalizer', enabled),
  setAbLoop: (a, b) => ipcRenderer.invoke('player:set-ab-loop', { a, b }),
  setLoopFile: (enabled) => ipcRenderer.invoke('player:set-loop-file', Boolean(enabled)),
  frameStep: () => ipcRenderer.invoke('player:frame-step'),
  requestPreview: (videoPath, seconds, duration) => ipcRenderer.invoke('player:request-preview', { videoPath, seconds, duration }),
  prewarmPreviews: (videoPath, duration) => ipcRenderer.invoke('player:prewarm-previews', { videoPath, duration }),
  cancelPreviews: () => ipcRenderer.invoke('player:cancel-previews'),
  takeScreenshot: () => ipcRenderer.invoke('player:screenshot'),
  setScreenMode: (mode) => ipcRenderer.invoke('player:set-screen-mode', mode),
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),

  // Window & Modes
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggle-fullscreen'),
  setFullscreen: (flag) => ipcRenderer.invoke('window:set-fullscreen', flag),
  togglePip: () => ipcRenderer.invoke('window:toggle-pip'),
  getWindowState: () => ipcRenderer.invoke('window:get-state'),
  startDrag: () => ipcRenderer.send('window:drag-start'),
  stepDrag: () => ipcRenderer.send('window:drag-step'),
  endDrag: () => ipcRenderer.send('window:drag-end'),
  startPipResize: (edge) => ipcRenderer.send('window:pip-resize-start', edge),
  stepPipResize: () => ipcRenderer.send('window:pip-resize-step'),
  endPipResize: () => ipcRenderer.send('window:pip-resize-end'),

  // Events from Main
  onPlayerTime: (cb) => onEvent('mpv:time', cb),
  onPlayerDuration: (cb) => onEvent('mpv:duration', cb),
  onPlayerPause: (cb) => onEvent('mpv:pause', cb),
  onPlayerVolume: (cb) => onEvent('mpv:volume', cb),
  onPlayerMute: (cb) => onEvent('mpv:mute', cb),
  onPlayerSpeed: (cb) => onEvent('mpv:speed', cb),
  onPlayerTracks: (cb) => onEvent('mpv:tracks', cb),
  onPlayerAid: (cb) => onEvent('mpv:aid', cb),
  onPlayerSid: (cb) => onEvent('mpv:sid', cb),
  onPlayerVideoParams: (cb) => onEvent('mpv:video-params', cb),
  onPlayerFileLoaded: (cb) => onEvent('mpv:file-loaded', cb),
  onPlayerEof: (cb) => onEvent('mpv:eof', cb),
  onPlayerEofState: (cb) => onEvent('mpv:eof-state', cb),
  onMpvRecovered: (cb) => onEvent('mpv:recovered', cb),
  onMpvCrashed: (cb) => onEvent('mpv:crashed', cb),
  onThumbReady: (cb) => onEvent('library:thumb-ready', cb),
  onPcScanProgress: (cb) => onEvent('pcscan:progress', cb),
  onPcScanBatch: (cb) => onEvent('pcscan:batch', cb),
  onWindowState: (cb) => onEvent('window:state', cb),
  onOpenExternalFile: (cb) => onEvent('app:open-external-file', cb)
});
