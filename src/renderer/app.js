(() => {
  const SPEED_OPTIONS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3];
  const ASPECT_OPTIONS = ['default', '16:9', '4:3', '21:9', '16:10', '5:4'];
  const DISPLAY_OPTIONS = ['fit', 'crop', 'stretch'];
  const DRAWER_WIDTH_DIP = 310;

  const LANG_MAP = {
    en: 'English', eng: 'English',
    hi: 'Hindi', hin: 'Hindi',
    de: 'German', deu: 'German', ger: 'German',
    ja: 'Japanese', jpn: 'Japanese',
    ko: 'Korean', kor: 'Korean',
    es: 'Spanish', spa: 'Spanish',
    fr: 'French', fre: 'French', fra: 'French',
    ta: 'Tamil', tam: 'Tamil',
    te: 'Telugu', tel: 'Telugu',
    ml: 'Malayalam', mal: 'Malayalam',
    kn: 'Kannada', kan: 'Kannada',
    bn: 'Bengali', ben: 'Bengali',
    mr: 'Marathi', mar: 'Marathi',
    pa: 'Punjabi', pan: 'Punjabi',
    zh: 'Chinese', chi: 'Chinese', zho: 'Chinese',
    ar: 'Arabic', ara: 'Arabic',
    ru: 'Russian', rus: 'Russian',
    it: 'Italian', ita: 'Italian',
    pt: 'Portuguese', por: 'Portuguese',
    und: 'Unknown'
  };

  const state = {
    mode: 'home', // 'home' | 'player'
    homeTab: 'library', // 'library' | 'all-videos'
    returnHomeTab: 'library', // remembers which tab opened the player
    library: { folders: [], continueWatching: [], progressMap: {}, watchedMap: {}, hiddenFolders: [], settings: { autoNext: true, autoNextDelay: 8, skipIntroSeconds: 85, defaultAudioLang: 'file', defaultSubLang: 'file', dialogueNormalizer: false, avViewMode: 'flat', volume: 100, mute: false, subScale: 1.0, showRemainingTime: false, loopMode: 'off' } },
    searchQuery: '',
    searchQueryLibrary: '',
    searchQueryAllVideos: '',
    // All Videos & PC Scan state
    avSourceFilter: 'all', // 'all' | 'library' | 'scan' | 'appdata'
    avAppDataZone: 'all', // 'all' | 'local' | 'roaming'
    avCategory: 'all', // 'all' | 'movies' | 'episodes' | 'clips' | 'duplicates'
    avGroupByFolder: false,
    avMinSize10MB: true,
    avSort: 'newest', // 'newest' | 'name' | 'size' | 'duration'
    selectMode: false,
    selectedPaths: new Set(),
    lastSelectedPath: null,
    visibleCardOrder: [],
    collapsedFolders: new Set(),
    pcScanCache: { videos: [], lastScannedAt: null, minSizeMB: 1, selectedRoots: [], isFullScan: false },
    pcScanRunning: false,
    pcScanRoots: [],
    isRefreshing: false,
    homeToastTimer: null,
    // Active playback playlist & state
    activeFolder: null,
    playlist: [],
    currentIndex: -1,
    currentVideo: null,
    timePos: 0,
    duration: 0,
    paused: false,
    eofReached: false,
    volume: 100,
    mute: false,
    brightnessPct: 100, // 10%..100% black dim overlay + 100%..150% gentle MPV gamma boost (video-only)
    subScale: 1.0, // 0.5..2.0
    showRemainingTime: false,
    loopMode: 'off', // 'off' | 'one' | 'all'
    isTransitioning: false,
    sleep: {
      mode: 'off', // 'off' | 'eof' | 'timer'
      activePreset: 'off',
      endAt: 0,
      action: 'pause', // 'pause' | 'home' | 'quit'
      fadeOut: true,
      timerId: null,
      warned30s: false,
      savedVolBeforeFade: null,
      isFading: false
    },
    speed: 1,
    rotate: 0,
    dialogueNormalizer: false,
    abLoopA: null,
    abLoopB: null,
    upNextTimer: null,
    upNextRemaining: 0,
    previewDebounce: null,
    tracks: [],
    aid: null,
    sid: null,
    videoParams: null,
    screenDisplay: 'fit',
    screenAspect: 'default',
    drawerOpen: false,
    selectedSeason: 'all',
    activePopup: null,
    isMaximized: false,
    isFullScreen: false,
    isPip: false,
    isSeeking: false,
    hudTimer: null,
    volHudTimer: null,
    brightHudTimer: null,
    volTooltipTimer: null,
    actionHudTimer: null,
    pointerOverControls: false
  };

  const $ = (id) => document.getElementById(id);

  // Convert local cache thumbnail/preview paths to safe ott-media:// protocol URLs (C1)
  function toFileUrl(filePath) {
    if (!filePath || typeof filePath !== 'string') return '';
    return `ott-media://local?p=${encodeURIComponent(filePath)}`;
  }

  function formatTime(sec) {
    if (sec === null || sec === undefined || !Number.isFinite(Number(sec)) || Number(sec) < 0) return '0:00';
    const total = Math.floor(Number(sec));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function langName(code) {
    if (!code) return '';
    const key = String(code).toLowerCase().trim();
    return LANG_MAP[key] || code.toUpperCase();
  }

  function shortLang(code) {
    if (!code) return 'AUD';
    return String(code).slice(0, 3).toUpperCase();
  }

  function channelBadge(track) {
    const ch = track['demux-channel-count'] || (track['audio-channels'] && typeof track['audio-channels'] === 'number' ? track['audio-channels'] : 0);
    if (ch >= 8) return '7.1';
    if (ch >= 6) return '5.1';
    if (ch === 2) return 'Stereo';
    if (ch === 1) return 'Mono';
    return '';
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/`/g, '&#96;');
  }

  function formatFileSize(bytes) {
    const b = Number(bytes);
    if (!Number.isFinite(b) || b <= 0) return '—';
    if (b < 1024) return `${Math.round(b)} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    const mb = b / (1024 * 1024);
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    if (mb >= 10) return `${Math.round(mb)} MB`;
    return `${mb.toFixed(1)} MB`;
  }

  function shortDirPath(filePath) {
    if (!filePath) return '';
    const lastSep = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
    if (lastSep <= 0) return filePath;
    const dir = filePath.slice(0, lastSep);
    if (dir.length <= 36) return dir;
    const parts = dir.split(/[\\/]+/).filter(Boolean);
    if (parts.length <= 2) return dir;
    return `${parts[0]}\\...\\${parts.slice(-2).join('\\')}`;
  }

  function updateSliderFill(el, value, min, max) {
    if (!el) return;
    const lo = Number(min);
    const hi = Number(max);
    const val = Math.max(lo, Math.min(hi, Number(value)));
    const pct = hi > lo ? ((val - lo) / (hi - lo)) * 100 : 0;
    el.style.background = `linear-gradient(to right, #ff8c00 0%, #ff8c00 ${pct.toFixed(1)}%, rgba(255, 255, 255, 0.2) ${pct.toFixed(1)}%, rgba(255, 255, 255, 0.2) 100%)`;
  }

  function updateSpeedButtonUI() {
    const btn = $('btn-speed');
    if (!btn) return;
    const formatted = Number(state.speed.toFixed(2));
    btn.textContent = `${formatted}x`;
    btn.classList.toggle('speed-active', Math.abs(state.speed - 1) > 0.01);
  }

  function updateSubScaleUI() {
    const slider = $('sub-size-slider');
    const valEl = $('sub-size-val');
    const scale = Math.max(0.5, Math.min(2.0, Number(state.subScale) || 1.0));
    if (slider) {
      slider.value = String(scale);
      updateSliderFill(slider, scale, 0.5, 2.0);
    }
    if (valEl) {
      valEl.textContent = `${Math.round(scale * 100)}%`;
    }
  }

  function updateBrightnessUI() {
    const pct = Math.max(10, Math.min(150, Math.round(state.brightnessPct)));
    const fillPct = ((pct - 10) / 140) * 100;
    const pctEl = $('brightness-hud-pct');
    const fillEl = $('brightness-hud-fill');
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (fillEl) fillEl.style.height = `${Math.max(0, Math.min(100, fillPct))}%`;
  }

  function showBrightnessHud() {
    updateBrightnessUI();
    const hud = $('brightness-hud');
    if (!hud) return;
    hud.classList.remove('hidden');
    clearTimeout(state.brightHudTimer);
    state.brightHudTimer = setTimeout(() => {
      hud.classList.add('hidden');
    }, 1350);
  }

  function applyVideoBrightness(level, showOsd = false) {
    const clamped = Math.max(10, Math.min(150, Math.round(level)));
    state.brightnessPct = clamped;
    const dimEl = $('video-dim-layer');

    if (clamped <= 100) {
      // Smooth black dim overlay (100% -> 0.0, 50% -> 0.50, 10% -> capped 0.88 so video never looks broken)
      const opacity = Math.min(0.88, Math.max(0, (100 - clamped) / 100));
      if (dimEl) dimEl.style.opacity = opacity.toFixed(3);
      window.ottPlay.setGamma(0);
    } else {
      // Gentle dark-scene gamma boost (100%..150% -> MPV gamma 0..+25; MPV brightness stays 0!)
      if (dimEl) dimEl.style.opacity = '0';
      const gamma = Math.round(((clamped - 100) / 50) * 25);
      window.ottPlay.setGamma(gamma);
    }

    if (showOsd) showBrightnessHud();
    else updateBrightnessUI();
  }

  // ================= WINDOW DRAG & CONTROLS =================
  let lastDragEndedAt = 0;
  function isInEdgeResizeZone(clientX, clientY) {
    const edge = 8;
    return (
      clientX <= edge ||
      clientY <= edge ||
      clientX >= window.innerWidth - edge ||
      clientY >= window.innerHeight - edge
    );
  }

  function bindDragBar(el, opts = {}) {
    if (!el) return;
    const threshold = typeof opts.threshold === 'number' ? opts.threshold : 0;
    const excludeSelector = opts.excludeSelector || '.no-drag, button, input, select, textarea, a';
    let tracking = false;
    let activeDrag = false;
    let startX = 0;
    let startY = 0;
    let rafId = null;

    const scheduleStep = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (activeDrag) window.ottPlay.stepDrag();
      });
    };

    const stopTracking = () => {
      if (!tracking && !activeDrag) return;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      tracking = false;
      if (activeDrag) {
        activeDrag = false;
        lastDragEndedAt = Date.now();
        window.ottPlay.endDrag();
      }
    };

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (state.isFullScreen) return;
      if (state.isMaximized && !state.isPip) return;
      if (opts.onlyWhenNotPip && state.isPip) return;
      if (opts.onlyInHome && state.mode !== 'home') return;
      if (opts.onlyInPlayer && state.mode !== 'player') return;
      if (!state.isPip && isInEdgeResizeZone(e.clientX, e.clientY)) return;
      if (e.target && e.target.closest(excludeSelector)) return;

      // Avoid hijacking clicks on vertical scrollbar gutter of scrollable containers
      if (opts.ignoreScrollbar && el.scrollHeight > el.clientHeight) {
        const rect = el.getBoundingClientRect();
        if (e.clientX >= rect.left + el.clientWidth - 2) return;
      }

      tracking = true;
      activeDrag = false;
      startX = e.screenX;
      startY = e.screenY;

      if (threshold <= 0) {
        activeDrag = true;
        window.ottPlay.startDrag();
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!tracking) return;
      if ((e.buttons & 1) === 0) {
        stopTracking();
        return;
      }
      if (!activeDrag) {
        const dist = Math.hypot(e.screenX - startX, e.screenY - startY);
        if (dist < threshold) return;
        activeDrag = true;
        window.ottPlay.startDrag();
      }
      scheduleStep();
    });

    window.addEventListener('pointerup', stopTracking);
    window.addEventListener('pointercancel', stopTracking);
    window.addEventListener('blur', stopTracking);
  }

  // Home header + empty Home background areas
  bindDragBar($('home-drag-bar'), {
    threshold: 4,
    onlyInHome: true,
    excludeSelector: '.no-drag, button, input, select, textarea, a'
  });
  bindDragBar(document.querySelector('.home-content'), {
    threshold: 6,
    onlyInHome: true,
    ignoreScrollbar: true,
    excludeSelector: 'button, input, select, textarea, a, .folder-card, .cw-card, .av-card, .av-folder-header, .all-videos-toolbar, .av-category-bar, .filter-pills, .cw-scroll-btn, .home-profile-fab, .bulk-action-bar, .context-menu, .modal-backdrop, .empty-state button, .scan-progress-banner'
  });
  // Player empty top bar + video canvas (pointer-based IPC — never -webkit-app-region: drag!)
  bindDragBar(document.querySelector('.player-top-bar'), {
    threshold: 6,
    onlyInPlayer: true,
    onlyWhenNotPip: true,
    excludeSelector: 'button, input, select, textarea, a, .circle-btn'
  });
  bindDragBar($('video-hit-area'), {
    threshold: 6,
    onlyInPlayer: true,
    onlyWhenNotPip: true,
    excludeSelector: 'button, input, select, textarea, a, .episodes-drawer, .ott-popup, .player-bottom-wrap, .player-top-bar, .up-next-card'
  });
  // PiP drag strip
  bindDragBar($('pip-drag-strip'), {
    threshold: 0,
    excludeSelector: '.no-drag, button, input'
  });

  // PiP 8-direction corner/edge resizing
  let pipResizing = false;
  document.querySelectorAll('[data-resize]').forEach((handle) => {
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !state.isPip) return;
      e.preventDefault();
      e.stopPropagation();
      pipResizing = true;
      window.ottPlay.startPipResize(handle.getAttribute('data-resize'));
    });
  });
  window.addEventListener('mousemove', () => {
    if (pipResizing) window.ottPlay.stepPipResize();
  });
  window.addEventListener('mouseup', () => {
    if (pipResizing) {
      pipResizing = false;
      window.ottPlay.endPipResize();
    }
  });
  window.addEventListener('blur', () => {
    if (pipResizing) {
      pipResizing = false;
      window.ottPlay.endPipResize();
    }
    if (state.isSeeking) {
      state.isSeeking = false;
      const sb = $('seek-bar');
      const sp = $('seek-preview');
      if (sb) sb.classList.remove('dragging');
      if (sp) sp.classList.add('hidden');
      scheduleHudHide();
    }
  });

  // PiP body click (pause/play), double-click (restore), wheel (volume)
  let pipClickTimer = null;
  $('pip-body-hit').addEventListener('click', () => {
    clearTimeout(pipClickTimer);
    pipClickTimer = setTimeout(() => {
      window.ottPlay.togglePause();
    }, 180);
  });
  $('pip-body-hit').addEventListener('dblclick', () => {
    clearTimeout(pipClickTimer);
    window.ottPlay.togglePip();
  });
  $('pip-body-hit').addEventListener('wheel', (e) => {
    if (!state.isPip) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 5 : -5;
    const nextVol = Math.max(0, Math.min(200, (state.mute ? 0 : state.volume) + delta));
    if (state.mute && delta > 0) { state.mute = false; window.ottPlay.toggleMute(); }
    state.volume = nextVol;
    window.ottPlay.setVolume(nextVol);
    updateVolumeUI();
  }, { passive: false });

  $('home-drag-bar').addEventListener('dblclick', (e) => {
    if (e.target.closest('.no-drag, button, input')) return;
    window.ottPlay.toggleMaximizeWindow();
  });

  $('home-win-min').addEventListener('click', () => window.ottPlay.minimizeWindow());
  $('home-win-max').addEventListener('click', () => window.ottPlay.toggleMaximizeWindow());
  $('home-win-close').addEventListener('click', () => window.ottPlay.closeWindow());
  $('btn-home-profile').addEventListener('click', () => window.ottPlay.openProfile());
  $('player-win-min').addEventListener('click', () => window.ottPlay.minimizeWindow());
  $('player-win-close').addEventListener('click', () => {
    if (state.mode === 'player') {
      exitPlayerMode();
    } else {
      window.ottPlay.closeWindow();
    }
  });

  // ================= HOME VIEW & ALL VIDEOS =================
  let thumbObserver = null;
  let batchRenderTimer = null;
  const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

  function showHomeToast(message, durationMs = 2600) {
    const el = $('home-toast');
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden');
    clearTimeout(state.homeToastTimer);
    state.homeToastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, durationMs);
  }

  function scheduleBatchRender() {
    if (batchRenderTimer || state.homeTab !== 'all-videos') return;
    batchRenderTimer = setTimeout(() => {
      batchRenderTimer = null;
      if (state.homeTab === 'all-videos') {
        renderAllVideos();
      }
    }, 320);
  }

  function isFullScanStale() {
    const c = state.pcScanCache;
    if (!c) return true;
    // Do not immediately overwrite a fresh manual targeted scan with an auto full scan
    if (c.manualScanAt && Date.now() - c.manualScanAt <= SIX_HOURS_MS) return false;
    if (!c.isFullScan || !c.lastScannedAt) return true;
    return Date.now() - c.lastScannedAt > SIX_HOURS_MS;
  }

  async function startAutoLaptopScan(force = false, showCompletionToast = false) {
    if (state.pcScanRunning) return null;
    if (!force && !isFullScanStale()) return null;

    state.pcScanRunning = true;
    $('pc-scan-progress').classList.remove('hidden');
    $('scan-status-text').textContent = 'Scanning laptop drives for videos...';
    $('scan-current-dir').textContent = '';

    // Clear stale list only when starting an explicit fresh full rescan? Keep existing cards visible
    // until fresh scan finishes so the grid never flashes empty!
    try {
      const res = await window.ottPlay.startAutoPcScan();
      if (res && Array.isArray(res.videos)) {
        state.pcScanCache = {
          videos: res.videos,
          lastScannedAt: res.lastScannedAt,
          minSizeMB: res.minSizeMB,
          selectedRoots: res.selectedRoots,
          isFullScan: Boolean(res.isFullScan)
        };
      }
      if (showCompletionToast) {
        if (res && res.canceled) {
          showHomeToast('Scan canceled');
        } else {
          const total = getMergedAllVideos().length;
          showHomeToast(`Found ${total} ${total === 1 ? 'video' : 'videos'} across your laptop`);
        }
      }
      return res;
    } catch {
      if (showCompletionToast) showHomeToast('Scan encountered an error');
      return null;
    } finally {
      state.pcScanRunning = false;
      $('pc-scan-progress').classList.add('hidden');
      if (state.homeTab === 'all-videos') {
        renderAllVideos();
      } else {
        updateScanStatusHeader();
      }
    }
  }

  function maybeAutoStartLaptopScan() {
    if (state.pcScanRunning) return;
    const settings = (state.library && state.library.settings) || {};
    // Require explicit user consent before scanning the whole PC (H6)
    if (!settings.scanConsentGiven) {
      if (!state.consentPromptShown) {
        state.consentPromptShown = true;
        const modal = $('scan-consent-modal');
        if (modal) modal.classList.remove('hidden');
      }
      return;
    }
    if (isFullScanStale()) {
      startAutoLaptopScan(false, false);
    }
  }

  async function loadLibrary() {
    if (!window.ottPlay) {
      const grid = $('library-grid');
      if (grid) {
        grid.innerHTML = `<div class="inline-error-banner"><strong>Failed to initialize native bridge.</strong><span>Please restart OTT Play.</span></div>`;
      }
      return;
    }
    try {
      state.library = await window.ottPlay.getLibrary();
    } catch (err) {
      const grid = $('library-grid');
      if (grid) {
        grid.innerHTML = `<div class="inline-error-banner"><strong>Could not load library.</strong><span>${escapeHtml((err && err.message) || 'Unknown error')}</span><button class="btn btn-primary btn-sm" id="btn-retry-load-lib" type="button">Retry</button></div>`;
        const retryBtn = $('btn-retry-load-lib');
        if (retryBtn) retryBtn.addEventListener('click', () => loadLibrary());
      }
      return;
    }
    if (state.library.pcScanCache) {
      state.pcScanCache = state.library.pcScanCache;
    }
    if (state.library.settings) {
      $('btn-auto-next').classList.toggle('active', Boolean(state.library.settings.autoNext));
      if (typeof state.library.settings.volume === 'number') {
        state.volume = state.library.settings.volume;
      }
      state.mute = Boolean(state.library.settings.mute);
      if (typeof state.library.settings.subScale === 'number') {
        state.subScale = state.library.settings.subScale;
      }
      state.dialogueNormalizer = Boolean(state.library.settings.dialogueNormalizer);
      state.showRemainingTime = Boolean(state.library.settings.showRemainingTime);
      if (['off', 'one', 'all'].includes(state.library.settings.loopMode)) {
        state.loopMode = state.library.settings.loopMode;
      }
      state.avGroupByFolder = state.library.settings.avViewMode === 'folder';
      if ($('btn-av-group-mode')) {
        $('btn-av-group-mode').classList.toggle('active', state.avGroupByFolder);
      }
    }
    updateDialogueBoostUI();
    updateHiddenFoldersBadge();
    updateVolumeUI();
    updateSubScaleUI();
    updateSpeedButtonUI();
    updateLoopUI();
    updateSleepUI();
    updateBrightnessUI();
    updateScanStatusHeader();
    renderHome();
  }

  function switchHomeTab(tab) {
    state.homeTab = tab;
    state.searchQuery = tab === 'all-videos' ? state.searchQueryAllVideos : state.searchQueryLibrary;
    $('nav-library').classList.toggle('active', tab === 'library');
    $('nav-all-videos').classList.toggle('active', tab === 'all-videos');
    $('library-view').classList.toggle('hidden', tab !== 'library');
    $('all-videos-view').classList.toggle('hidden', tab !== 'all-videos');
    const searchEl = $('library-search');
    searchEl.value = state.searchQuery;
    searchEl.placeholder = tab === 'all-videos'
      ? 'Search videos or paths...'
      : 'Search folders or shows...';
    if (tab === 'all-videos') {
      renderAllVideos();
      if (!state.pcScanRunning && isFullScanStale()) {
        startAutoLaptopScan(false, false);
      }
    } else {
      renderHome();
      setTimeout(updateContinueScrollArrows, 80);
    }
  }

  $('nav-library').addEventListener('click', () => switchHomeTab('library'));
  $('nav-all-videos').addEventListener('click', () => switchHomeTab('all-videos'));

  function getMergedAllVideos() {
    const map = new Map();
    // 1. All videos from Library folders (always immediate)
    (state.library.folders || []).forEach((folder) => {
      (folder.videos || []).forEach((v) => {
        const key = String(v.path || '').toLowerCase();
        if (!key) return;
        const lastSep = Math.max(v.path.lastIndexOf('\\'), v.path.lastIndexOf('/'));
        map.set(key, {
          ...v,
          dirPath: lastSep > 0 ? v.path.slice(0, lastSep) : '',
          folderName: folder.name || '',
          folderId: folder.id || '',
          source: 'library'
        });
      });
    });

    // 2. Discovered PC Scan videos (deduplicated)
    ((state.pcScanCache && state.pcScanCache.videos) || []).forEach((v) => {
      const key = String(v.path || '').toLowerCase();
      if (!key || map.has(key)) return;
      map.set(key, {
        ...v,
        source: 'scan'
      });
    });

    return Array.from(map.values());
  }

  function ensureThumbObserver() {
    if (thumbObserver) {
      thumbObserver.disconnect();
    }
    thumbObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        const key = el.getAttribute('data-thumb-key');
        const vPath = el.getAttribute('data-thumb-path');
        if (key && vPath) {
          window.ottPlay.requestThumb({ path: vPath, cacheKey: key });
          el.removeAttribute('data-thumb-key');
        }
        thumbObserver.unobserve(el);
      });
    }, { root: document.querySelector('.home-content'), rootMargin: '220px' });
  }

  function updateScanStatusHeader() {
    const last = state.pcScanCache && state.pcScanCache.lastScannedAt;
    const labelEl = $('pc-scan-last');
    const btnLabel = $('btn-scan-label');
    if (last) {
      const dt = new Date(last);
      labelEl.textContent = `Last scan: ${dt.toLocaleDateString()} ${dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    } else {
      labelEl.textContent = state.pcScanRunning ? 'Scanning...' : '';
    }
    if (btnLabel) btnLabel.textContent = 'Scan Settings';
  }

  function isEpisodeName(name) {
    return /\bS\d{1,2}[\s._-]*E\d{1,3}\b|\bEP?[\s._-]*\d{1,3}\b|\bEpisode[\s._-]*\d{1,3}\b/i.test(name || '');
  }

  function getHiddenFolderSet() {
    return new Set(((state.library && state.library.hiddenFolders) || []).map((p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase()));
  }

  function updateHiddenFoldersBadge() {
    const list = (state.library && state.library.hiddenFolders) || [];
    const btn = $('btn-hidden-folders');
    const count = $('hidden-folders-count');
    if (count) count.textContent = String(list.length);
    if (btn) btn.classList.toggle('hidden', list.length === 0);
  }

  const dupHashCache = new Map(); // cacheKey -> partialSha256 | null
  let dupVerifySeq = 0;

  function detectDuplicates(items) {
    // Group by exact byte size + duration rounded to 1.2s when duration > 0 (H17)
    const bySize = new Map();
    for (const v of items) {
      if (!v || !v.size) continue;
      if (!bySize.has(v.size)) bySize.set(v.size, []);
      bySize.get(v.size).push(v);
    }
    const dupGroups = [];
    const dupPaths = new Set();
    const possibleDupPaths = new Set();
    const needHash = [];
    for (const [, group] of bySize) {
      if (group.length < 2) continue;
      const visited = new Set();
      for (let i = 0; i < group.length; i++) {
        if (visited.has(i)) continue;
        const cluster = [group[i]];
        visited.add(i);
        let allDurKnown = (group[i].duration || 0) > 0;
        for (let j = i + 1; j < group.length; j++) {
          if (visited.has(j)) continue;
          const d1 = group[i].duration || 0;
          const d2 = group[j].duration || 0;
          if ((d1 > 0 && d2 > 0 && Math.abs(d1 - d2) <= 1.2) || d1 === 0 || d2 === 0) {
            cluster.push(group[j]);
            visited.add(j);
            if (d2 <= 0) allDurKnown = false;
          }
        }
        if (cluster.length >= 2) {
          // Prefer Library copy first so "Select Extra Copies" keeps the Library copy!
          cluster.sort((a, b) => (a.source === 'library' ? -1 : 1) - (b.source === 'library' ? -1 : 1));
          const hashes = cluster.map((x) => dupHashCache.get(`${x.path}|${x.size}|${Math.floor(x.mtimeMs || 0)}`));
          const allHashed = hashes.every((h) => typeof h === 'string' && h.length > 0);
          const anyMissingHash = hashes.some((h) => h === undefined);
          if (allDurKnown && anyMissingHash) {
            cluster.forEach((x) => {
              const hk = `${x.path}|${x.size}|${Math.floor(x.mtimeMs || 0)}`;
              if (!dupHashCache.has(hk)) needHash.push(x);
            });
          }
          if (allHashed) {
            // Split strictly by verified partial SHA-256 hash!
            const byHash = new Map();
            cluster.forEach((x, idx) => {
              const h = hashes[idx];
              if (!byHash.has(h)) byHash.set(h, []);
              byHash.get(h).push(x);
            });
            for (const sub of byHash.values()) {
              if (sub.length >= 2) {
                sub.verified = true;
                dupGroups.push(sub);
                sub.forEach((x) => dupPaths.add(x.path.toLowerCase()));
              }
            }
          } else {
            // Unverified size-only or unknown-duration match: NEVER auto-select!
            cluster.verified = false;
            dupGroups.push(cluster);
            cluster.forEach((x) => possibleDupPaths.add(x.path.toLowerCase()));
          }
        }
      }
    }
    return { dupGroups, dupPaths, possibleDupPaths, needHash };
  }

  async function verifyDuplicateHashes(candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return;
    if (!window.ottPlay || typeof window.ottPlay.hashDuplicateCandidates !== 'function') return;
    const seq = ++dupVerifySeq;
    const uniquePaths = [...new Set(candidates.map((v) => v.path).filter(Boolean))];
    if (uniquePaths.length === 0) return;
    try {
      const res = await window.ottPlay.hashDuplicateCandidates(uniquePaths);
      if (seq !== dupVerifySeq || !res || !res.ok || !res.hashes) return;
      let updated = false;
      for (const v of candidates) {
        const hk = `${v.path}|${v.size}|${Math.floor(v.mtimeMs || 0)}`;
        const h = res.hashes[v.path];
        if (typeof h === 'string' && h.length > 0) {
          dupHashCache.set(hk, h);
          updated = true;
        }
      }
      if (updated && state.mode === 'home' && state.homeTab === 'all-videos' && state.avCategory === 'duplicates') {
        renderAllVideos();
      }
    } catch {}
  }

  function updateBulkActionBar() {
    const bar = $('bulk-action-bar');
    const selectBtn = $('btn-select-mode');
    const avView = $('all-videos-view');
    if (selectBtn) selectBtn.classList.toggle('active', state.selectMode);
    if (avView) avView.classList.toggle('select-mode', state.selectMode);

    if (!bar) return;
    if (!state.selectMode || state.selectedPaths.size === 0) {
      bar.classList.add('hidden');
      return;
    }

    const merged = getMergedAllVideos();
    const visibleSet = new Set(state.visibleCardOrder || []);
    let hiddenCount = 0;
    for (const p of state.selectedPaths) {
      if (!visibleSet.has(p)) hiddenCount++;
    }
    let totalBytes = 0;
    for (const v of merged) {
      if (state.selectedPaths.has(v.path)) totalBytes += v.size || 0;
    }
    $('bulk-count').textContent = hiddenCount > 0
      ? `${state.selectedPaths.size} selected (${hiddenCount} not in view)`
      : `${state.selectedPaths.size} selected`;
    $('bulk-size').textContent = `(${formatFileSize(totalBytes)})`;
    $('btn-bulk-rename').disabled = state.selectedPaths.size !== 1;
    bar.classList.remove('hidden');
  }

  function exitSelectMode() {
    state.selectMode = false;
    state.selectedPaths.clear();
    state.lastSelectedPath = null;
    updateBulkActionBar();
    document.querySelectorAll('.av-card.selected').forEach((el) => el.classList.remove('selected'));
  }

  function toggleCardSelection(videoPath, shiftKey = false) {
    if (!videoPath) return;
    if (!state.selectMode) state.selectMode = true;

    if (shiftKey && state.lastSelectedPath && state.visibleCardOrder.length > 0) {
      const a = state.visibleCardOrder.indexOf(state.lastSelectedPath);
      const b = state.visibleCardOrder.indexOf(videoPath);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        for (let i = lo; i <= hi; i++) {
          state.selectedPaths.add(state.visibleCardOrder[i]);
        }
      } else {
        state.selectedPaths.add(videoPath);
      }
    } else if (state.selectedPaths.has(videoPath)) {
      state.selectedPaths.delete(videoPath);
    } else {
      state.selectedPaths.add(videoPath);
    }
    state.lastSelectedPath = videoPath;

    document.querySelectorAll('.av-card').forEach((c) => {
      c.classList.toggle('selected', state.selectedPaths.has(c.getAttribute('data-av-path')));
    });
    updateBulkActionBar();
  }

  function renderVideoCardHtml(v, dupPaths, watchedMap, possibleDupPaths) {
    const thumbHtml = v.thumbPath
      ? `<img src="${toFileUrl(v.thumbPath)}" alt="" loading="lazy" />`
      : `<svg class="av-thumb-placeholder" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
           <rect x="3" y="5" width="18" height="14" rx="2.5" />
           <path d="M10 9l5 3-5 3V9z" fill="currentColor" stroke="none" />
         </svg>`;
    const durBadge = v.duration > 0 ? `<span class="av-dur-badge">${formatTime(v.duration)}</span>` : '';
    const srcBadge = v.source === 'library'
      ? `<span class="av-source-badge library">Library</span>`
      : `<span class="av-source-badge">PC</span>`;
    const lowerPath = String(v.path || '').toLowerCase();
    const isDup = dupPaths.has(lowerPath);
    const isPossibleDup = !isDup && possibleDupPaths && possibleDupPaths.has(lowerPath);
    const isWatched = Boolean(watchedMap[v.path]);
    const isSel = state.selectedPaths.has(v.path);
    const lazyAttrs = !v.thumbPath && v.cacheKey
      ? `data-thumb-key="${escapeHtml(v.cacheKey)}" data-thumb-path="${escapeHtml(v.path)}"`
      : '';

    return `
      <div class="av-card ${isSel ? 'selected' : ''}" data-av-path="${escapeHtml(v.path)}">
        <div class="av-thumb" ${lazyAttrs}>
          ${thumbHtml}
          ${srcBadge}
          <button class="av-select-check" data-check-path="${escapeHtml(v.path)}" type="button" title="Select" aria-label="Select video">${isSel ? '&#10003;' : ''}</button>
          <div class="av-badges-bottom-left">
            ${isWatched ? '<span class="av-watched-badge" title="Watched">&#10003;</span>' : ''}
            ${isDup ? '<span class="av-dup-badge" title="Verified duplicate copy (matching size, duration & partial hash)">DUPLICATE</span>' : (isPossibleDup ? '<span class="av-dup-badge possible" title="Possible duplicate — verify before deleting">POSSIBLE</span>' : '')}
          </div>
          ${durBadge}
        </div>
        <div class="av-body">
          <div class="av-title" title="${escapeHtml(v.rawName || v.title)}">${escapeHtml(v.title || v.rawName)}</div>
          <div class="av-meta-row">
            <span class="av-path" title="${escapeHtml(v.path)}">${escapeHtml(shortDirPath(v.path))}</span>
            <span class="av-size">${formatFileSize(v.size)}</span>
            <button class="av-locate-btn" data-locate-path="${escapeHtml(v.path)}" title="Open File Location in Explorer" type="button">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    `;
  }

  // Delegated listeners on #all-videos-grid (H20) — zero per-card rebinding per render
  const delegatedAvGrids = new WeakSet();
  function bindAllVideoCards(container) {
    if (!container || delegatedAvGrids.has(container)) return;
    delegatedAvGrids.add(container);

    container.addEventListener('click', async (e) => {
      const card = e.target.closest('.av-card');
      if (!card || !container.contains(card)) return;
      const vp = card.getAttribute('data-av-path');
      const locBtn = e.target.closest('[data-locate-path]');
      if (locBtn) {
        e.stopPropagation();
        window.ottPlay.showInFolder(locBtn.getAttribute('data-locate-path'));
        return;
      }
      const checkBtn = e.target.closest('[data-check-path]');
      if (checkBtn) {
        e.stopPropagation();
        toggleCardSelection(vp, e.shiftKey);
        const checkEl = card.querySelector('.av-select-check');
        if (checkEl) checkEl.innerHTML = state.selectedPaths.has(vp) ? '&#10003;' : '';
        return;
      }
      if (state.selectMode) {
        e.preventDefault();
        toggleCardSelection(vp, e.shiftKey);
        const checkEl = card.querySelector('.av-select-check');
        if (checkEl) checkEl.innerHTML = state.selectedPaths.has(vp) ? '&#10003;' : '';
        return;
      }
      if (!vp) return;
      try {
        const res = await window.ottPlay.openVideoWithFolder(vp);
        if (res && res.ok && res.folder && res.folder.videos && res.folder.videos.length > 0) {
          openFolderInPlayer(res.folder, Math.max(0, res.startIndex || 0));
        } else {
          showHomeToast((res && res.error) || 'Could not open video file.');
        }
      } catch (err) {
        showHomeToast((err && err.message) || 'Could not open video file.');
      }
    });

    container.addEventListener('contextmenu', (e) => {
      const card = e.target.closest('.av-card');
      if (!card || !container.contains(card)) return;
      e.preventDefault();
      e.stopPropagation();
      openCardContextMenu(card.getAttribute('data-av-path'), e.clientX, e.clientY);
    });
  }

  let currentDupGroups = [];

  function isAppDataVideo(v) {
    if (!v) return false;
    if (typeof v.isAppData === 'boolean') return v.isAppData;
    const lower = String(v.path || '').toLowerCase();
    return lower.includes('\\appdata\\local\\') || lower.includes('\\appdata\\roaming\\');
  }

  function getAppDataZone(v) {
    if (!v) return null;
    if (v.appDataZone) return v.appDataZone;
    const lower = String(v.path || '').toLowerCase();
    if (lower.includes('\\appdata\\local\\')) return 'local';
    if (lower.includes('\\appdata\\roaming\\')) return 'roaming';
    return null;
  }

  function renderAllVideos() {
    if (state.homeTab !== 'all-videos') return;
    updateScanStatusHeader();
    updateHiddenFoldersBadge();

    const q = (state.searchQuery || '').toLowerCase().trim();
    const minBytes = state.avMinSize10MB ? 10 * 1024 * 1024 : 0;
    const hiddenSet = getHiddenFolderSet();
    const watchedMap = (state.library && state.library.watchedMap) || {};

    const mergedAll = getMergedAllVideos().filter((v) => {
      const dirKey = String(v.dirPath || '').replace(/[\\/]+$/, '').toLowerCase();
      if (dirKey && hiddenSet.has(dirKey)) return false;
      return true;
    });

    const appDataCount = mergedAll.filter((v) => isAppDataVideo(v) && (minBytes === 0 || (v.size || 0) >= minBytes)).length;
    const appDataCountEl = $('appdata-count');
    if (appDataCountEl) appDataCountEl.textContent = String(appDataCount);

    // Toggle category chips vs App Data Local/Roaming pills
    const inAppData = state.avSourceFilter === 'appdata';
    $('av-category-pills').classList.toggle('hidden', inAppData);
    $('av-appdata-zone-pills').classList.toggle('hidden', !inAppData);

    const basePool = mergedAll.filter((v) => {
      const ad = isAppDataVideo(v);
      if (inAppData) {
        if (!ad) return false;
        if (state.avAppDataZone !== 'all' && getAppDataZone(v) !== state.avAppDataZone) return false;
      } else {
        // Default All, Library Folders, Other Locations & Categories EXCLUDE AppData items!
        if (ad) return false;
        if (state.avSourceFilter === 'library' && v.source !== 'library') return false;
        if (state.avSourceFilter === 'scan' && v.source !== 'scan') return false;
      }
      if (minBytes > 0 && (v.size || 0) < minBytes) return false;
      if (q) {
        const hay = `${v.title || ''} ${v.rawName || ''} ${v.path || ''} ${v.folderName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const { dupGroups, dupPaths, possibleDupPaths, needHash } = detectDuplicates(basePool);
    currentDupGroups = dupGroups;
    if (state.avCategory === 'duplicates' && needHash.length > 0) {
      verifyDuplicateHashes(needHash);
    }

    let items = basePool;
    if (!inAppData) {
      if (state.avCategory === 'movies') {
        items = basePool.filter((v) => (v.duration || 0) >= 45 * 60 && !isEpisodeName(v.rawName || v.title));
      } else if (state.avCategory === 'episodes') {
        items = basePool.filter((v) => isEpisodeName(v.rawName || v.title));
      } else if (state.avCategory === 'clips') {
        items = basePool.filter((v) => (v.duration || 0) > 0 && v.duration <= 5 * 60);
      } else if (state.avCategory === 'duplicates') {
        items = dupGroups.flat();
      }
    }

    const extraBtn = $('btn-select-extra-dups');
    if (extraBtn) {
      extraBtn.classList.toggle('hidden', inAppData || state.avCategory !== 'duplicates' || dupGroups.length === 0);
    }

    if (state.avCategory !== 'duplicates') {
      switch (state.avSort) {
        case 'name':
          items.sort((a, b) => (a.title || a.rawName || '').localeCompare(b.title || b.rawName || '', undefined, { numeric: true, sensitivity: 'base' }));
          break;
        case 'size':
          items.sort((a, b) => (b.size || 0) - (a.size || 0));
          break;
        case 'duration':
          items.sort((a, b) => (b.duration || 0) - (a.duration || 0));
          break;
        case 'newest':
        default:
          items.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
          break;
      }
    }

    $('all-videos-count').textContent = `${items.length} ${items.length === 1 ? 'video' : 'videos'}`;
    const grid = $('all-videos-grid');
    const empty = $('empty-all-videos');

    if (items.length === 0) {
      grid.className = 'all-videos-grid';
      grid.innerHTML = '';
      state.visibleCardOrder = [];
      empty.classList.remove('hidden');
      updateBulkActionBar();
      return;
    }

    empty.classList.add('hidden');
    const limit = state.avDisplayLimit || 500;
    const visible = items.slice(0, limit);
    const hasMore = items.length > visible.length;
    state.visibleCardOrder = visible.map((v) => v.path);
    $('all-videos-count').textContent = hasMore
      ? `Showing ${visible.length} of ${items.length} videos`
      : `${items.length} ${items.length === 1 ? 'video' : 'videos'}`;

    if (state.avGroupByFolder && state.avCategory !== 'duplicates') {
      grid.className = 'all-videos-groups';
      const groups = new Map();
      for (const v of visible) {
        const dir = v.dirPath || pathDirOf(v.path);
        const key = dir.toLowerCase();
        if (!groups.has(key)) groups.set(key, { dir, items: [], totalBytes: 0 });
        const g = groups.get(key);
        g.items.push(v);
        g.totalBytes += v.size || 0;
      }
      grid.innerHTML = Array.from(groups.values()).map((g) => {
        const gKey = g.dir.toLowerCase();
        const collapsed = state.collapsedFolders.has(gKey);
        return `
          <div class="av-folder-group ${collapsed ? 'collapsed' : ''}" data-folder-key="${escapeHtml(gKey)}">
            <div class="av-folder-header" data-toggle-folder="${escapeHtml(gKey)}">
              <div class="av-folder-header-left">
                <span class="av-folder-caret">&#9662;</span>
                <span class="av-folder-path" title="${escapeHtml(g.dir)}">${escapeHtml(g.dir)}</span>
                <span class="av-folder-meta">${g.items.length} ${g.items.length === 1 ? 'video' : 'videos'} &bull; ${formatFileSize(g.totalBytes)}</span>
              </div>
              <div class="av-folder-actions">
                <button class="btn btn-ghost btn-sm" data-select-folder="${escapeHtml(gKey)}" type="button">Select All</button>
                <button class="btn btn-ghost btn-sm" data-hide-folder="${escapeHtml(g.dir)}" type="button">Hide</button>
              </div>
            </div>
            <div class="all-videos-grid">
              ${g.items.map((v) => renderVideoCardHtml(v, dupPaths, watchedMap, possibleDupPaths)).join('')}
            </div>
          </div>
        `;
      }).join('');

      grid.querySelectorAll('[data-toggle-folder]').forEach((hdr) => {
        hdr.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          const k = hdr.getAttribute('data-toggle-folder');
          if (state.collapsedFolders.has(k)) state.collapsedFolders.delete(k);
          else state.collapsedFolders.add(k);
          hdr.closest('.av-folder-group').classList.toggle('collapsed', state.collapsedFolders.has(k));
        });
      });
      grid.querySelectorAll('[data-select-folder]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const k = btn.getAttribute('data-select-folder');
          const g = groups.get(k);
          if (g) {
            state.selectMode = true;
            g.items.forEach((v) => state.selectedPaths.add(v.path));
            renderAllVideos();
          }
        });
      });
      grid.querySelectorAll('[data-hide-folder]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const dir = btn.getAttribute('data-hide-folder');
          state.library.hiddenFolders = await window.ottPlay.hideFolder(dir);
          showHomeToast('Folder hidden from All Videos');
          renderAllVideos();
        });
      });
    } else if (state.avCategory === 'duplicates') {
      grid.className = 'all-videos-groups';
      grid.innerHTML = dupGroups.map((group, idx) => `
        <div class="av-folder-group">
          <div class="av-folder-header">
            <div class="av-folder-header-left">
              <span class="av-folder-path">Duplicate Group #${Number(idx) + 1}${group.verified ? '' : ' — Possible (verify)'}</span>
              <span class="av-folder-meta">${Number(group.length)} copies &bull; ${formatFileSize(group[0].size)} each</span>
            </div>
          </div>
          <div class="all-videos-grid">
            ${group.map((v) => renderVideoCardHtml(v, dupPaths, watchedMap, possibleDupPaths)).join('')}
          </div>
        </div>
      `).join('');
    } else {
      grid.className = 'all-videos-grid';
      grid.innerHTML = visible.map((v) => renderVideoCardHtml(v, dupPaths, watchedMap, possibleDupPaths)).join('')
        + (hasMore ? `<div class="av-show-more-wrap"><button id="btn-av-show-more" class="btn btn-ghost btn-sm" type="button">Show more (${items.length - visible.length} remaining)</button></div>` : '');
      const moreBtn = $('btn-av-show-more');
      if (moreBtn) {
        moreBtn.addEventListener('click', () => {
          state.avDisplayLimit = (state.avDisplayLimit || 500) + 500;
          renderAllVideos();
        });
      }
    }

    ensureThumbObserver();
    grid.querySelectorAll('.av-thumb[data-thumb-key]').forEach((el) => thumbObserver.observe(el));
    bindAllVideoCards(grid);
    updateBulkActionBar();
  }

  function pathDirOf(fp) {
    if (!fp) return '';
    const idx = Math.max(fp.lastIndexOf('\\'), fp.lastIndexOf('/'));
    return idx > 0 ? fp.slice(0, idx) : fp;
  }

  $('av-source-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-source-filter]');
    if (!btn) return;
    state.avSourceFilter = btn.getAttribute('data-source-filter');
    $('av-source-pills').querySelectorAll('[data-source-filter]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderAllVideos();
  });

  $('av-category-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat-filter]');
    if (!btn) return;
    state.avCategory = btn.getAttribute('data-cat-filter');
    $('av-category-pills').querySelectorAll('[data-cat-filter]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderAllVideos();
  });

  $('av-appdata-zone-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-appdata-zone]');
    if (!btn) return;
    state.avAppDataZone = btn.getAttribute('data-appdata-zone');
    $('av-appdata-zone-pills').querySelectorAll('[data-appdata-zone]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderAllVideos();
  });

  $('btn-select-extra-dups').addEventListener('click', () => {
    state.selectMode = true;
    state.selectedPaths.clear();
    let added = 0;
    for (const grp of currentDupGroups) {
      // H17: NEVER auto-select unverified size-only or unknown-duration matches!
      if (!grp.verified) continue;
      for (let i = 1; i < grp.length; i++) {
        state.selectedPaths.add(grp[i].path);
        added++;
      }
    }
    if (added === 0) {
      showHomeToast('No hash-verified duplicate copies to auto-select yet — verify possible matches manually.', 3600);
    }
    renderAllVideos();
  });

  $('btn-select-mode').addEventListener('click', () => {
    if (state.selectMode) exitSelectMode();
    else {
      state.selectMode = true;
      updateBulkActionBar();
    }
  });

  $('btn-av-group-mode').addEventListener('click', async () => {
    state.avGroupByFolder = !state.avGroupByFolder;
    $('btn-av-group-mode').classList.toggle('active', state.avGroupByFolder);
    state.library.settings = await window.ottPlay.updateSettings({ avViewMode: state.avGroupByFolder ? 'folder' : 'flat' });
    renderAllVideos();
  });

  $('btn-av-size-filter').addEventListener('click', () => {
    state.avMinSize10MB = !state.avMinSize10MB;
    $('btn-av-size-filter').classList.toggle('active', state.avMinSize10MB);
    $('btn-av-size-filter').textContent = state.avMinSize10MB ? '≥ 10 MB' : 'All sizes';
    renderAllVideos();
  });

  $('av-sort-select').addEventListener('change', (e) => {
    state.avSort = e.target.value || 'newest';
    renderAllVideos();
  });

  // Bulk Action Bar Controls
  $('btn-bulk-select-all').addEventListener('click', () => {
    state.visibleCardOrder.forEach((p) => state.selectedPaths.add(p));
    renderAllVideos();
  });
  $('btn-bulk-clear').addEventListener('click', () => {
    state.selectedPaths.clear();
    renderAllVideos();
  });
  $('btn-bulk-cancel').addEventListener('click', exitSelectMode);
  $('btn-bulk-rename').addEventListener('click', () => {
    if (state.selectedPaths.size === 1) {
      openRenameModal([...state.selectedPaths][0]);
    }
  });
  $('btn-bulk-trash').addEventListener('click', () => {
    if (state.selectedPaths.size > 0) {
      openTrashModal([...state.selectedPaths]);
    }
  });

  // Context Menu
  let ctxTargetPath = null;
  function openCardContextMenu(videoPath, x, y) {
    if (!videoPath) return;
    ctxTargetPath = videoPath;
    const menu = $('card-context-menu');
    const isWatched = Boolean((state.library.watchedMap || {})[videoPath]);
    menu.querySelector('[data-ctx="watched"]').textContent = isWatched ? 'Mark as Unwatched' : 'Mark as Watched';
    menu.classList.remove('hidden');
    const maxX = Math.max(8, window.innerWidth - menu.offsetWidth - 8);
    const maxY = Math.max(8, window.innerHeight - menu.offsetHeight - 8);
    menu.style.left = `${Math.min(x, maxX)}px`;
    menu.style.top = `${Math.min(y, maxY)}px`;
  }
  function closeContextMenu() {
    $('card-context-menu').classList.add('hidden');
    ctxTargetPath = null;
  }
  window.addEventListener('click', (e) => {
    if (!e.target.closest('#card-context-menu')) closeContextMenu();
  });
  window.addEventListener('resize', closeContextMenu);
  window.addEventListener('scroll', closeContextMenu, true);
  $('card-context-menu').addEventListener('click', async (e) => {
    const item = e.target.closest('[data-ctx]');
    if (!item || !ctxTargetPath) return;
    const action = item.getAttribute('data-ctx');
    const fp = ctxTargetPath;
    closeContextMenu();

    if (action === 'play') {
      const res = await window.ottPlay.openVideoWithFolder(fp);
      if (res && res.ok && res.folder && res.folder.videos.length > 0) {
        openFolderInPlayer(res.folder, Math.max(0, res.startIndex || 0));
      }
    } else if (action === 'rename') {
      openRenameModal(fp);
    } else if (action === 'locate') {
      window.ottPlay.showInFolder(fp);
    } else if (action === 'watched') {
      const cur = Boolean((state.library.watchedMap || {})[fp]);
      state.library.watchedMap = await window.ottPlay.setWatched(fp, !cur);
      renderAllVideos();
    } else if (action === 'hide-folder') {
      state.library.hiddenFolders = await window.ottPlay.hideFolder(pathDirOf(fp));
      showHomeToast('Folder hidden from All Videos');
      renderAllVideos();
    } else if (action === 'trash') {
      openTrashModal([fp]);
    }
  });

  // Safe Rename Modal
  let renameTargetPath = null;
  async function openRenameModal(videoPath) {
    if (!videoPath) return;
    renameTargetPath = videoPath;
    const fileName = videoPath.split(/[\\/]/).pop() || '';
    const dot = fileName.lastIndexOf('.');
    const base = dot > 0 ? fileName.slice(0, dot) : fileName;
    const ext = dot > 0 ? fileName.slice(dot) : '';

    $('rename-input').value = base;
    $('rename-ext-badge').textContent = ext || '';
    $('rename-error').classList.add('hidden');
    $('rename-sub-wrap').classList.add('hidden');
    $('rename-modal').classList.remove('hidden');

    const subInfo = await window.ottPlay.checkSiblingSub(videoPath);
    if (subInfo && subInfo.exists) {
      $('rename-sub-check').checked = true;
      $('rename-sub-label').textContent = `Also rename matching subtitle (${subInfo.subPaths.length})`;
      $('rename-sub-wrap').classList.remove('hidden');
    }
    setTimeout(() => {
      $('rename-input').focus();
      $('rename-input').select();
    }, 30);
  }
  function closeRenameModal() {
    $('rename-modal').classList.add('hidden');
    renameTargetPath = null;
  }
  $('btn-close-rename').addEventListener('click', closeRenameModal);
  $('btn-rename-cancel').addEventListener('click', closeRenameModal);
  $('rename-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-rename-confirm').click();
    if (e.key === 'Escape') closeRenameModal();
  });
  $('btn-rename-confirm').addEventListener('click', async () => {
    if (!renameTargetPath) return;
    const targetPath = renameTargetPath;
    const confirmBtn = $('btn-rename-confirm');
    if (confirmBtn.disabled) return;
    confirmBtn.disabled = true;
    const newBaseName = $('rename-input').value;
    const renameSubs = !$('rename-sub-wrap').classList.contains('hidden') && $('rename-sub-check').checked;
    let res;
    try {
      res = await window.ottPlay.renameVideo({ oldPath: targetPath, newBaseName, renameSubs });
    } catch (err) {
      res = { ok: false, error: (err && err.message) || 'Rename failed' };
    } finally {
      confirmBtn.disabled = false;
    }
    if (renameTargetPath !== targetPath) return;
    if (!res || !res.ok) {
      $('rename-error').textContent = (res && res.error) || 'Rename failed';
      $('rename-error').classList.remove('hidden');
      return;
    }
    if (res.library) {
      state.library = res.library;
      if (res.library.pcScanCache) state.pcScanCache = res.library.pcScanCache;
    }
    if (!res.unchanged) {
      if (state.selectedPaths.has(res.oldPath)) {
        state.selectedPaths.delete(res.oldPath);
        state.selectedPaths.add(res.newPath);
      }
      state.playlist.forEach((pv) => {
        if (pv.path && pv.path.toLowerCase() === res.oldPath.toLowerCase()) {
          pv.path = res.newPath;
          pv.rawName = res.newRawName;
          pv.title = res.newTitle;
        }
      });
      const subFailCount = Array.isArray(res.failedSubs) ? res.failedSubs.length : 0;
      const msg = subFailCount > 0
        ? `Renamed to ${res.newRawName} (${subFailCount} subtitle${subFailCount === 1 ? '' : 's'} could not be renamed)`
        : `Renamed to ${res.newRawName}`;
      showHomeToast(msg, subFailCount > 0 ? 4000 : 2800);
    }
    closeRenameModal();
    renderHome();
    renderAllVideos();
    updateBulkActionBar();
  });

  // Recycle Bin Confirmation Modal
  let trashTargets = [];
  function openTrashModal(paths) {
    trashTargets = [...paths];
    const merged = getMergedAllVideos();
    const byPath = new Map(merged.map((v) => [v.path, v]));
    let totalBytes = 0;
    const rows = trashTargets.map((p) => {
      const m = byPath.get(p);
      if (m) totalBytes += m.size || 0;
      return `<li>${escapeHtml(p)}</li>`;
    });
    $('trash-summary').textContent = `Move ${trashTargets.length} ${trashTargets.length === 1 ? 'video' : 'videos'} (${formatFileSize(totalBytes)}) to Recycle Bin?`;
    // H17: show scrollable list of ALL selected files with full paths
    $('trash-preview-list').innerHTML = rows.join('');
    $('trash-modal').classList.remove('hidden');
  }
  function closeTrashModal() {
    $('trash-modal').classList.add('hidden');
    trashTargets = [];
  }
  $('btn-close-trash').addEventListener('click', closeTrashModal);
  $('btn-trash-cancel').addEventListener('click', closeTrashModal);
  $('btn-trash-confirm').addEventListener('click', async () => {
    const confirmBtn = $('btn-trash-confirm');
    if (confirmBtn.disabled || trashTargets.length === 0) return;
    confirmBtn.disabled = true;
    const targets = [...trashTargets];
    closeTrashModal();
    let res;
    try {
      res = await window.ottPlay.trashVideos(targets);
    } catch (err) {
      res = { ok: false, error: (err && err.message) || 'Delete failed', trashed: [], failed: [] };
    } finally {
      confirmBtn.disabled = false;
    }
    if (res && res.library) {
      state.library = res.library;
      if (res.library.pcScanCache) state.pcScanCache = res.library.pcScanCache;
    }
    const okCount = (res && Array.isArray(res.trashed) && res.trashed.length) || 0;
    const failList = (res && Array.isArray(res.failed) && res.failed) || [];
    const failCount = failList.length;
    if (res && Array.isArray(res.trashed)) {
      res.trashed.forEach((p) => state.selectedPaths.delete(p));
    }
    if (state.selectedPaths.size === 0) exitSelectMode();
    let msg;
    if (res && res.ok === false && okCount === 0) {
      msg = res.error || (failList[0] && failList[0].reason) || 'Could not move files to Recycle Bin';
    } else if (failCount > 0) {
      const firstReason = failList[0] && failList[0].reason ? `: ${failList[0].reason}` : '';
      msg = `Moved ${okCount} to Recycle Bin (${failCount} skipped${firstReason})`;
    } else {
      msg = `Moved ${okCount} ${okCount === 1 ? 'video' : 'videos'} to Recycle Bin`;
    }
    showHomeToast(msg, 3800);
    renderHome();
    renderAllVideos();
    updateBulkActionBar();
  });

  // Hidden Folders Modal
  function openHiddenFoldersModal() {
    const list = (state.library && state.library.hiddenFolders) || [];
    const el = $('hidden-folders-list');
    if (list.length === 0) {
      el.innerHTML = `<div class="modal-desc">No hidden folders.</div>`;
    } else {
      el.innerHTML = list.map((fp) => `
        <div class="scan-root-item">
          <div class="scan-root-left flex-1-min-w-0">
            <div class="scan-root-path text-white" title="${escapeHtml(fp)}">${escapeHtml(fp)}</div>
          </div>
          <button class="btn btn-ghost btn-sm" data-unhide="${escapeHtml(fp)}" type="button">Unhide</button>
        </div>
      `).join('');
      el.querySelectorAll('[data-unhide]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          state.library.hiddenFolders = await window.ottPlay.unhideFolder(btn.getAttribute('data-unhide'));
          openHiddenFoldersModal();
          renderAllVideos();
        });
      });
    }
    $('hidden-folders-modal').classList.remove('hidden');
  }
  $('btn-hidden-folders').addEventListener('click', openHiddenFoldersModal);
  $('btn-close-hidden-modal').addEventListener('click', () => $('hidden-folders-modal').classList.add('hidden'));
  $('btn-hidden-modal-done').addEventListener('click', () => $('hidden-folders-modal').classList.add('hidden'));

  // Remove Folder from Library Confirmation Modal
  let pendingRemoveFolderId = null;
  function openRemoveFolderModal(folder) {
    if (!folder || !folder.id) return;
    pendingRemoveFolderId = folder.id;
    $('rf-name').textContent = folder.name || 'Unnamed Folder';
    $('rf-path').textContent = folder.path || '';
    const count = folder.exists ? (folder.count || 0) : 0;
    $('rf-count').textContent = folder.exists
      ? `${count} ${count === 1 ? 'video' : 'videos'}`
      : 'Folder missing on disk';
    $('remove-folder-modal').classList.remove('hidden');
  }
  function closeRemoveFolderModal() {
    $('remove-folder-modal').classList.add('hidden');
    pendingRemoveFolderId = null;
  }
  $('btn-close-remove-folder').addEventListener('click', closeRemoveFolderModal);
  $('btn-remove-folder-cancel').addEventListener('click', closeRemoveFolderModal);
  $('remove-folder-modal').addEventListener('click', (e) => {
    if (e.target === $('remove-folder-modal')) closeRemoveFolderModal();
  });
  $('btn-remove-folder-confirm').addEventListener('click', async () => {
    const fid = pendingRemoveFolderId;
    closeRemoveFolderModal();
    if (!fid) return;
    const lib = await window.ottPlay.removeFolder(fid);
    state.library = lib;
    renderHome();
    if (state.homeTab === 'all-videos') renderAllVideos();
    showHomeToast('Folder removed from library');
  });

  // Global Settings Modal
  let updateChecking = false;
  let updateDownloading = false;
  let latestUpdateInfo = null;
  let downloadedInstallerPath = null;

  function resetUpdateBoxUI() {
    $('update-available-box').classList.add('hidden');
    $('update-progress-wrap').classList.add('hidden');
    $('update-progress-fill').style.width = '0%';
    $('update-progress-pct').textContent = '0%';
    $('btn-download-update').classList.remove('hidden');
    $('btn-download-update').disabled = false;
    $('btn-download-update').textContent = 'Download Update';
    $('btn-run-installer').classList.add('hidden');
    latestUpdateInfo = null;
    downloadedInstallerPath = null;
  }

  function setUpdateStatus(text, tone = '') {
    const el = $('update-status');
    el.textContent = text;
    el.className = 'update-status' + (tone ? ` ${tone}` : '');
  }

  async function openSettingsModal() {
    const s = state.library.settings || {};
    $('set-default-audio').value = s.defaultAudioLang || 'file';
    $('set-default-sub').value = s.defaultSubLang || 'file';
    $('set-autonext-delay').value = String(typeof s.autoNextDelay === 'number' ? s.autoNextDelay : 8);
    $('set-skip-intro').value = String(s.skipIntroSeconds || 85);
    $('set-dialogue-boost').checked = Boolean(s.dialogueNormalizer);
    if ($('set-include-appdata')) $('set-include-appdata').checked = Boolean(s.includeAppData);
    if (!updateChecking && !updateDownloading) {
      $('update-status').classList.add('hidden');
      resetUpdateBoxUI();
    }
    $('settings-modal').classList.remove('hidden');
    try {
      const ver = await window.ottPlay.getAppVersion();
      $('settings-app-version').textContent = `Current version: v${ver || '1.0.0'}`;
    } catch {
      $('settings-app-version').textContent = 'Current version: v1.0.0';
    }
  }
  function closeSettingsModalDiscard() {
    $('settings-modal').classList.add('hidden');
  }

  $('btn-check-updates').addEventListener('click', async () => {
    if (updateChecking || updateDownloading) return;
    updateChecking = true;
    resetUpdateBoxUI();
    const btn = $('btn-check-updates');
    const spinner = btn.querySelector('.update-btn-spinner');
    const label = $('btn-check-updates-label');
    btn.disabled = true;
    spinner.classList.remove('hidden');
    label.textContent = 'Checking...';
    $('update-status').classList.add('hidden');

    try {
      const res = await window.ottPlay.checkForUpdates();
      if (!res || res.status === 'unconfigured') {
        setUpdateStatus(
          (res && res.message) || 'GitHub repo not connected yet. When you publish OTT Play on GitHub, set GITHUB_REPO in app-config.js to enable updates.',
          'status-warn'
        );
      } else if (res.status === 'up-to-date') {
        setUpdateStatus(res.message || `You're on the latest version (v${res.currentVersion})`, 'status-ok');
      } else if (res.status === 'update-available') {
        latestUpdateInfo = res;
        const noChecksumNote = res.hasInstaller && !res.hasChecksum ? ' (checksum missing — use View Release)' : '';
        setUpdateStatus(`New version available: ${res.tagName || `v${res.latestVersion}`}${noChecksumNote}`, 'status-warn');
        $('update-new-tag').textContent = res.tagName || `v${res.latestVersion}`;
        $('update-asset-size').textContent = res.assetSize > 0 ? formatFileSize(res.assetSize) : '';
        const notesEl = $('update-notes');
        if (res.notes) {
          notesEl.textContent = res.notes;
          notesEl.classList.remove('hidden');
        } else {
          notesEl.classList.add('hidden');
        }
        $('btn-download-update').classList.toggle('hidden', !res.hasInstaller || !res.hasChecksum);
        $('update-available-box').classList.remove('hidden');
      } else {
        setUpdateStatus((res && res.message) || 'Could not check for updates.', 'status-err');
      }
    } catch {
      setUpdateStatus('Could not check for updates. Please try again later.', 'status-err');
    } finally {
      updateChecking = false;
      btn.disabled = false;
      spinner.classList.add('hidden');
      label.textContent = 'Check for Updates';
    }
  });

  window.ottPlay.onUpdateProgress((p) => {
    if (!p) return;
    const pct = Math.max(0, Math.min(100, p.percent || 0));
    $('update-progress-wrap').classList.remove('hidden');
    $('update-progress-fill').style.width = `${pct}%`;
    $('update-progress-pct').textContent = `${pct}%`;
  });

  $('btn-download-update').addEventListener('click', async () => {
    if (!latestUpdateInfo || !latestUpdateInfo.hasInstaller || !latestUpdateInfo.hasChecksum || updateDownloading) return;
    updateDownloading = true;
    const dlBtn = $('btn-download-update');
    dlBtn.disabled = true;
    dlBtn.textContent = 'Downloading...';
    $('update-progress-wrap').classList.remove('hidden');
    $('update-progress-fill').style.width = '0%';
    $('update-progress-pct').textContent = '0%';
    try {
      const res = await window.ottPlay.downloadUpdate();
      if (res && res.ok && res.verified) {
        downloadedInstallerPath = 'verified';
        $('update-progress-fill').style.width = '100%';
        $('update-progress-pct').textContent = '100%';
        dlBtn.classList.add('hidden');
        $('btn-run-installer').classList.remove('hidden');
        setUpdateStatus('Verified update downloaded to a private temp folder. Click Run Installer to upgrade.', 'status-ok');
      } else {
        dlBtn.disabled = false;
        dlBtn.textContent = 'Download Update';
        setUpdateStatus((res && res.error) || 'Update download failed.', 'status-err');
      }
    } catch {
      dlBtn.disabled = false;
      dlBtn.textContent = 'Download Update';
      setUpdateStatus('Update download failed.', 'status-err');
    } finally {
      updateDownloading = false;
    }
  });

  $('btn-run-installer').addEventListener('click', async () => {
    if (!downloadedInstallerPath) return;
    try {
      const res = await window.ottPlay.runInstaller();
      if (!res || !res.ok) {
        setUpdateStatus((res && res.error) || 'Could not launch installer.', 'status-err');
      }
    } catch {
      setUpdateStatus('Could not launch installer.', 'status-err');
    }
  });

  $('btn-view-release').addEventListener('click', () => {
    window.ottPlay.openReleaseUrl().catch(() => {});
  });
  $('btn-all-releases').addEventListener('click', () => {
    window.ottPlay.openAllReleases();
  });
  async function saveSettingsModal() {
    const rawSkip = parseInt($('set-skip-intro').value, 10);
    const skipIntroSeconds = Math.max(5, Math.min(300, Number.isFinite(rawSkip) ? rawSkip : 85));
    const partial = {
      defaultAudioLang: $('set-default-audio').value,
      defaultSubLang: $('set-default-sub').value,
      autoNextDelay: Number($('set-autonext-delay').value),
      skipIntroSeconds,
      dialogueNormalizer: Boolean($('set-dialogue-boost').checked),
      includeAppData: $('set-include-appdata') ? Boolean($('set-include-appdata').checked) : false
    };
    state.library.settings = await window.ottPlay.updateSettings(partial);
    state.dialogueNormalizer = partial.dialogueNormalizer;
    await window.ottPlay.setDialogueNormalizer(partial.dialogueNormalizer);
    updateDialogueBoostUI();
    updateSkipIntroVisibility();
    $('settings-modal').classList.add('hidden');
    if (state.mode === 'home') showHomeToast('Settings saved');
    else showActionHud('Settings Saved');
  }
  $('btn-home-settings').addEventListener('click', openSettingsModal);
  $('btn-audio-settings').addEventListener('click', () => { closeAllPopups(); openSettingsModal(); });
  $('btn-sub-settings').addEventListener('click', () => { closeAllPopups(); openSettingsModal(); });
  $('btn-close-settings').addEventListener('click', closeSettingsModalDiscard);
  $('btn-settings-cancel').addEventListener('click', closeSettingsModalDiscard);
  $('btn-settings-done').addEventListener('click', saveSettingsModal);
  $('btn-reset-saved-tracks').addEventListener('click', async () => {
    const res = await window.ottPlay.resetSavedTracks();
    if (res && res.library) {
      state.library = res.library;
    }
    const msg = res && res.clearedCount > 0
      ? `Cleared ${res.clearedCount} saved track ${res.clearedCount === 1 ? 'override' : 'overrides'}`
      : 'No saved per-video tracks to clear';
    if (state.mode === 'home') showHomeToast(msg);
    else showActionHud(msg);
  });

  // Shortcuts Cheat Sheet Modal
  function openShortcutsModal() {
    $('shortcuts-modal').classList.remove('hidden');
  }
  function closeShortcutsModal() {
    $('shortcuts-modal').classList.add('hidden');
  }
  $('btn-close-shortcuts').addEventListener('click', closeShortcutsModal);
  $('btn-shortcuts-close').addEventListener('click', closeShortcutsModal);
  $('shortcuts-modal').addEventListener('click', (e) => {
    if (e.target === $('shortcuts-modal')) closeShortcutsModal();
  });

  async function openScanModal() {
    const roots = await window.ottPlay.getPcScanRoots();
    state.pcScanRoots = Array.isArray(roots) ? roots : [];
    const prevSelected = new Set(((state.pcScanCache && state.pcScanCache.selectedRoots) || []).map((p) => p.toLowerCase()));
    const listEl = $('scan-roots-list');

    listEl.innerHTML = state.pcScanRoots.map((r, i) => {
      const checked = prevSelected.size > 0
        ? prevSelected.has(r.path.toLowerCase())
        : r.group === 'user';
      return `
        <label class="scan-root-item">
          <div class="scan-root-left">
            <input type="checkbox" data-scan-root-idx="${i}" ${checked ? 'checked' : ''} />
            <div class="min-w-0">
              <div class="scan-root-label">${escapeHtml(r.label)}</div>
              <div class="scan-root-path" title="${escapeHtml(r.path)}">${escapeHtml(r.path)}</div>
            </div>
          </div>
          <span class="scan-root-tag">${r.group === 'drive' ? 'Drive' : 'Folder'}</span>
        </label>
      `;
    }).join('');

    $('scan-min-size-check').checked = state.avMinSize10MB;
    $('pc-scan-modal').classList.remove('hidden');
  }

  function closeScanModal() {
    $('pc-scan-modal').classList.add('hidden');
  }

  $('btn-open-scan-modal').addEventListener('click', openScanModal);
  $('btn-close-scan-modal').addEventListener('click', closeScanModal);
  $('btn-scan-modal-cancel').addEventListener('click', closeScanModal);
  $('pc-scan-modal').addEventListener('click', (e) => {
    if (e.target === $('pc-scan-modal')) closeScanModal();
  });

  $('btn-scan-modal-start').addEventListener('click', async () => {
    const selected = [];
    $('scan-roots-list').querySelectorAll('[data-scan-root-idx]').forEach((cb) => {
      if (cb.checked) {
        const idx = Number(cb.getAttribute('data-scan-root-idx'));
        if (state.pcScanRoots[idx]) selected.push(state.pcScanRoots[idx].path);
      }
    });
    if (selected.length === 0) return;

    const minSizeMB = $('scan-min-size-check').checked ? 10 : 0;
    state.avMinSize10MB = minSizeMB > 0;
    $('btn-av-size-filter').classList.toggle('active', state.avMinSize10MB);
    $('btn-av-size-filter').textContent = state.avMinSize10MB ? '≥ 10 MB' : 'All sizes';

    closeScanModal();
    state.pcScanRunning = true;
    $('pc-scan-progress').classList.remove('hidden');
    $('scan-status-text').textContent = 'Starting scan...';
    $('scan-current-dir').textContent = '';

    try {
      const res = await window.ottPlay.startPcScan({ roots: selected, minSizeMB });
      if (res && Array.isArray(res.videos)) {
        state.pcScanCache = {
          videos: res.videos,
          lastScannedAt: res.lastScannedAt,
          minSizeMB: res.minSizeMB,
          selectedRoots: res.selectedRoots
        };
      }
    } finally {
      state.pcScanRunning = false;
      $('pc-scan-progress').classList.add('hidden');
      renderAllVideos();
    }
  });

  $('btn-cancel-scan').addEventListener('click', () => {
    window.ottPlay.cancelPcScan();
    $('scan-status-text').textContent = 'Canceling scan...';
  });

  function updateContinueScrollArrows() {
    const row = $('continue-row');
    const leftBtn = $('cw-scroll-left');
    const rightBtn = $('cw-scroll-right');
    if (!row || !leftBtn || !rightBtn) return;
    const maxScroll = Math.max(0, row.scrollWidth - row.clientWidth);
    leftBtn.classList.toggle('hidden', row.scrollLeft <= 2 || maxScroll <= 2);
    rightBtn.classList.toggle('hidden', row.scrollLeft >= maxScroll - 2 || maxScroll <= 2);
  }

  $('cw-scroll-left').addEventListener('click', () => {
    const row = $('continue-row');
    const offset = Math.max(260, Math.round(row.clientWidth * 0.75));
    row.scrollBy({ left: -offset, behavior: 'smooth' });
  });
  $('cw-scroll-right').addEventListener('click', () => {
    const row = $('continue-row');
    const offset = Math.max(260, Math.round(row.clientWidth * 0.75));
    row.scrollBy({ left: offset, behavior: 'smooth' });
  });
  $('continue-row').addEventListener('scroll', updateContinueScrollArrows, { passive: true });
  $('continue-row').addEventListener('wheel', (e) => {
    const row = $('continue-row');
    if (row.scrollWidth <= row.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      row.scrollLeft += e.deltaY;
    }
  }, { passive: false });
  window.addEventListener('resize', updateContinueScrollArrows);

  function renderHome() {
    renderContinueWatching();
    renderFolderGrid();
    setTimeout(updateContinueScrollArrows, 60);
  }

  function renderContinueWatching() {
    const section = $('continue-section');
    const row = $('continue-row');
    const items = (state.library.continueWatching || []).filter((i) => {
      if (!state.searchQuery) return true;
      const q = state.searchQuery.toLowerCase();
      return (i.title || '').toLowerCase().includes(q) || (i.folderName || '').toLowerCase().includes(q);
    });

    if (items.length === 0) {
      section.classList.add('hidden');
      row.innerHTML = '';
      return;
    }

    section.classList.remove('hidden');
    row.innerHTML = items.map((item) => {
      const pct = item.duration > 0 ? Math.min(100, Math.max(2, (item.position / item.duration) * 100)) : 5;
      const thumbHtml = item.thumbPath
        ? `<img src="${toFileUrl(item.thumbPath)}" alt="" loading="lazy" />`
        : '';
      const timeText = item.duration > 0
        ? `${formatTime(item.position)} / ${formatTime(item.duration)}`
        : formatTime(item.position);

      return `
        <div class="cw-card" data-cw-path="${escapeHtml(item.videoPath)}">
          <div class="cw-thumb-box">
            ${thumbHtml}
            <div class="cw-play-badge">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
            </div>
            <button class="cw-remove-btn" data-cw-remove="${escapeHtml(item.videoPath)}" title="Remove from Continue Watching">&times;</button>
            <div class="cw-progress-track">
              <div class="cw-progress-fill" data-pct="${pct.toFixed(1)}"></div>
            </div>
          </div>
          <div class="cw-meta">
            <div class="cw-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
            <div class="cw-sub">
              <span>${escapeHtml(item.folderName || 'Video')}</span>
              <span class="cw-time-badge">${timeText}</span>
            </div>
          </div>
        </div>
      `;
    }).join('');

    row.querySelectorAll('.cw-progress-fill[data-pct]').forEach((el) => {
      el.style.width = `${el.getAttribute('data-pct')}%`;
    });

    row.querySelectorAll('.cw-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        const rmBtn = e.target.closest('[data-cw-remove]');
        if (rmBtn) {
          e.stopPropagation();
          const vp = rmBtn.getAttribute('data-cw-remove');
          window.ottPlay.removeContinueWatching(vp).then((lib) => {
            state.library = lib;
            renderHome();
          });
          return;
        }
        const vp = card.getAttribute('data-cw-path');
        const cwItem = (state.library.continueWatching || []).find((x) => x.videoPath === vp);
        if (cwItem) {
          openContinueWatchingItem(cwItem);
        }
      });
    });
  }

  function renderFolderGrid() {
    const grid = $('library-grid');
    const empty = $('empty-library');
    const folders = (state.library.folders || []).filter((f) => {
      if (!state.searchQuery) return true;
      const q = state.searchQuery.toLowerCase();
      return (f.name || '').toLowerCase().includes(q) || (f.path || '').toLowerCase().includes(q);
    });

    $('library-count').textContent = `${folders.length} ${folders.length === 1 ? 'folder' : 'folders'}`;

    if ((state.library.folders || []).length === 0) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }

    empty.classList.add('hidden');
    grid.innerHTML = folders.map((folder) => {
      const thumbHtml = folder.thumbPath
        ? `<img src="${toFileUrl(folder.thumbPath)}" alt="" loading="lazy" />`
        : `<svg class="folder-placeholder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
             <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>
           </svg>`;
      const countText = folder.exists
        ? `${folder.count} ${folder.count === 1 ? 'Video' : 'Videos'}`
        : 'Folder Missing';

      return `
        <div class="folder-card" data-folder-id="${escapeHtml(folder.id)}">
          <div class="folder-thumb-box">
            ${thumbHtml}
            <span class="folder-count-pill">${countText}</span>
            <div class="folder-hover-play">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
            </div>
            <button class="folder-remove-btn" data-remove-folder="${escapeHtml(folder.id)}" title="Remove Folder from Library">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M3 6h18M8 6V4h8v2m-1 0v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V6h10z" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
          </div>
          <div class="folder-info">
            <div class="folder-title" title="${escapeHtml(folder.name)}">${escapeHtml(folder.name)}</div>
            <div class="folder-path" title="${escapeHtml(folder.path)}">${escapeHtml(folder.path)}</div>
          </div>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('.folder-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        const rmBtn = e.target.closest('[data-remove-folder]');
        if (rmBtn) {
          e.stopPropagation();
          const fid = rmBtn.getAttribute('data-remove-folder');
          const folder = (state.library.folders || []).find((f) => f.id === fid);
          if (folder) {
            openRemoveFolderModal(folder);
          }
          return;
        }
        const fid = card.getAttribute('data-folder-id');
        const folder = (state.library.folders || []).find((f) => f.id === fid);
        if (folder && folder.videos && folder.videos.length > 0) {
          openFolderInPlayer(folder, 0);
        }
      });
    });
  }

  async function handleAddFolder() {
    const res = await window.ottPlay.addFolder();
    if (res && !res.canceled && res.library) {
      state.library = res.library;
      renderHome();
    }
  }

  $('btn-add-folder').addEventListener('click', handleAddFolder);
  $('btn-empty-add').addEventListener('click', handleAddFolder);

  $('btn-refresh-lib').addEventListener('click', async () => {
    if (state.isRefreshing) return;
    state.isRefreshing = true;
    const btn = $('btn-refresh-lib');
    const labelEl = btn.querySelector('span');
    btn.classList.add('is-refreshing');
    if (labelEl) labelEl.textContent = 'Refreshing...';
    const startedAt = Date.now();
    const minSpin = () => {
      const wait = Math.max(0, 680 - (Date.now() - startedAt));
      return wait > 0 ? new Promise((r) => setTimeout(r, wait)) : Promise.resolve();
    };

    try {
      if (state.homeTab === 'all-videos') {
        state.library = await window.ottPlay.refreshLibrary();
        await Promise.all([startAutoLaptopScan(true, true), minSpin()]);
      } else {
        const [lib] = await Promise.all([window.ottPlay.refreshLibrary(), minSpin()]);
        state.library = lib;
        if (lib.pcScanCache) state.pcScanCache = lib.pcScanCache;
        renderHome();
        showHomeToast('Library refreshed');
      }
    } finally {
      btn.classList.remove('is-refreshing');
      if (labelEl) labelEl.textContent = 'Refresh';
      state.isRefreshing = false;
    }
  });

  let searchDebounceTimer = null;
  $('library-search').addEventListener('input', (e) => {
    const val = e.target.value || '';
    state.searchQuery = val;
    if (state.homeTab === 'all-videos') state.searchQueryAllVideos = val;
    else state.searchQueryLibrary = val;
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      if (state.homeTab === 'all-videos') {
        renderAllVideos();
      } else {
        renderHome();
      }
    }, 140);
  });

  // ================= SWITCHING BETWEEN HOME & PLAYER =================
  // First-Run PC Scan Consent Modal handlers (H6)
  function closeScanConsentModal() {
    const m = $('scan-consent-modal');
    if (m) m.classList.add('hidden');
  }
  if ($('btn-close-scan-consent')) $('btn-close-scan-consent').addEventListener('click', closeScanConsentModal);
  if ($('btn-scan-consent-skip')) {
    $('btn-scan-consent-skip').addEventListener('click', async () => {
      closeScanConsentModal();
      showHomeToast('Auto-scan skipped. You can add folders anytime or use Scan Settings.');
    });
  }
  if ($('btn-scan-consent-allow')) {
    $('btn-scan-consent-allow').addEventListener('click', async () => {
      const includeAppData = $('consent-include-appdata') ? Boolean($('consent-include-appdata').checked) : false;
      closeScanConsentModal();
      try {
        state.library.settings = await window.ottPlay.updateSettings({
          scanConsentGiven: true,
          includeAppData
        });
        startAutoLaptopScan(true, true);
      } catch {
        showHomeToast('Could not start local scan');
      }
    });
  }

  function closeAllModals() {
    ['settings-modal', 'rename-modal', 'trash-modal', 'remove-folder-modal', 'hidden-folders-modal', 'pc-scan-modal', 'scan-consent-modal', 'shortcuts-modal'].forEach((id) => {
      const el = $(id);
      if (el) el.classList.add('hidden');
    });
  }

  function enterPlayerMode() {
    if (state.mode !== 'player') {
      state.returnHomeTab = state.homeTab || 'library';
    }
    closeAllModals();
    state.mode = 'player';
    document.body.classList.remove('mode-home');
    document.body.classList.add('mode-player');
    $('home-view').classList.add('hidden');
    $('player-view').classList.remove('hidden');
    closeAllPopups();
    setDrawerOpen(false);
    applyVideoBrightness(state.brightnessPct, false);
    wakeHud();
  }

  async function exitPlayerMode() {
    clearTimeout(state.hudTimer);
    clearTimeout(state.brightHudTimer);
    clearTimeout(state.previewDebounce);
    state.previewDebounce = null;
    $('brightness-hud').classList.add('hidden');
    document.body.classList.remove('hud-hidden', 'mode-player', 'mode-pip');
    document.body.classList.add('mode-home');
    $('player-view').classList.add('hidden');
    $('pip-overlay').classList.add('hidden');
    $('home-view').classList.remove('hidden');
    closeAllPopups();
    setDrawerOpen(false);
    cancelSleepTimer(true);
    state.mode = 'home';
    state.eofReached = false;
    cancelUpNextCountdown();
    state.rotate = 0;
    state.abLoopA = null;
    state.abLoopB = null;
    state.prewarmedFor = null;
    seekPreviewImg.classList.add('hidden');
    updateAbLoopUI();
    window.ottPlay.cancelPreviews();
    // Reset video-only brightness when returning to Home
    state.brightnessPct = 100;
    const dimEl = $('video-dim-layer');
    if (dimEl) dimEl.style.opacity = '0';
    updateBrightnessUI();

    const targetTab = state.returnHomeTab || 'library';
    switchHomeTab(targetTab);

    try {
      const lib = await window.ottPlay.stopPlayback();
      if (lib) {
        state.library = lib;
        if (lib.pcScanCache) state.pcScanCache = lib.pcScanCache;
      }
      if (state.mode === 'home') {
        if (state.homeTab === 'all-videos') renderAllVideos();
        else renderHome();
      }
    } catch (err) {
      console.error('stopPlayback failed:', err);
    }
  }

  function openFolderInPlayer(folder, startIndex = 0, explicitStartSeconds = undefined) {
    state.activeFolder = folder;
    state.playlist = folder.videos || [];
    if (state.playlist.length === 0) return;

    enterPlayerMode();
    playEpisodeAtIndex(startIndex, explicitStartSeconds);
  }

  function openContinueWatchingItem(cwItem) {
    const folder = (state.library.folders || []).find(
      (f) => f.id === cwItem.folderId || (f.videos && f.videos.some((v) => v.path === cwItem.videoPath))
    );

    if (folder) {
      const idx = folder.videos.findIndex((v) => v.path === cwItem.videoPath);
      openFolderInPlayer(folder, idx >= 0 ? idx : 0, cwItem.position);
    } else {
      const virtualFolder = {
        id: cwItem.folderId || 'single',
        name: cwItem.folderName || 'Video',
        videos: [{
          path: cwItem.videoPath,
          title: cwItem.title,
          episodeLabel: cwItem.episodeLabel || '',
          thumbPath: cwItem.thumbPath,
          duration: cwItem.duration || 0
        }]
      };
      openFolderInPlayer(virtualFolder, 0, cwItem.position);
    }
  }

  let transitionResetTimer = null;
  async function playEpisodeAtIndex(index, explicitStartSeconds = undefined) {
    if (index < 0 || index >= state.playlist.length) return;
    if (state.isTransitioning) return;
    state.isTransitioning = true;
    clearTimeout(transitionResetTimer);
    transitionResetTimer = setTimeout(() => { state.isTransitioning = false; }, 6000);
    try {
      state.currentIndex = index;
      const video = state.playlist[index];
      state.currentVideo = video;
      state.timePos = explicitStartSeconds || 0;
      state.duration = video.duration || 0;
      state.eofReached = false;
      state.paused = false;
      state.rotate = 0;
      state.abLoopA = null;
      state.abLoopB = null;
      state.prewarmedFor = null;
      clearTimeout(state.previewDebounce);
      state.previewDebounce = null;
      seekPreviewImg.classList.add('hidden');
      cancelUpNextCountdown();
      updateAbLoopUI();
      updateRotateUI();
      updatePlayPauseUI();
      window.ottPlay.cancelPreviews();
      state.tracks = [];
      state.aid = null;
      state.sid = null;

      if (video.season !== null && video.season !== undefined) {
        state.selectedSeason = String(video.season);
      } else {
        state.selectedSeason = 'all';
      }

      // Re-sync Auto-Next & Loop visual state from saved setting on episode switch
      if (state.library.settings) {
        $('btn-auto-next').classList.toggle('active', Boolean(state.library.settings.autoNext));
      }
      updateLoopUI();
      updateSleepUI();
      updateSpeedButtonUI();
      updateSubScaleUI();
      updateVolumeUI();
      updateBrightnessUI();
      updateTrackBadges();
      updatePlayerHeader();
      updatePrevNextButtons();
      updateSeekBarUI();
      renderEpisodesDrawer();

      const useLoopFile = state.loopMode === 'one' && state.sleep.mode !== 'eof';
      await window.ottPlay.playVideo({
        videoPath: video.path,
        folderId: state.activeFolder ? state.activeFolder.id : '',
        folderName: state.activeFolder ? state.activeFolder.name : '',
        title: video.title,
        episodeLabel: video.episodeLabel || '',
        thumbPath: video.thumbPath || null,
        duration: video.duration || 0,
        startSeconds: explicitStartSeconds,
        speed: state.speed,
        loopFile: useLoopFile
      });

      // Apply current screen mode to newly loaded video
      window.ottPlay.setScreenMode({
        display: state.screenDisplay,
        aspect: state.screenAspect
      }).catch(() => {});
    } catch (err) {
      showActionHud('Failed to load video');
      console.error('playEpisodeAtIndex error:', err);
    } finally {
      clearTimeout(transitionResetTimer);
      transitionResetTimer = null;
      state.isTransitioning = false;
    }
  }

  // ================= PLAYER UI & HUD =================
  function isSeriesPlaylist() {
    if (state.activeFolder && typeof state.activeFolder.isSeries === 'boolean') {
      return state.activeFolder.isSeries;
    }
    return state.playlist.some((v) => v.episode !== null && v.episode !== undefined || v.season !== null && v.season !== undefined);
  }

  function updatePlaylistLabels() {
    const isSeries = isSeriesPlaylist();
    const tabText = isSeries ? 'EPISODES' : 'PLAYLIST';
    $('drawer-tab-label').textContent = tabText;
    $('btn-episodes-label').textContent = tabText;
    $('btn-episodes').title = isSeries ? 'Episodes (Ctrl+L)' : 'Playlist (Ctrl+L)';
    $('btn-top-episodes').title = isSeries ? 'Episodes List (Ctrl+L)' : 'Playlist (Ctrl+L)';
  }

  function updatePlayerHeader() {
    const v = state.currentVideo;
    if (!v) return;
    const folderPrefix = state.activeFolder && state.playlist.length > 1
      ? `${state.activeFolder.name} — `
      : '';
    const fullTitle = `${folderPrefix}${v.title}`;
    $('player-title').textContent = fullTitle;
    $('player-title').title = fullTitle;
    $('pip-title').textContent = v.title;
    $('pip-title').title = v.title;
    updatePlaylistLabels();

    // Audio & Subtitle language badges
    const audioTracks = state.tracks.filter((t) => t.type === 'audio');
    const subTracks = state.tracks.filter((t) => t.type === 'sub');
    const audioLangs = [...new Set(audioTracks.map((t) => langName(t.lang) || t.title || `Track ${t.id}`).filter(Boolean))];
    const subCount = subTracks.length;

    const parts = [];
    if (v.episodeLabel) {
      parts.push(`<span class="meta-ep">${escapeHtml(v.episodeLabel)}</span>`);
    } else if (state.playlist.length > 1) {
      parts.push(`<span class="meta-ep">${state.currentIndex + 1} / ${state.playlist.length}</span>`);
    }
    if (audioLangs.length > 0) {
      parts.push(`<span class="meta-langs">${escapeHtml(audioLangs.join(', '))}</span>`);
    }
    if (subCount > 0) {
      parts.push(`<span>${subCount} Sub${subCount > 1 ? 's' : ''}</span>`);
    }

    $('player-meta').innerHTML = parts.join('<span class="meta-dot">&bull;</span>');
  }

  function updatePrevNextButtons() {
    const hasPrev = state.currentIndex > 0;
    const hasNext = state.currentIndex >= 0 && state.currentIndex < state.playlist.length - 1;
    $('btn-prev-ep').disabled = !hasPrev;
    $('btn-next-ep').disabled = !hasNext;
    $('pip-prev-btn').disabled = !hasPrev;
    $('pip-next-btn').disabled = !hasNext;
  }

  function updatePlayPauseUI() {
    const paused = state.paused;
    $('icon-play').classList.toggle('hidden', !paused);
    $('icon-pause').classList.toggle('hidden', paused);
    $('pip-icon-play').classList.toggle('hidden', !paused);
    $('pip-icon-pause').classList.toggle('hidden', paused);
    $('pip-overlay').classList.toggle('pip-paused', paused);
    $('center-play-btn').classList.toggle('hidden', !paused || state.isPip);
    if (paused) {
      showHud();
    } else {
      scheduleHudHide();
    }
  }

  function updateVolumeUI() {
    const vol = state.mute ? 0 : Math.min(200, Math.max(0, state.volume));
    const slider = $('volume-slider');
    slider.value = String(vol);
    const pct = (vol / 200) * 100;
    const isBoost = !state.mute && vol > 100;
    if (isBoost) {
      slider.style.background = `linear-gradient(to right, #ff8c00 0%, #ff8c00 50%, #ff5a1f 50%, #ff5a1f ${pct.toFixed(1)}%, rgba(255, 255, 255, 0.2) ${pct.toFixed(1)}%, rgba(255, 255, 255, 0.2) 100%)`;
    } else {
      updateSliderFill(slider, vol, 0, 200);
    }
    const tip = $('volume-tooltip');
    if (tip) {
      tip.textContent = state.mute ? 'Muted' : (isBoost ? `${Math.round(vol)}% (Boost)` : `${Math.round(vol)}%`);
    }
    const muted = state.mute || state.volume === 0;
    $('icon-vol-high').classList.toggle('hidden', muted);
    $('icon-vol-muted').classList.toggle('hidden', !muted);
  }

  function showVolumeTooltip(tempMs = 0) {
    const tip = $('volume-tooltip');
    if (!tip) return;
    const vol = state.mute ? 0 : Math.min(200, Math.max(0, state.volume));
    tip.textContent = state.mute ? 'Muted' : (vol > 100 ? `${Math.round(vol)}% (Boost)` : `${Math.round(vol)}%`);
    tip.classList.remove('hidden');
    clearTimeout(state.volTooltipTimer);
    if (tempMs > 0) {
      state.volTooltipTimer = setTimeout(() => {
        tip.classList.add('hidden');
      }, tempMs);
    }
  }

  function showVolumeHud() {
    const hud = $('volume-hud');
    const val = state.mute ? 0 : Math.min(200, Math.max(0, state.volume));
    const isBoost = !state.mute && val > 100;
    hud.classList.toggle('vol-boost', isBoost);
    $('volume-hud-pct').textContent = state.mute ? 'Muted' : (isBoost ? `${val}%+` : `${val}%`);
    $('volume-hud-fill').style.height = `${Math.min(100, (val / 200) * 100)}%`;
    hud.classList.remove('hidden');
    clearTimeout(state.volHudTimer);
    state.volHudTimer = setTimeout(() => {
      hud.classList.add('hidden');
    }, 1350);
  }

  function updateRotateUI() {
    const badge = $('screen-rotate-val');
    if (badge) badge.textContent = `${state.rotate}°`;
    const row = $('rotate-mode-row');
    if (row) {
      row.querySelectorAll('[data-rotate]').forEach((b) => {
        b.classList.toggle('active', Number(b.getAttribute('data-rotate')) === state.rotate);
      });
    }
  }

  function setVideoRotate(deg, showToast = true) {
    const norm = ((Math.round(Number(deg) || 0) % 360) + 360) % 360;
    state.rotate = norm;
    window.ottPlay.setRotate(norm);
    updateRotateUI();
    if (showToast) showActionHud(`Rotated ${norm}°`);
  }

  function updateDialogueBoostUI() {
    const btn = $('btn-dialogue-boost');
    const chip = $('dialogue-boost-state');
    if (btn) btn.classList.toggle('active', state.dialogueNormalizer);
    if (chip) chip.textContent = state.dialogueNormalizer ? 'ON' : 'OFF';
  }

  function updateAbLoopUI() {
    const marker = $('ab-loop-marker');
    const badge = $('ab-loop-badge');
    const dur = state.duration || 0;
    if (badge) {
      if (state.abLoopA !== null && state.abLoopB !== null) {
        badge.textContent = `A–B ${formatTime(state.abLoopA)}–${formatTime(state.abLoopB)}`;
        badge.classList.remove('hidden');
      } else if (state.abLoopA !== null) {
        badge.textContent = `A: ${formatTime(state.abLoopA)}`;
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }
    if (marker) {
      if (dur > 0 && state.abLoopA !== null && state.abLoopB !== null && state.abLoopB > state.abLoopA) {
        marker.style.left = `${(state.abLoopA / dur) * 100}%`;
        marker.style.width = `${Math.max(0.5, ((state.abLoopB - state.abLoopA) / dur) * 100)}%`;
        marker.classList.remove('hidden');
      } else {
        marker.classList.add('hidden');
      }
    }
  }

  function cycleAbLoop() {
    if (state.abLoopA === null) {
      state.abLoopA = state.timePos;
      state.abLoopB = null;
      window.ottPlay.setAbLoop(state.abLoopA, null);
      showActionHud(`Loop A: ${formatTime(state.abLoopA)}`);
    } else if (state.abLoopB === null) {
      if (state.timePos <= state.abLoopA + 0.5) {
        showActionHud('Loop B must be after A');
        return;
      }
      state.abLoopB = state.timePos;
      window.ottPlay.setAbLoop(state.abLoopA, state.abLoopB);
      showActionHud(`A–B Loop: ${formatTime(state.abLoopA)} → ${formatTime(state.abLoopB)}`);
    } else {
      state.abLoopA = null;
      state.abLoopB = null;
      window.ottPlay.setAbLoop(null, null);
      showActionHud('A–B Loop Off');
    }
    updateAbLoopUI();
  }

  function updateSkipIntroVisibility() {
    const btn = $('btn-skip-intro');
    if (!btn) return;
    const skipSec = (state.library.settings && state.library.settings.skipIntroSeconds) || 85;
    btn.textContent = `Skip +${skipSec}s`;
    const show = state.mode === 'player' && !state.isPip && state.duration > 180 && state.timePos <= 240;
    btn.classList.toggle('hidden', !show);
  }

  function cancelUpNextCountdown() {
    if (state.upNextTimer) {
      clearInterval(state.upNextTimer);
      state.upNextTimer = null;
    }
    const card = $('up-next-card');
    if (card) card.classList.add('hidden');
  }

  function startUpNextCountdown(nextIdx) {
    cancelUpNextCountdown();
    const delaySec = state.library.settings && typeof state.library.settings.autoNextDelay === 'number'
      ? state.library.settings.autoNextDelay
      : 8;
    if (delaySec <= 0) {
      playEpisodeAtIndex(nextIdx, 0);
      return;
    }
    const nextVid = state.playlist[nextIdx];
    if (!nextVid) return;

    state.upNextIndex = nextIdx;
    state.upNextRemaining = delaySec;
    $('up-next-title').textContent = nextVid.title || nextVid.rawName || 'Next Episode';
    $('up-next-sec').textContent = String(delaySec);
    $('up-next-bar-fill').style.width = '100%';
    const img = $('up-next-img');
    if (nextVid.thumbPath) {
      img.src = toFileUrl(nextVid.thumbPath);
      img.classList.remove('hidden');
    } else {
      img.classList.add('hidden');
    }
    $('up-next-card').classList.remove('hidden');

    const startedAt = Date.now();
    state.upNextTimer = setInterval(() => {
      const elapsed = (Date.now() - startedAt) / 1000;
      const left = Math.max(0, delaySec - elapsed);
      $('up-next-sec').textContent = String(Math.ceil(left));
      $('up-next-bar-fill').style.width = `${(left / delaySec) * 100}%`;
      if (left <= 0) {
        cancelUpNextCountdown();
        playEpisodeAtIndex(nextIdx, 0);
      }
    }, 120);
  }

  function showActionHud(label) {
    const hud = $('action-hud');
    hud.textContent = label;
    hud.classList.remove('hidden');
    clearTimeout(state.actionHudTimer);
    state.actionHudTimer = setTimeout(() => {
      hud.classList.add('hidden');
    }, 850);
  }

  function updateSeekBarUI() {
    const dur = state.duration || 0;
    const pos = Math.min(dur || state.timePos, Math.max(0, state.timePos));
    const pct = dur > 0 ? Math.min(100, Math.max(0, (pos / dur) * 100)) : 0;

    $('time-current').textContent = formatTime(pos);
    if (state.showRemainingTime && dur > 0) {
      const rem = Math.max(0, dur - pos);
      $('time-total').textContent = `-${formatTime(rem)}`;
    } else {
      $('time-total').textContent = formatTime(dur);
    }
    $('seek-fill').style.width = `${pct}%`;
    $('seek-thumb').style.left = `${pct}%`;
    const sb = $('seek-bar');
    if (sb) {
      sb.setAttribute('aria-valuemax', String(Math.round(dur)));
      sb.setAttribute('aria-valuenow', String(Math.round(pos)));
      sb.setAttribute('aria-valuetext', `${formatTime(pos)} of ${formatTime(dur)}`);
    }
  }

  $('time-total').addEventListener('click', (e) => {
    e.stopPropagation();
    state.showRemainingTime = !state.showRemainingTime;
    window.ottPlay.updateSettings({ showRemainingTime: state.showRemainingTime });
    updateSeekBarUI();
    wakeHud();
  });

  function showHud() {
    document.body.classList.remove('hud-hidden');
  }

  function scheduleHudHide() {
    clearTimeout(state.hudTimer);
    if (state.mode !== 'player' || state.isPip) return;
    if (state.paused || state.drawerOpen || state.activePopup || state.pointerOverControls || state.isSeeking) {
      return;
    }
    state.hudTimer = setTimeout(() => {
      if (!state.paused && !state.drawerOpen && !state.activePopup && !state.pointerOverControls && !state.isSeeking) {
        document.body.classList.add('hud-hidden');
      }
    }, 3000);
  }

  function wakeHud() {
    showHud();
    scheduleHudHide();
  }

  ['player-top-bar', 'player-bottom-wrap'].forEach((cls) => {
    const el = document.querySelector(`.${cls}`);
    el.addEventListener('mouseenter', () => {
      state.pointerOverControls = true;
      showHud();
      clearTimeout(state.hudTimer);
    });
    el.addEventListener('mouseleave', () => {
      state.pointerOverControls = false;
      scheduleHudHide();
    });
  });

  $('player-view').addEventListener('mousemove', wakeHud);

  // Click / Double-click / Wheel on Video Surface
  let clickTimer = null;
  $('video-hit-area').addEventListener('click', () => {
    // Suppress accidental Play/Pause toggle right after dragging the window
    if (Date.now() - lastDragEndedAt < 240) return;
    if (state.activePopup) {
      closeAllPopups();
      return;
    }
    if (state.drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      window.ottPlay.togglePause();
    }, 190);
  });

  $('video-hit-area').addEventListener('dblclick', () => {
    if (Date.now() - lastDragEndedAt < 240) return;
    clearTimeout(clickTimer);
    window.ottPlay.toggleFullscreen();
  });

  $('video-hit-area').addEventListener('wheel', (e) => {
    if (state.mode !== 'player' || state.isPip) return;
    if (e.target && e.target.closest('.episodes-drawer, .ott-popup, .player-bottom-wrap, .player-top-bar')) return;
    e.preventDefault();
    const rect = $('video-hit-area').getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    // Left 20% = video-only brightness (10%..150%), Right 80% = Volume (0%..200% boost!)
    const isBrightnessZone = offsetX < rect.width * 0.20;
    const step = e.deltaY < 0 ? 5 : -5;

    if (isBrightnessZone) {
      applyVideoBrightness(state.brightnessPct + step, true);
    } else {
      const nextVol = Math.max(0, Math.min(200, (state.mute ? 0 : state.volume) + step));
      if (state.mute && step > 0) {
        state.mute = false;
        window.ottPlay.toggleMute();
      }
      state.volume = nextVol;
      window.ottPlay.setVolume(nextVol);
      updateVolumeUI();
      showVolumeHud();
    }
  }, { passive: false });

  // ================= SEEK BAR SCRUBBING & HOVER PREVIEW THUMBNAILS =================
  const seekBar = $('seek-bar');
  const seekPreview = $('seek-preview');
  const seekPreviewImg = $('seek-preview-img');
  const seekPreviewTime = $('seek-preview-time');

  function getSeekTargetFromEvent(e) {
    const rect = seekBar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    return { ratio, seconds: ratio * (state.duration || 0), width: rect.width };
  }

  let previewReqSeq = 0;
  function requestHoverPreview(seconds) {
    if (!state.currentVideo || !state.currentVideo.path) return;
    const targetPath = state.currentVideo.path;
    const dur = state.duration || 0;
    const seq = ++previewReqSeq;
    clearTimeout(state.previewDebounce);
    state.previewDebounce = setTimeout(async () => {
      try {
        const res = await window.ottPlay.requestPreview(targetPath, seconds, dur);
        if (seq !== previewReqSeq) return;
        if (res && res.ok && res.previewPath && state.currentVideo && state.currentVideo.path === targetPath) {
          seekPreviewImg.src = toFileUrl(res.previewPath);
          seekPreviewImg.classList.remove('hidden');
        }
      } catch {}
    }, 30);
  }

  seekBar.addEventListener('keydown', (e) => {
    if (!state.duration) return;
    if (e.code === 'ArrowLeft') { e.preventDefault(); window.ottPlay.seekRelative(-5); wakeHud(); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); window.ottPlay.seekRelative(5); wakeHud(); }
    else if (e.code === 'Home') { e.preventDefault(); window.ottPlay.seekAbsolute(0); wakeHud(); }
    else if (e.code === 'End') { e.preventDefault(); window.ottPlay.seekAbsolute(Math.max(0, state.duration - 1)); wakeHud(); }
  });

  seekBar.addEventListener('mousemove', (e) => {
    if (!state.duration) return;
    const { ratio, seconds, width } = getSeekTargetFromEvent(e);
    seekPreviewTime.textContent = formatTime(seconds);
    const half = 82;
    const clampedPx = Math.max(half, Math.min(width - half, ratio * width));
    seekPreview.style.left = `${clampedPx}px`;
    seekPreview.classList.remove('hidden');
    requestHoverPreview(seconds);
    if (state.isSeeking) {
      state.timePos = seconds;
      updateSeekBarUI();
    }
  });

  seekBar.addEventListener('mouseleave', () => {
    if (!state.isSeeking) {
      clearTimeout(state.previewDebounce);
      seekPreview.classList.add('hidden');
    }
  });

  seekBar.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !state.duration) return;
    state.isSeeking = true;
    seekBar.classList.add('dragging');
    const { seconds } = getSeekTargetFromEvent(e);
    state.timePos = seconds;
    updateSeekBarUI();
    window.ottPlay.seekAbsolute(seconds);
  });

  window.addEventListener('mousemove', (e) => {
    if (!state.isSeeking) return;
    const { ratio, seconds, width } = getSeekTargetFromEvent(e);
    state.timePos = seconds;
    seekPreviewTime.textContent = formatTime(seconds);
    const half = 82;
    seekPreview.style.left = `${Math.max(half, Math.min(width - half, ratio * width))}px`;
    updateSeekBarUI();
  });

  window.addEventListener('mouseup', (e) => {
    if (!state.isSeeking) return;
    state.isSeeking = false;
    seekBar.classList.remove('dragging');
    seekPreview.classList.add('hidden');
    const { seconds } = getSeekTargetFromEvent(e);
    state.timePos = seconds;
    window.ottPlay.seekAbsolute(seconds);
    scheduleHudHide();
  });

  // ================= PLAYER BUTTONS =================
  $('btn-back').addEventListener('click', exitPlayerMode);
  $('center-play-btn').addEventListener('click', () => window.ottPlay.togglePause());
  $('btn-play-pause').addEventListener('click', () => window.ottPlay.togglePause());
  $('btn-rew-10').addEventListener('click', () => {
    window.ottPlay.seekRelative(-10);
    showActionHud('-10s');
  });
  $('btn-fwd-10').addEventListener('click', () => {
    window.ottPlay.seekRelative(10);
    showActionHud('+10s');
  });
  $('btn-mute').addEventListener('click', () => {
    window.ottPlay.toggleMute();
  });
  $('volume-slider').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    if (state.mute && val > 0) {
      window.ottPlay.toggleMute();
    }
    state.volume = val;
    window.ottPlay.setVolume(val);
    updateVolumeUI();
    showVolumeTooltip(0);
  });
  $('volume-slider').addEventListener('mouseenter', () => showVolumeTooltip(0));
  $('volume-slider').addEventListener('mouseleave', () => {
    clearTimeout(state.volTooltipTimer);
    $('volume-tooltip').classList.add('hidden');
  });
  $('volume-slider').addEventListener('mouseup', () => showVolumeTooltip(800));

  $('btn-prev-ep').addEventListener('click', () => {
    if (state.currentIndex > 0) playEpisodeAtIndex(state.currentIndex - 1, 0);
  });
  $('btn-next-ep').addEventListener('click', () => {
    if (state.currentIndex < state.playlist.length - 1) playEpisodeAtIndex(state.currentIndex + 1, 0);
  });

  $('btn-auto-next').addEventListener('click', async () => {
    const nextVal = !$('btn-auto-next').classList.contains('active');
    $('btn-auto-next').classList.toggle('active', nextVal);
    state.library.settings = await window.ottPlay.updateSettings({ autoNext: nextVal });
  });

  // ================= LOOP (Off -> Loop One -> Loop All) =================
  function syncLoopFileToMpv() {
    // Sleep Timer "End of Video" strictly overrides Loop One so EOF actually fires!
    const useLoopFile = state.loopMode === 'one' && state.sleep.mode !== 'eof';
    window.ottPlay.setLoopFile(useLoopFile).catch(() => {});
  }

  function updateLoopUI() {
    const btn = $('btn-loop');
    const badge = $('loop-badge');
    if (!btn || !badge) return;
    btn.classList.toggle('loop-active', state.loopMode !== 'off');
    if (state.loopMode === 'one') {
      badge.textContent = '1';
      badge.classList.remove('hidden');
      btn.title = 'Loop: Current Video (L)';
    } else if (state.loopMode === 'all') {
      badge.textContent = 'A';
      badge.classList.remove('hidden');
      btn.title = 'Loop: Playlist (L)';
    } else {
      badge.classList.add('hidden');
      btn.title = 'Loop: Off (L)';
    }
  }

  async function cycleLoopMode() {
    const order = ['off', 'one', 'all'];
    const next = order[(order.indexOf(state.loopMode) + 1) % order.length];
    state.loopMode = next;
    updateLoopUI();
    syncLoopFileToMpv();
    state.library.settings = await window.ottPlay.updateSettings({ loopMode: next });
    const label = next === 'one' ? 'Loop: Current Video' : next === 'all' ? 'Loop: Playlist' : 'Loop: Off';
    showActionHud(label);
  }

  $('btn-loop').addEventListener('click', cycleLoopMode);

  // ================= SLEEP TIMER =================
  function formatSleepRemaining(sec) {
    const s = Math.max(0, Math.ceil(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function updateSleepUI() {
    const btn = $('btn-sleep-timer');
    const badge = $('sleep-badge');
    const banner = $('sleep-active-banner');
    const bannerText = $('sleep-active-text');
    if (!btn || !badge || !banner || !bannerText) return;

    const active = state.sleep.mode !== 'off';
    btn.classList.toggle('sleep-active', active);
    if (!active) {
      badge.classList.add('hidden');
      badge.textContent = '';
      banner.classList.add('hidden');
      btn.title = 'Sleep Timer (Alt+T)';
    } else if (state.sleep.mode === 'eof') {
      badge.textContent = 'EOF';
      badge.classList.remove('hidden');
      bannerText.textContent = 'Ends at End of Video';
      banner.classList.remove('hidden');
      btn.title = 'Sleep Timer: End of Video (Alt+T)';
    } else {
      const leftSec = Math.max(0, (state.sleep.endAt - Date.now()) / 1000);
      const formatted = formatSleepRemaining(leftSec);
      badge.textContent = formatted;
      badge.classList.remove('hidden');
      bannerText.textContent = `Sleeping in ${formatted}`;
      banner.classList.remove('hidden');
      btn.title = `Sleep Timer: ${formatted} left (Alt+T)`;
    }

    document.querySelectorAll('[data-sleep-preset]').forEach((el) => {
      const p = el.getAttribute('data-sleep-preset');
      const isMatch = (state.sleep.mode === 'off' && p === 'off') ||
        (state.sleep.mode === 'eof' && p === 'eof') ||
        (state.sleep.mode === 'timer' && p === state.sleep.activePreset);
      el.classList.toggle('active', isMatch);
    });
  }

  function restoreFadedVolume() {
    if (state.sleep.savedVolBeforeFade !== null) {
      const orig = state.sleep.savedVolBeforeFade;
      state.sleep.savedVolBeforeFade = null;
      state.sleep.isFading = false;
      state.volume = orig;
      window.ottPlay.setVolumeTransient(orig, false).catch(() => {});
      updateVolumeUI();
    } else if (state.sleep.isFading) {
      state.sleep.isFading = false;
      window.ottPlay.setVolumeTransient(state.volume, false).catch(() => {});
    }
  }

  function cancelSleepTimer(restoreVol = true) {
    if (state.sleep.timerId) {
      clearInterval(state.sleep.timerId);
      state.sleep.timerId = null;
    }
    state.sleep.mode = 'off';
    state.sleep.activePreset = 'off';
    state.sleep.endAt = 0;
    state.sleep.warned30s = false;
    if (restoreVol) restoreFadedVolume();
    syncLoopFileToMpv();
    updateSleepUI();
  }

  async function executeSleepAction() {
    const action = state.sleep.action || 'pause';
    const origVol = state.sleep.savedVolBeforeFade;
    if (state.sleep.timerId) {
      clearInterval(state.sleep.timerId);
      state.sleep.timerId = null;
    }
    state.sleep.mode = 'off';
    state.sleep.activePreset = 'off';
    state.sleep.endAt = 0;
    state.sleep.warned30s = false;
    state.sleep.isFading = false;
    state.sleep.savedVolBeforeFade = null;
    syncLoopFileToMpv();
    updateSleepUI();

    if (action === 'quit') {
      if (typeof origVol === 'number') {
        state.volume = origVol;
        await window.ottPlay.setVolumeTransient(origVol, false).catch(() => {});
      } else {
        await window.ottPlay.setVolumeTransient(state.volume, false).catch(() => {});
      }
      await window.ottPlay.forceQuit();
      return;
    }

    if (action === 'home') {
      if (typeof origVol === 'number') {
        state.volume = origVol;
        await window.ottPlay.setVolumeTransient(origVol, false).catch(() => {});
      }
      await exitPlayerMode();
      showHomeToast('Sleep timer ended');
      return;
    }

    // Default: pause video FIRST while suppressVolumePersist keeps faded vol out of disk writes,
    // then restore original volume in MPV and wait for main to clear suppressPersist cleanly!
    await window.ottPlay.setPaused(true).catch(() => {});
    if (typeof origVol === 'number') {
      state.volume = origVol;
      await window.ottPlay.setVolumeTransient(origVol, false).catch(() => {});
      updateVolumeUI();
    } else {
      await window.ottPlay.setVolumeTransient(state.volume, false).catch(() => {});
    }
    showActionHud('Sleep Timer: Paused');
    showHud();
  }

  function startSleepTimerSeconds(seconds, presetKey = 'custom') {
    const durSec = Math.max(1, Number(seconds) || 0);
    cancelSleepTimer(true);
    state.sleep.action = $('sleep-action-select').value || 'pause';
    state.sleep.fadeOut = Boolean($('sleep-fade-check').checked);
    state.sleep.mode = 'timer';
    state.sleep.activePreset = String(presetKey || 'custom');
    state.sleep.endAt = Date.now() + durSec * 1000;
    state.sleep.warned30s = durSec <= 30;
    updateSleepUI();
    syncLoopFileToMpv();
    showActionHud(`Sleep Timer: ${formatSleepRemaining(durSec)}`);

    state.sleep.timerId = setInterval(() => {
      if (state.sleep.mode !== 'timer') return;
      const leftSec = (state.sleep.endAt - Date.now()) / 1000;

      if (leftSec <= 30 && leftSec > 2 && !state.sleep.warned30s) {
        state.sleep.warned30s = true;
        showActionHud('Sleep timer: 30s left');
      }

      if (state.sleep.fadeOut && leftSec <= 10 && leftSec > 0) {
        if (!state.sleep.isFading) {
          state.sleep.isFading = true;
          state.sleep.savedVolBeforeFade = state.volume;
        }
        const ratio = Math.max(0, Math.min(1, leftSec / 10));
        const fadedVol = Math.round((state.sleep.savedVolBeforeFade || 0) * ratio);
        window.ottPlay.setVolumeTransient(fadedVol, true).catch(() => {});
      }

      if (leftSec <= 0) {
        executeSleepAction();
      } else {
        updateSleepUI();
      }
    }, 250);
  }

  function startSleepEof() {
    cancelSleepTimer(true);
    state.sleep.action = $('sleep-action-select').value || 'pause';
    state.sleep.fadeOut = Boolean($('sleep-fade-check').checked);
    state.sleep.mode = 'eof';
    state.sleep.activePreset = 'eof';
    syncLoopFileToMpv();
    updateSleepUI();
    showActionHud('Sleep: End of Video');
  }

  function extendSleepTimer(addSeconds) {
    if (state.sleep.mode !== 'timer') return;
    restoreFadedVolume();
    state.sleep.endAt += addSeconds * 1000;
    if ((state.sleep.endAt - Date.now()) / 1000 > 30) {
      state.sleep.warned30s = false;
    }
    updateSleepUI();
    showActionHud('Sleep Timer +5 min');
  }

  $('btn-sleep-timer').addEventListener('click', () => {
    updateSleepUI();
    togglePopup('popup-sleep', $('btn-sleep-timer'));
  });
  function handleSleepPresetClick(e) {
    const btn = e.target.closest('[data-sleep-preset]');
    if (!btn) return;
    const p = btn.getAttribute('data-sleep-preset');
    if (p === 'off') {
      cancelSleepTimer(true);
      showActionHud('Sleep Timer Off');
    } else if (p === 'eof') {
      startSleepEof();
    } else {
      const mins = parseInt(p, 10);
      if (mins > 0) startSleepTimerSeconds(mins * 60, p);
    }
  }
  $('sleep-presets-top').addEventListener('click', handleSleepPresetClick);
  $('sleep-presets-grid').addEventListener('click', handleSleepPresetClick);
  $('btn-sleep-custom-start').addEventListener('click', () => {
    const mins = parseInt($('sleep-custom-input').value, 10);
    if (!Number.isFinite(mins) || mins < 1 || mins > 480) {
      showActionHud('Enter 1–480 minutes');
      return;
    }
    startSleepTimerSeconds(mins * 60, 'custom');
  });
  $('sleep-custom-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-sleep-custom-start').click();
  });
  $('sleep-action-select').addEventListener('change', (e) => {
    state.sleep.action = e.target.value || 'pause';
  });
  $('sleep-fade-check').addEventListener('change', (e) => {
    state.sleep.fadeOut = Boolean(e.target.checked);
    if (!state.sleep.fadeOut && state.sleep.isFading) {
      restoreFadedVolume();
    }
  });
  $('btn-sleep-plus5').addEventListener('click', () => extendSleepTimer(300));
  $('btn-sleep-cancel').addEventListener('click', () => {
    cancelSleepTimer(true);
    showActionHud('Sleep Timer Canceled');
  });

  $('btn-fullscreen').addEventListener('click', () => window.ottPlay.toggleFullscreen());
  $('btn-pip').addEventListener('click', async () => {
    const ws = await window.ottPlay.togglePip();
    if (ws) applyWindowState(ws);
  });

  // PiP controls
  $('pip-play-btn').addEventListener('click', () => window.ottPlay.togglePause());
  $('pip-prev-btn').addEventListener('click', () => {
    if (state.currentIndex > 0) playEpisodeAtIndex(state.currentIndex - 1, 0);
  });
  $('pip-next-btn').addEventListener('click', () => {
    if (state.currentIndex < state.playlist.length - 1) playEpisodeAtIndex(state.currentIndex + 1, 0);
  });
  $('pip-expand-btn').addEventListener('click', async () => {
    const ws = await window.ottPlay.togglePip();
    if (ws) applyWindowState(ws);
  });
  $('pip-close-btn').addEventListener('click', exitPlayerMode);

  // ================= POPUPS (SPEED, SCREEN, AUDIO, SUBTITLES) =================
  function closeAllPopups() {
    ['popup-speed', 'popup-screen', 'popup-audio', 'popup-subtitles', 'popup-sleep'].forEach((id) => {
      const el = $(id);
      if (el) el.classList.add('hidden');
    });
    state.activePopup = null;
    scheduleHudHide();
  }

  function togglePopup(popupId, anchorBtn) {
    if (state.activePopup === popupId) {
      closeAllPopups();
      return;
    }
    closeAllPopups();
    setDrawerOpen(false);
    const popup = $(popupId);
    popup.classList.remove('hidden');
    state.activePopup = popupId;

    // Align right edge cleanly inside active video pane & clamp inside viewport
    if (anchorBtn) {
      const btnRect = anchorBtn.getBoundingClientRect();
      const minRight = state.drawerOpen && !state.isPip ? DRAWER_WIDTH_DIP + 12 : 16;
      const maxRight = Math.max(minRight, window.innerWidth - (popup.offsetWidth || 300) - 12);
      const rightOffset = Math.min(maxRight, Math.max(minRight, window.innerWidth - btnRect.right - 8));
      popup.style.right = `${rightOffset}px`;
    }
    showHud();
  }

  document.querySelectorAll('[data-close-popup]').forEach((btn) => {
    btn.addEventListener('click', closeAllPopups);
  });

  // Speed Popup
  function renderSpeedPopup() {
    const list = $('speed-list');
    list.innerHTML = SPEED_OPTIONS.map((sp) => {
      const active = Math.abs(state.speed - sp) < 0.01;
      return `
        <button class="popup-item ${active ? 'active' : ''}" data-speed="${sp}">
          <span>${sp}x ${sp === 1 ? '(Normal)' : ''}</span>
          <span>${active ? '&#10003;' : ''}</span>
        </button>
      `;
    }).join('');

    list.querySelectorAll('[data-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sp = Number(btn.getAttribute('data-speed'));
        state.speed = sp;
        window.ottPlay.setSpeed(sp);
        updateSpeedButtonUI();
        renderSpeedPopup();
        closeAllPopups();
      });
    });
  }
  $('btn-speed').addEventListener('click', (e) => {
    renderSpeedPopup();
    togglePopup('popup-speed', e.currentTarget);
  });

  // Screen Aspect / Zoom Popup
  function updateScreenPopupUI() {
    const vp = state.videoParams;
    const ratioText = vp && vp.w && vp.h ? `${vp.w}x${vp.h}` : '';
    $('screen-popup-title').textContent = ratioText ? `SCREEN · ${ratioText}` : 'SCREEN';

    $('display-mode-row').querySelectorAll('[data-display]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-display') === state.screenDisplay);
    });
    $('aspect-ratio-row').querySelectorAll('[data-aspect]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-aspect') === state.screenAspect);
    });
  }

  $('display-mode-row').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-display]');
    if (!btn) return;
    state.screenDisplay = btn.getAttribute('data-display');
    window.ottPlay.setScreenMode({ display: state.screenDisplay, aspect: state.screenAspect });
    updateScreenPopupUI();
  });

  $('aspect-ratio-row').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-aspect]');
    if (!btn) return;
    state.screenAspect = btn.getAttribute('data-aspect');
    window.ottPlay.setScreenMode({ display: state.screenDisplay, aspect: state.screenAspect });
    updateScreenPopupUI();
  });

  $('btn-screen').addEventListener('click', (e) => {
    updateScreenPopupUI();
    updateRotateUI();
    togglePopup('popup-screen', e.currentTarget);
  });

  $('rotate-mode-row').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rotate]');
    if (!btn) return;
    setVideoRotate(Number(btn.getAttribute('data-rotate')), true);
  });

  $('btn-dialogue-boost').addEventListener('click', async () => {
    state.dialogueNormalizer = !state.dialogueNormalizer;
    updateDialogueBoostUI();
    await window.ottPlay.setDialogueNormalizer(state.dialogueNormalizer);
    showActionHud(state.dialogueNormalizer ? 'Dialogue Boost ON' : 'Dialogue Boost OFF');
  });

  $('btn-skip-intro').addEventListener('click', () => {
    const skipSec = (state.library.settings && state.library.settings.skipIntroSeconds) || 85;
    window.ottPlay.seekRelative(skipSec);
    showActionHud(`Skipped +${skipSec}s`);
  });

  $('btn-up-next-play').addEventListener('click', () => {
    const targetIdx = typeof state.upNextIndex === 'number' ? state.upNextIndex : state.currentIndex + 1;
    cancelUpNextCountdown();
    if (targetIdx >= 0 && targetIdx < state.playlist.length) {
      playEpisodeAtIndex(targetIdx, 0);
    }
  });
  $('btn-up-next-cancel').addEventListener('click', () => {
    cancelUpNextCountdown();
    state.paused = true;
    updatePlayPauseUI();
    showHud();
  });

  // Audio Tracks Popup
  function updateTrackBadges() {
    const audioTracks = state.tracks.filter((t) => t.type === 'audio');
    const activeAudio = audioTracks.find((t) => t.id === state.aid || t.selected);
    if (activeAudio) {
      const code = shortLang(activeAudio.lang);
      const ch = channelBadge(activeAudio);
      $('audio-badge-label').textContent = ch && (ch === '5.1' || ch === '7.1') ? `${code} ${ch}` : code;
    } else {
      $('audio-badge-label').textContent = 'AUDIO';
    }

    const subBtn = $('btn-subtitles');
    const subTracks = state.tracks.filter((t) => t.type === 'sub');
    const activeSub = subTracks.find((t) => t.id === state.sid || t.selected);
    const subIsOn = Boolean(activeSub && state.sid !== false && state.sid !== 'no');
    if (subIsOn) {
      $('sub-badge-label').textContent = activeSub.lang ? shortLang(activeSub.lang) : 'ON';
      subBtn.classList.remove('sub-off');
    } else {
      $('sub-badge-label').textContent = 'OFF';
      subBtn.classList.add('sub-off');
    }
  }

  function renderAudioPopup() {
    const list = $('audio-track-list');
    const tracks = state.tracks.filter((t) => t.type === 'audio');
    if (tracks.length === 0) {
      list.innerHTML = `<div class="popup-item"><span>No audio tracks found</span></div>`;
      return;
    }

    list.innerHTML = tracks.map((t, idx) => {
      const active = t.id === state.aid || (!state.aid && t.selected);
      const lang = langName(t.lang);
      const ch = channelBadge(t);
      const label = t.title
        ? `${t.title}${lang && !t.title.toLowerCase().includes(lang.toLowerCase()) ? ` (${lang})` : ''}`
        : `${lang || `Audio Track ${idx + 1}`}${ch ? ` (${ch})` : ''}`;
      const tag = `${shortLang(t.lang)}${ch ? ` ${ch}` : ''}`;

      return `
        <button class="popup-item ${active ? 'active' : ''}" data-aid="${Number(t.id)}">
          <span>${escapeHtml(label)}</span>
          <span class="popup-item-tag">${escapeHtml(tag)} ${active ? '&#10003;' : ''}</span>
        </button>
      `;
    }).join('');

    list.querySelectorAll('[data-aid]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const aid = Number(btn.getAttribute('data-aid'));
        state.aid = aid;
        window.ottPlay.setAudioTrack(aid);
        updateTrackBadges();
        renderAudioPopup();
        closeAllPopups();
      });
    });
  }

  $('btn-audio').addEventListener('click', (e) => {
    renderAudioPopup();
    togglePopup('popup-audio', e.currentTarget);
  });

  // Subtitles Popup
  function renderSubtitlesPopup() {
    const list = $('subtitle-track-list');
    const tracks = state.tracks.filter((t) => t.type === 'sub');
    const isOff = !state.sid || state.sid === 'no' || state.sid === false;

    let html = `
      <button class="popup-item ${isOff ? 'active' : ''}" data-sid="no">
        <span>Off</span>
        <span class="popup-item-tag">${isOff ? '&#10003;' : ''}</span>
      </button>
    `;

    html += tracks.map((t, idx) => {
      const active = !isOff && (t.id === state.sid || t.selected);
      const lang = langName(t.lang);
      const flags = [];
      if (t.forced) flags.push('Forced');
      if (t['hearing-impaired'] || t['visual-impaired']) flags.push('SDH');
      if (t.default && !t.forced && !t.external) flags.push('Default');

      let baseLabel = '';
      if (t.external) {
        const extName = t['external-filename']
          ? t['external-filename'].split(/[\\/]/).pop()
          : (t.title || lang || 'External Subtitle');
        baseLabel = `Track ${idx + 1} • ${extName}`;
      } else if (t.title && lang && !t.title.toLowerCase().includes(lang.toLowerCase())) {
        baseLabel = `Track ${idx + 1} • ${lang} — ${t.title}`;
      } else if (t.title) {
        baseLabel = `Track ${idx + 1} • ${t.title}`;
      } else {
        baseLabel = `Track ${idx + 1} • ${lang || `Subtitle ${idx + 1}`}`;
      }

      if (flags.length > 0 && !flags.some((f) => baseLabel.toLowerCase().includes(f.toLowerCase()))) {
        baseLabel += ` (${flags.join(', ')})`;
      }

      const tag = t.external ? 'EXT' : (t.forced ? 'FRC' : (t['hearing-impaired'] ? 'SDH' : shortLang(t.lang || 'SUB')));

      return `
        <button class="popup-item ${active ? 'active' : ''}" data-sid="${Number(t.id)}" title="${escapeHtml(baseLabel)}">
          <span class="ellipsis-text">${escapeHtml(baseLabel)}</span>
          <span class="popup-item-tag">${escapeHtml(tag)} ${active ? '&#10003;' : ''}</span>
        </button>
      `;
    }).join('');

    list.innerHTML = html;
    list.querySelectorAll('[data-sid]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.getAttribute('data-sid');
        const sid = raw === 'no' ? 'no' : Number(raw);
        state.sid = sid === 'no' ? false : sid;
        window.ottPlay.setSubtitleTrack(sid);
        updateTrackBadges();
        renderSubtitlesPopup();
        closeAllPopups();
      });
    });
  }

  $('btn-subtitles').addEventListener('click', (e) => {
    renderSubtitlesPopup();
    togglePopup('popup-subtitles', e.currentTarget);
  });

  $('btn-load-srt').addEventListener('click', async () => {
    const res = await window.ottPlay.loadExternalSubtitle();
    if (res && !res.canceled) {
      closeAllPopups();
      showActionHud('Subtitle Loaded');
    }
  });

  $('sub-size-slider').addEventListener('input', (e) => {
    const scale = Math.max(0.5, Math.min(2.0, Number(e.target.value) || 1.0));
    state.subScale = scale;
    updateSubScaleUI();
    window.ottPlay.setSubtitleScale(scale);
  });

  // ================= EPISODES / PLAYLIST SPLIT DRAWER =================
  function setDrawerOpen(open) {
    state.drawerOpen = Boolean(open) && !state.isPip;
    $('episodes-drawer').classList.toggle('open', state.drawerOpen);
    document.body.classList.toggle('drawer-open', state.drawerOpen);
    window.ottPlay.setDrawerWidth(state.drawerOpen ? DRAWER_WIDTH_DIP : 0);
    if (state.drawerOpen) {
      closeAllPopups();
      renderEpisodesDrawer();
      showHud();
    } else {
      scheduleHudHide();
    }
  }

  function renderEpisodesDrawer() {
    updatePlaylistLabels();
    const folderName = state.activeFolder ? state.activeFolder.name : '';
    $('drawer-folder-name').textContent = folderName;
    $('drawer-folder-name').title = folderName;

    // Check if multiple seasons exist
    const seasons = [...new Set(state.playlist.map((v) => v.season).filter((s) => s !== null && s !== undefined))].sort((a, b) => a - b);
    const seasonsBar = $('drawer-seasons-bar');
    if (seasons.length > 1) {
      seasonsBar.classList.remove('hidden');
      seasonsBar.innerHTML = [
        `<button class="season-pill ${state.selectedSeason === 'all' ? 'active' : ''}" data-season="all">All</button>`,
        ...seasons.map((s) => `<button class="season-pill ${state.selectedSeason === String(s) ? 'active' : ''}" data-season="${s}">S${String(s).padStart(2, '0')}</button>`)
      ].join('');
      seasonsBar.querySelectorAll('[data-season]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedSeason = btn.getAttribute('data-season');
          renderEpisodesDrawer();
        });
      });
    } else {
      seasonsBar.classList.add('hidden');
      seasonsBar.innerHTML = '';
    }

    const filtered = state.playlist
      .map((v, idx) => ({ v, idx }))
      .filter(({ v }) => state.selectedSeason === 'all' || String(v.season) === state.selectedSeason);

    const isSeries = isSeriesPlaylist();
    const unit = isSeries
      ? (filtered.length === 1 ? 'Episode' : 'Episodes')
      : (filtered.length === 1 ? 'Video' : 'Videos');
    $('drawer-summary').textContent = `${filtered.length} ${unit}`;

    const progressMap = state.library.progressMap || {};
    const watchedMap = state.library.watchedMap || {};
    const listEl = $('episodes-list');
    listEl.innerHTML = filtered.map(({ v, idx }) => {
      const isActive = idx === state.currentIndex;
      const prog = progressMap[v.path];
      const dur = v.duration || (prog && prog.duration) || 0;
      const pos = isActive ? state.timePos : (prog ? prog.position : 0);
      const pct = dur > 0 && pos > 1 ? Math.min(100, (pos / dur) * 100) : 0;
      const isWatched = Boolean(watchedMap[v.path]);

      const thumbHtml = v.thumbPath
        ? `<img src="${toFileUrl(v.thumbPath)}" alt="" loading="lazy" />`
        : '';

      return `
        <div class="ep-item ${isActive ? 'active' : ''}" data-ep-idx="${idx}">
          <div class="ep-thumb">
            ${thumbHtml}
            ${pct > 0 ? `<div class="ep-thumb-progress"><div class="ep-thumb-progress-fill" data-pct="${pct.toFixed(1)}"></div></div>` : ''}
          </div>
          <div class="ep-details">
            <div class="ep-name" title="${escapeHtml(v.title)}">${escapeHtml(v.title)}</div>
            <div class="ep-subrow">
              <span>${escapeHtml(v.episodeLabel || `#${idx + 1}`)}${dur > 0 ? ` &bull; ${formatTime(dur)}` : ''}</span>
              ${isActive ? '<span class="ep-playing-tag">Playing</span>' : (isWatched ? '<span class="ep-watched-dot" title="Watched">&#10003; Watched</span>' : '')}
            </div>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.ep-thumb-progress-fill[data-pct]').forEach((el) => {
      el.style.width = `${el.getAttribute('data-pct')}%`;
    });

    listEl.querySelectorAll('[data-ep-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.getAttribute('data-ep-idx'));
        playEpisodeAtIndex(idx);
      });
    });

    if (state.drawerOpen) {
      const activeCard = listEl.querySelector('.ep-item.active');
      if (activeCard) {
        const listTop = listEl.scrollTop;
        const listBottom = listTop + listEl.clientHeight;
        const cardTop = activeCard.offsetTop;
        const cardBottom = cardTop + activeCard.offsetHeight;
        if (cardTop < listTop) {
          listEl.scrollTop = Math.max(0, cardTop - 8);
        } else if (cardBottom > listBottom) {
          listEl.scrollTop = cardBottom - listEl.clientHeight + 8;
        }
      }
    }
    $('player-view').scrollLeft = 0;
    $('player-view').scrollTop = 0;
  }

  $('btn-episodes').addEventListener('click', () => setDrawerOpen(!state.drawerOpen));
  $('btn-top-episodes').addEventListener('click', () => setDrawerOpen(!state.drawerOpen));
  $('btn-close-drawer').addEventListener('click', () => setDrawerOpen(false));

  // ================= KEYBOARD SHORTCUTS (VLC-matched + Cheat Sheet) =================
  function isAnyModalOpen() {
    return ['settings-modal', 'rename-modal', 'trash-modal', 'remove-folder-modal', 'hidden-folders-modal', 'pc-scan-modal', 'scan-consent-modal', 'shortcuts-modal']
      .some((id) => {
        const el = $(id);
        return el && !el.classList.contains('hidden');
      });
  }

  function stepSpeedByIndex(dir) {
    let idx = SPEED_OPTIONS.findIndex((s) => Math.abs(s - state.speed) < 0.02);
    if (idx < 0) idx = SPEED_OPTIONS.indexOf(1);
    const nextIdx = Math.max(0, Math.min(SPEED_OPTIONS.length - 1, idx + dir));
    const nextSp = SPEED_OPTIONS[nextIdx];
    state.speed = nextSp;
    window.ottPlay.setSpeed(nextSp);
    updateSpeedButtonUI();
    if (state.activePopup === 'popup-speed') renderSpeedPopup();
    showActionHud(`Speed: ${nextSp}x`);
  }

  function cycleAudioTrack() {
    const audioTracks = state.tracks.filter((t) => t.type === 'audio');
    if (audioTracks.length === 0) {
      showActionHud('No audio tracks');
      return;
    }
    const curIdx = audioTracks.findIndex((t) => t.id === state.aid || (!state.aid && t.selected));
    const next = audioTracks[(curIdx + 1) % audioTracks.length];
    state.aid = next.id;
    window.ottPlay.setAudioTrack(next.id);
    updateTrackBadges();
    if (state.activePopup === 'popup-audio') renderAudioPopup();
    const label = next.title || langName(next.lang) || `Track ${next.id}`;
    showActionHud(`Audio: ${label}`);
  }

  function cycleSubtitleTrack() {
    const subTracks = state.tracks.filter((t) => t.type === 'sub');
    if (subTracks.length === 0) {
      showActionHud('No subtitles');
      return;
    }
    const isOff = !state.sid || state.sid === 'no' || state.sid === false;
    if (isOff) {
      const next = subTracks[0];
      state.sid = next.id;
      window.ottPlay.setSubtitleTrack(next.id);
      showActionHud(`Sub: ${next.title || langName(next.lang) || 'Track 1'}`);
    } else {
      const curIdx = subTracks.findIndex((t) => t.id === state.sid || t.selected);
      if (curIdx + 1 < subTracks.length) {
        const next = subTracks[curIdx + 1];
        state.sid = next.id;
        window.ottPlay.setSubtitleTrack(next.id);
        showActionHud(`Sub: ${next.title || langName(next.lang) || `Track ${curIdx + 2}`}`);
      } else {
        state.sid = false;
        window.ottPlay.setSubtitleTrack('no');
        showActionHud('Subtitles: Off');
      }
    }
    updateTrackBadges();
    if (state.activePopup === 'popup-subtitles') renderSubtitlesPopup();
  }

  window.addEventListener('keydown', async (e) => {
    const target = e.target;
    const isEditable = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

    // Always allow Ctrl+Q to quit cleanly (unless user is typing inside modal? allow even outside inputs)
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyQ' && !isEditable) {
      e.preventDefault();
      window.ottPlay.closeWindow();
      return;
    }

    // Modal Escape handling (always closes modal instead of exiting fullscreen / quitting)
    if (e.code === 'Escape' && isAnyModalOpen()) {
      e.preventDefault();
      ['settings-modal', 'rename-modal', 'trash-modal', 'remove-folder-modal', 'hidden-folders-modal', 'pc-scan-modal', 'scan-consent-modal', 'shortcuts-modal'].forEach((id) => {
        const el = $(id);
        if (el) el.classList.add('hidden');
      });
      pendingRemoveFolderId = null;
      renameTargetPath = null;
      trashTargets = [];
      return;
    }

    // Modal focus-trap cycling (H19 / M37)
    if (e.code === 'Tab' && isAnyModalOpen()) {
      const openModal = ['settings-modal', 'rename-modal', 'trash-modal', 'remove-folder-modal', 'hidden-folders-modal', 'pc-scan-modal', 'scan-consent-modal', 'shortcuts-modal']
        .map((id) => $(id))
        .find((el) => el && !el.classList.contains('hidden'));
      if (openModal) {
        const focusables = Array.from(openModal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
          .filter((el) => el.offsetParent !== null);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && (document.activeElement === first || !openModal.contains(document.activeElement))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (document.activeElement === last || !openModal.contains(document.activeElement))) {
            e.preventDefault();
            first.focus();
          }
        }
      }
      return;
    }

    // Never hijack typing inside inputs/selects/textareas or while modals are open
    if (isEditable || isAnyModalOpen()) {
      return;
    }

    // Global Cheat Sheet (F1 or ?) & Settings (Ctrl+P)
    if (e.code === 'F1' || (e.shiftKey && e.code === 'Slash')) {
      e.preventDefault();
      openShortcutsModal();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyP') {
      e.preventDefault();
      openSettingsModal();
      return;
    }

    // HOME SCREEN SHORTCUTS
    if (state.mode === 'home') {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') {
        e.preventDefault();
        $('library-search').focus();
        $('library-search').select();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyO') {
        e.preventDefault();
        handleAddFolder();
        return;
      }
      if (e.code === 'F5' || ((e.ctrlKey || e.metaKey) && e.code === 'KeyR')) {
        e.preventDefault();
        $('btn-refresh-lib').click();
        return;
      }
      if (state.homeTab === 'all-videos') {
        if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA') {
          e.preventDefault();
          state.selectMode = true;
          state.visibleCardOrder.forEach((p) => state.selectedPaths.add(p));
          renderAllVideos();
          return;
        }
        if (e.code === 'F2' && state.selectedPaths.size === 1) {
          e.preventDefault();
          openRenameModal([...state.selectedPaths][0]);
          return;
        }
        if (e.code === 'Delete' && state.selectedPaths.size > 0) {
          e.preventDefault();
          openTrashModal([...state.selectedPaths]);
          return;
        }
        if (e.code === 'Escape' && state.selectMode) {
          e.preventDefault();
          exitSelectMode();
          return;
        }
      }
      return;
    }

    // PLAYER SHORTCUTS (VLC-matched)
    const ctrl = e.ctrlKey || e.metaKey;
    const alt = e.altKey;
    const shift = e.shiftKey;

    if (ctrl && shift && e.code === 'ArrowUp') {
      e.preventDefault();
      applyVideoBrightness(state.brightnessPct + 5, true);
      return;
    }
    if (ctrl && shift && e.code === 'ArrowDown') {
      e.preventDefault();
      applyVideoBrightness(state.brightnessPct - 5, true);
      return;
    }
    if (ctrl && e.code === 'KeyL') {
      e.preventDefault();
      setDrawerOpen(!state.drawerOpen);
      return;
    }
    if (ctrl && e.code === 'KeyB') {
      e.preventDefault();
      $('btn-dialogue-boost').click();
      return;
    }
    if (ctrl && e.code === 'KeyO') {
      e.preventDefault();
      window.ottPlay.loadExternalSubtitle().then((res) => {
        if (res && !res.canceled) showActionHud('Subtitle Loaded');
      });
      return;
    }
    if (alt && e.code === 'KeyP') {
      e.preventDefault();
      window.ottPlay.togglePip().then((ws) => { if (ws) applyWindowState(ws); });
      return;
    }
    if (alt && e.code === 'KeyT') {
      e.preventDefault();
      updateSleepUI();
      togglePopup('popup-sleep', $('btn-sleep-timer'));
      return;
    }
    if (alt && e.code === 'KeyS') {
      e.preventDefault();
      window.ottPlay.loadExternalSubtitle().then((res) => {
        if (res && !res.canceled) showActionHud('Subtitle Loaded');
      });
      return;
    }
    if (ctrl && e.code === 'ArrowLeft') {
      e.preventDefault();
      window.ottPlay.seekRelative(-60);
      showActionHud('-60s');
      wakeHud();
      return;
    }
    if (ctrl && e.code === 'ArrowRight') {
      e.preventDefault();
      window.ottPlay.seekRelative(60);
      showActionHud('+60s');
      wakeHud();
      return;
    }
    if (shift && e.code === 'ArrowLeft') {
      e.preventDefault();
      window.ottPlay.seekRelative(-3);
      showActionHud('-3s');
      wakeHud();
      return;
    }
    if (shift && e.code === 'ArrowRight') {
      e.preventDefault();
      window.ottPlay.seekRelative(3);
      showActionHud('+3s');
      wakeHud();
      return;
    }
    if (shift && e.code === 'KeyS') {
      e.preventDefault();
      const shot = await window.ottPlay.takeScreenshot();
      showActionHud(shot && shot.ok ? 'Screenshot Saved' : 'Screenshot Failed');
      wakeHud();
      return;
    }
    if (shift && e.code === 'KeyV') {
      e.preventDefault();
      const subTracks = state.tracks.filter((t) => t.type === 'sub');
      const isOff = !state.sid || state.sid === 'no' || state.sid === false;
      if (isOff && subTracks.length > 0) {
        state.sid = subTracks[0].id;
        window.ottPlay.setSubtitleTrack(subTracks[0].id);
        showActionHud('Subtitles: On');
      } else {
        state.sid = false;
        window.ottPlay.setSubtitleTrack('no');
        showActionHud('Subtitles: Off');
      }
      updateTrackBadges();
      wakeHud();
      return;
    }
    if (shift && e.code === 'KeyL') {
      e.preventDefault();
      cycleAbLoop();
      wakeHud();
      return;
    }

    // M42: ignore unhandled Ctrl/Alt/Meta combos so e.g. Ctrl+F never toggles fullscreen
    if (ctrl || alt) {
      return;
    }

    switch (e.code) {
      case 'Space':
        e.preventDefault();
        window.ottPlay.togglePause();
        wakeHud();
        break;
      case 'KeyS':
        e.preventDefault();
        exitPlayerMode();
        break;
      case 'KeyE':
        e.preventDefault();
        window.ottPlay.frameStep();
        showActionHud('Next Frame');
        wakeHud();
        break;
      case 'KeyT':
        e.preventDefault();
        showActionHud(`${formatTime(state.timePos)} / ${formatTime(state.duration)}`);
        wakeHud();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        window.ottPlay.seekRelative(-10);
        showActionHud('-10s');
        wakeHud();
        break;
      case 'ArrowRight':
        e.preventDefault();
        window.ottPlay.seekRelative(10);
        showActionHud('+10s');
        wakeHud();
        break;
      case 'ArrowUp': {
        e.preventDefault();
        const upVol = Math.min(200, (state.mute ? 0 : state.volume) + 5);
        if (state.mute) { state.mute = false; window.ottPlay.toggleMute(); }
        state.volume = upVol;
        window.ottPlay.setVolume(upVol);
        updateVolumeUI();
        showVolumeHud();
        wakeHud();
        break;
      }
      case 'ArrowDown': {
        e.preventDefault();
        const dnVol = Math.max(0, (state.mute ? 0 : state.volume) - 5);
        state.volume = dnVol;
        window.ottPlay.setVolume(dnVol);
        updateVolumeUI();
        showVolumeHud();
        wakeHud();
        break;
      }
      case 'KeyM':
        e.preventDefault();
        window.ottPlay.toggleMute();
        showVolumeHud();
        wakeHud();
        break;
      case 'KeyB':
        e.preventDefault();
        cycleAudioTrack();
        wakeHud();
        break;
      case 'KeyV':
        e.preventDefault();
        cycleSubtitleTrack();
        wakeHud();
        break;
      case 'BracketLeft':
      case 'Minus':
      case 'NumpadSubtract':
        e.preventDefault();
        stepSpeedByIndex(-1);
        wakeHud();
        break;
      case 'BracketRight':
      case 'NumpadAdd':
        e.preventDefault();
        stepSpeedByIndex(1);
        wakeHud();
        break;
      case 'Equal':
        e.preventDefault();
        if (shift) {
          stepSpeedByIndex(1);
        } else {
          state.speed = 1;
          window.ottPlay.setSpeed(1);
          updateSpeedButtonUI();
          if (state.activePopup === 'popup-speed') renderSpeedPopup();
          showActionHud('Speed: 1x');
        }
        wakeHud();
        break;
      case 'KeyA': {
        e.preventDefault();
        const idx = ASPECT_OPTIONS.indexOf(state.screenAspect);
        state.screenAspect = ASPECT_OPTIONS[(idx + 1) % ASPECT_OPTIONS.length];
        window.ottPlay.setScreenMode({ display: state.screenDisplay, aspect: state.screenAspect });
        if (state.activePopup === 'popup-screen') updateScreenPopupUI();
        showActionHud(`Aspect: ${state.screenAspect === 'default' ? 'Default' : state.screenAspect}`);
        wakeHud();
        break;
      }
      case 'KeyC': {
        e.preventDefault();
        const idx = DISPLAY_OPTIONS.indexOf(state.screenDisplay);
        state.screenDisplay = DISPLAY_OPTIONS[(idx + 1) % DISPLAY_OPTIONS.length];
        window.ottPlay.setScreenMode({ display: state.screenDisplay, aspect: state.screenAspect });
        if (state.activePopup === 'popup-screen') updateScreenPopupUI();
        showActionHud(`Mode: ${state.screenDisplay.toUpperCase()}`);
        wakeHud();
        break;
      }
      case 'KeyR':
        e.preventDefault();
        setVideoRotate(state.rotate + (shift ? -90 : 90), true);
        wakeHud();
        break;
      case 'KeyI':
        e.preventDefault();
        {
          const skipSec = (state.library.settings && state.library.settings.skipIntroSeconds) || 85;
          window.ottPlay.seekRelative(skipSec);
          showActionHud(`Skipped +${skipSec}s`);
        }
        wakeHud();
        break;
      case 'KeyL':
        e.preventDefault();
        cycleLoopMode();
        wakeHud();
        break;
      case 'KeyN':
        e.preventDefault();
        if (state.currentIndex < state.playlist.length - 1) {
          playEpisodeAtIndex(state.currentIndex + 1, 0);
        }
        break;
      case 'KeyP':
        e.preventDefault();
        if (state.currentIndex > 0) {
          playEpisodeAtIndex(state.currentIndex - 1, 0);
        }
        break;
      case 'KeyF':
        e.preventDefault();
        window.ottPlay.toggleFullscreen();
        break;
      case 'Escape':
        e.preventDefault();
        if (state.activePopup) {
          closeAllPopups();
        } else if (state.drawerOpen) {
          setDrawerOpen(false);
        } else if (state.isPip) {
          window.ottPlay.togglePip();
        } else if (state.isFullScreen) {
          window.ottPlay.setFullscreen(false);
        }
        break;
    }
  });

  // ================= MAIN -> RENDERER EVENTS =================
  window.ottPlay.onPlayerTime((t) => {
    if (!state.isSeeking) {
      state.timePos = t;
      updateSeekBarUI();
      updateSkipIntroVisibility();
      if (state.duration > 0 && t / state.duration >= 0.9 && state.currentVideo) {
        if (!state.library.watchedMap) state.library.watchedMap = {};
        state.library.watchedMap[state.currentVideo.path] = true;
      }
    }
  });

  window.ottPlay.onPlayerDuration((d) => {
    state.duration = d;
    if (state.currentVideo && !state.currentVideo.duration) {
      state.currentVideo.duration = d;
    }
    updateSeekBarUI();
    if (d >= 10 && state.currentVideo && state.currentVideo.path && state.prewarmedFor !== state.currentVideo.path) {
      state.prewarmedFor = state.currentVideo.path;
      window.ottPlay.prewarmPreviews(state.currentVideo.path, d);
    }
  });

  window.ottPlay.onPlayerPause((p) => {
    state.paused = p;
    updatePlayPauseUI();
  });

  window.ottPlay.onPlayerVolume((v) => {
    if (state.sleep.isFading) return; // Don't drop slider or overwrite state.volume during sleep fade-out
    state.volume = v;
    updateVolumeUI();
  });

  window.ottPlay.onPlayerMute((m) => {
    state.mute = m;
    updateVolumeUI();
  });

  window.ottPlay.onPlayerSpeed((s) => {
    state.speed = s;
    updateSpeedButtonUI();
    if (state.activePopup === 'popup-speed') renderSpeedPopup();
  });

  window.ottPlay.onPlayerTracks((tracks) => {
    state.tracks = Array.isArray(tracks) ? tracks : [];
    const selAudio = state.tracks.find((t) => t.type === 'audio' && t.selected);
    if (selAudio) state.aid = selAudio.id;
    const selSub = state.tracks.find((t) => t.type === 'sub' && t.selected);
    if (selSub) state.sid = selSub.id;
    updateTrackBadges();
    updatePlayerHeader();
    if (state.activePopup === 'popup-audio') renderAudioPopup();
    if (state.activePopup === 'popup-subtitles') renderSubtitlesPopup();
  });

  window.ottPlay.onPlayerAid((aid) => {
    state.aid = aid;
    updateTrackBadges();
  });

  window.ottPlay.onPlayerSid((sid) => {
    state.sid = sid;
    updateTrackBadges();
  });

  window.ottPlay.onPlayerVideoParams((vp) => {
    state.videoParams = vp;
    if (state.activePopup === 'popup-screen') updateScreenPopupUI();
  });

  window.ottPlay.onPlayerFileLoaded((st) => {
    if (st && Array.isArray(st.tracks)) {
      state.tracks = st.tracks;
    }
    updateTrackBadges();
    updatePlayerHeader();
  });

  window.ottPlay.onPlayerEofState((flag) => {
    state.eofReached = Boolean(flag);
  });

  window.ottPlay.onPlayerEof(() => {
    state.eofReached = true;
    state.isSeeking = false;
    if (state.currentVideo) {
      if (!state.library.watchedMap) state.library.watchedMap = {};
      state.library.watchedMap[state.currentVideo.path] = true;
    }

    // Precedence 1: Sleep Timer "End of Video" overrides BOTH Loop One and Auto-Next!
    if (state.sleep.mode === 'eof') {
      executeSleepAction();
      return;
    }

    // Precedence 2: Loop One restarts current video seamlessly
    if (state.loopMode === 'one') {
      state.eofReached = false;
      window.ottPlay.seekAbsolute(0).catch(() => {});
      window.ottPlay.setPaused(false).catch(() => {});
      return;
    }

    const autoNext = $('btn-auto-next').classList.contains('active');
    const hasNext = state.currentIndex >= 0 && state.currentIndex < state.playlist.length - 1;

    // Precedence 3: Loop All wraps around to index 0 after the last video
    if (state.loopMode === 'all' && state.playlist.length > 0 && !hasNext) {
      if (state.playlist.length === 1) {
        state.eofReached = false;
        window.ottPlay.seekAbsolute(0).catch(() => {});
        window.ottPlay.setPaused(false).catch(() => {});
      } else if (autoNext) {
        startUpNextCountdown(0);
      } else {
        playEpisodeAtIndex(0, 0);
      }
      return;
    }

    // Precedence 4: Auto-Next advances to next video
    if (autoNext && hasNext) {
      startUpNextCountdown(state.currentIndex + 1);
      return;
    }

    state.paused = true;
    updatePlayPauseUI();
    showHud();
  });

  window.ottPlay.onMpvRecovered((info) => {
    const posStr = info && typeof info.position === 'number' ? ` at ${formatTime(info.position)}` : '';
    showActionHud(`Video engine recovered${posStr}`);
  });

  window.ottPlay.onMpvCrashed(() => {
    showActionHud('Video engine stopped — press Play or reopen');
    showHud();
  });

  window.ottPlay.onPcScanProgress((prog) => {
    if (!prog) return;
    $('scan-status-text').textContent = prog.canceled
      ? `Canceled — found ${prog.foundCount || 0} videos`
      : `Scanning laptop drives for videos... Found ${prog.foundCount || 0}`;
    $('scan-current-dir').textContent = prog.currentDir || '';
  });

  window.ottPlay.onPcScanBatch((batch) => {
    if (!Array.isArray(batch) || batch.length === 0) return;
    if (!state.pcScanCache) {
      state.pcScanCache = { videos: [], lastScannedAt: null, minSizeMB: 1, selectedRoots: [], isFullScan: false };
    }
    if (!Array.isArray(state.pcScanCache.videos)) {
      state.pcScanCache.videos = [];
    }
    const existing = new Set(state.pcScanCache.videos.map((v) => String(v.path || '').toLowerCase()));
    let added = false;
    for (const item of batch) {
      const k = String(item && item.path || '').toLowerCase();
      if (k && !existing.has(k)) {
        existing.add(k);
        state.pcScanCache.videos.push(item);
        added = true;
      }
    }
    if (added) {
      scheduleBatchRender();
    }
  });

  window.ottPlay.onThumbReady((info) => {
    let changedHome = false;
    (state.library.folders || []).forEach((folder) => {
      (folder.videos || []).forEach((v, idx) => {
        if (v.path === info.videoPath) {
          if (info.thumbPath) v.thumbPath = info.thumbPath;
          if (info.duration) v.duration = info.duration;
          if (idx === 0 && !folder.thumbPath && info.thumbPath) {
            folder.thumbPath = info.thumbPath;
          }
          changedHome = true;
        }
      });
    });

    (state.library.continueWatching || []).forEach((cw) => {
      if (cw.videoPath === info.videoPath) {
        if (info.thumbPath) cw.thumbPath = info.thumbPath;
        if (info.duration) cw.duration = info.duration;
        changedHome = true;
      }
    });

    if (state.pcScanCache && Array.isArray(state.pcScanCache.videos)) {
      state.pcScanCache.videos.forEach((sv) => {
        if (sv.path === info.videoPath) {
          if (info.thumbPath) sv.thumbPath = info.thumbPath;
          if (info.duration) sv.duration = info.duration;
        }
      });
    }

    (state.playlist || []).forEach((pv) => {
      if (pv.path === info.videoPath) {
        if (info.thumbPath) pv.thumbPath = info.thumbPath;
        if (info.duration) pv.duration = info.duration;
      }
    });

    if (changedHome && state.mode === 'home' && state.homeTab === 'library') {
      renderHome();
    }
    if (state.mode === 'home' && state.homeTab === 'all-videos') {
      // Patch card DOM directly without losing scroll position
      const card = Array.from(document.querySelectorAll('.av-card')).find((c) => c.getAttribute('data-av-path') === info.videoPath);
      if (card) {
        const thumbBox = card.querySelector('.av-thumb');
        if (thumbBox && info.thumbPath && !thumbBox.querySelector('img')) {
          const placeholder = thumbBox.querySelector('.av-thumb-placeholder');
          if (placeholder) placeholder.remove();
          const img = document.createElement('img');
          img.src = toFileUrl(info.thumbPath);
          img.alt = '';
          img.loading = 'lazy';
          thumbBox.prepend(img);
        }
        if (thumbBox && info.duration > 0) {
          let durEl = thumbBox.querySelector('.av-dur-badge');
          if (!durEl) {
            durEl = document.createElement('span');
            durEl.className = 'av-dur-badge';
            thumbBox.appendChild(durEl);
          }
          durEl.textContent = formatTime(info.duration);
        }
      }
    }
    if (state.drawerOpen) {
      renderEpisodesDrawer();
    }
  });

  function applyWindowState(ws) {
    if (!ws) return;
    if (ws.isMaximized !== undefined) {
      state.isMaximized = Boolean(ws.isMaximized);
    }
    state.isFullScreen = Boolean(ws.isFullScreen);
    state.isPip = Boolean(ws.isPip);

    $('icon-fs-enter').classList.toggle('hidden', state.isFullScreen);
    $('icon-fs-exit').classList.toggle('hidden', !state.isFullScreen);
    $('btn-pip').classList.toggle('active', state.isPip);

    if (state.mode === 'player') {
      document.body.classList.toggle('mode-pip', state.isPip);
      $('pip-overlay').classList.toggle('hidden', !state.isPip);
      document.querySelector('.player-top-bar').classList.toggle('hidden', state.isPip);
      document.querySelector('.player-bottom-wrap').classList.toggle('hidden', state.isPip);
      if (state.isPip) {
        closeAllPopups();
        setDrawerOpen(false);
        $('center-play-btn').classList.add('hidden');
      } else {
        updatePlayPauseUI();
        wakeHud();
      }
    }
  }

  window.ottPlay.onWindowState(applyWindowState);

  // External file launch ("Open with" / CLI arg)
  window.ottPlay.onOpenExternalFile((payload) => {
    if (payload && payload.folder && Array.isArray(payload.folder.videos) && payload.folder.videos.length > 0) {
      openFolderInPlayer(payload.folder, Math.max(0, payload.startIndex || 0));
    }
  });

  // Initialize
  loadLibrary().finally(() => {
    window.ottPlay.notifyRendererReady();
    // Kick off non-blocking automatic full-laptop discovery shortly after startup stays snappy
    setTimeout(() => {
      maybeAutoStartLaptopScan();
    }, 1100);
  });
})();
