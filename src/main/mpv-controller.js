const { spawn, execFile } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const { getMpvBinaryPath } = require('./media-scanner');
const security = require('./security');

const MAX_STDERR_BYTES = 64 * 1024;
const MAX_IPC_BUFFER_BYTES = 64 * 1024;
const ALLOWED_COMMANDS = new Set([
  'observe_property',
  'get_property',
  'set_property',
  'loadfile',
  'stop',
  'cycle',
  'seek',
  'sub-add',
  'screenshot-to-file',
  'frame-step',
  'quit'
]);

const RENDER_PROFILES = [
  // Verified working on Windows 11 hybrid Intel + NVIDIA with auto-copy hwdec and clean swdec fallback
  { name: 'd3d11-flip-hwdec-copy', args: ['--vo=gpu', '--gpu-context=d3d11', '--d3d11-flip=yes', '--hwdec=auto-copy'] },
  { name: 'd3d11-flip-swdec', args: ['--vo=gpu', '--gpu-context=d3d11', '--d3d11-flip=yes', '--hwdec=no'] },
  { name: 'opengl-win', args: ['--vo=gpu', '--gpu-api=opengl', '--gpu-context=win', '--hwdec=auto-copy'] },
  { name: 'direct3d-sw', args: ['--vo=direct3d', '--hwdec=no'] }
];

class MpvController extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.socket = null;
    this.pipePath = null;
    this.wid = null;
    this.reqId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.ready = false;
    this.disposed = false;
    this.loadGeneration = 0;
    this.eofSentForGeneration = -1;
    this.pendingLoadOptions = null;
    this.profileIndex = 0;
    this.stderrTail = '';
    this.spawnPromise = null;
    this.allowedScreenshotsDir = null;
    this.onLog = null;

    this.state = {
      timePos: 0,
      duration: 0,
      paused: false,
      eofReached: false,
      volume: 100,
      mute: false,
      speed: 1,
      gamma: 0,
      rotate: 0,
      dialogueNormalizer: false,
      abLoopA: null,
      abLoopB: null,
      loopFile: false,
      subScale: 1.0,
      aid: null,
      sid: null,
      tracks: [],
      videoParams: null
    };
  }

  _log(level, msg, detail) {
    if (typeof this.onLog === 'function') {
      this.onLog(level, msg, detail);
    }
  }

  async init(wid) {
    this.wid = wid;
    this.disposed = false;
    this.profileIndex = 0;
    if (this.spawnPromise) return this.spawnPromise;
    this.spawnPromise = this._spawnWithFallback().finally(() => {
      this.spawnPromise = null;
    });
    return this.spawnPromise;
  }

  async _spawnWithFallback() {
    let lastErr = null;
    for (let i = this.profileIndex; i < RENDER_PROFILES.length; i++) {
      if (this.disposed) throw new Error('MPV disposed during spawn');
      this.profileIndex = i;
      try {
        await this._spawnMpv(RENDER_PROFILES[i]);
        return;
      } catch (err) {
        lastErr = err;
        this._log('warn', `Profile "${RENDER_PROFILES[i].name}" failed`, err && err.message);
        this._cleanupCurrentProcess();
      }
    }
    throw lastErr || new Error('All MPV render profiles failed');
  }

  async _spawnMpv(profile) {
    const mpvPath = getMpvBinaryPath();
    if (!fs.existsSync(mpvPath)) {
      throw new Error(`MPV binary not found at: ${mpvPath}`);
    }

    // Cryptographically random IPC pipe name (H5)
    this.pipePath = `\\\\.\\pipe\\ottplay-mpv-${crypto.randomBytes(16).toString('hex')}`;
    this.stderrTail = '';

    const args = [
      '--no-config',
      '--load-scripts=no',
      '--idle=yes',
      `--wid=${this.wid}`,
      '--force-window=yes',
      '--keep-open=yes',
      '--no-border',
      '--no-window-dragging',
      '--title=',
      ...profile.args,
      '--keepaspect=yes',
      '--osd-level=0',
      '--no-osc',
      '--input-default-bindings=no',
      '--input-vo-keyboard=no',
      '--no-input-cursor',
      '--cursor-autohide=no',
      '--sub-auto=fuzzy',
      '--sub-font=Segoe UI Semibold',
      '--sub-font-size=48',
      '--sub-scale=1.0',
      '--sub-ass-override=scale',
      '--sub-use-margins=yes',
      '--sub-border-size=2.2',
      '--sub-border-color=#DD000000',
      '--sub-shadow-offset=1.5',
      '--sub-shadow-color=#99000000',
      '--volume-max=200',
      '--audio-normalize-downmix=yes',
      '--audio-pitch-correction=yes',
      '--demuxer-max-bytes=150MiB',
      '--ytdl=no',
      `--input-ipc-server=${this.pipePath}`
    ];

    if (process.env.OTTPLAY_MPV_LOG) {
      args.push(`--log-file=${process.env.OTTPLAY_MPV_LOG}`);
    }

    const proc = spawn(mpvPath, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true
    });
    this.proc = proc;

    proc.stderr.on('data', (d) => {
      this.stderrTail = (this.stderrTail + d.toString('utf8')).slice(-MAX_STDERR_BYTES);
    });

    proc.on('exit', (code) => {
      if (this.proc === proc) {
        this.ready = false;
        this._rejectAllPending(new Error(`MPV exited with code ${code}`));
        if (!this.disposed) {
          this._log('warn', `MPV exited unexpectedly with code ${code}`, this.stderrTail);
          this.emit('mpv-exit', code);
        }
      }
    });

    await this._connectPipe();
    await this._setupObservers();
    this.ready = true;
    this._log('info', `MPV ready using profile ${profile.name}`);
  }

  _connectPipe() {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      const attempt = () => {
        if (this.disposed) {
          reject(new Error('Disposed before pipe connect'));
          return;
        }
        if (!this.proc || this.proc.exitCode !== null) {
          reject(new Error(`MPV exited early: ${this.stderrTail}`));
          return;
        }
        const sock = net.connect(this.pipePath);
        sock.once('connect', () => {
          this.socket = sock;
          this.buffer = '';
          sock.on('data', (chunk) => this._onData(chunk));
          sock.on('error', (err) => {
            if (this.socket === sock) {
              this._log('warn', 'MPV IPC socket error', err && err.message);
              this._rejectAllPending(new Error('MPV IPC socket error'));
            }
          });
          sock.on('close', () => {
            if (this.socket === sock) {
              this.socket = null;
              this.ready = false;
              this._rejectAllPending(new Error('MPV IPC pipe closed'));
            }
          });
          resolve();
        });
        sock.once('error', () => {
          sock.destroy();
          if (Date.now() - start > 5000) {
            reject(new Error('Timed out connecting to MPV IPC pipe'));
          } else {
            setTimeout(attempt, 45);
          }
        });
      };
      attempt();
    });
  }

  async _setupObservers() {
    const props = [
      [1, 'time-pos'],
      [2, 'duration'],
      [3, 'pause'],
      [4, 'eof-reached'],
      [5, 'volume'],
      [6, 'mute'],
      [7, 'speed'],
      [8, 'track-list'],
      [9, 'aid'],
      [10, 'sid'],
      [11, 'video-params']
    ];
    for (const [id, name] of props) {
      await this.command(['observe_property', id, name]);
    }
  }

  _onData(chunk) {
    this.buffer += chunk.toString('utf8');
    if (this.buffer.length > MAX_IPC_BUFFER_BYTES) {
      const lastNl = this.buffer.lastIndexOf('\n');
      this.buffer = lastNl >= 0 ? this.buffer.slice(lastNl + 1) : '';
      this._log('warn', 'Dropped oversized MPV IPC buffer');
    }
    let nlIdx;
    while ((nlIdx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, nlIdx).trim();
      this.buffer = this.buffer.slice(nlIdx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (!msg || typeof msg !== 'object') continue;
        this._handleMessage(msg);
      } catch {
        // Ignore malformed JSON line
      }
    }
  }

  _handleMessage(msg) {
    if (msg.request_id !== undefined && this.pending.has(msg.request_id)) {
      const { resolve, reject, timer } = this.pending.get(msg.request_id);
      if (timer) clearTimeout(timer);
      this.pending.delete(msg.request_id);
      if (msg.error && msg.error !== 'success') {
        reject(new Error(msg.error));
      } else {
        resolve(msg.data);
      }
      return;
    }

    if (msg.event === 'property-change') {
      this._handlePropertyChange(msg.name, msg.data);
    } else if (msg.event === 'file-loaded') {
      this._onFileLoaded();
    } else if (msg.event === 'end-file' && msg.reason === 'eof') {
      this._triggerEof();
    }
  }

  _handlePropertyChange(name, data) {
    switch (name) {
      case 'time-pos':
        if (typeof data === 'number' && !Number.isNaN(data)) {
          this.state.timePos = data;
          this.emit('time', data);
        }
        break;
      case 'duration':
        if (typeof data === 'number' && !Number.isNaN(data)) {
          this.state.duration = data;
          this.emit('duration', data);
        }
        break;
      case 'pause':
        this.state.paused = Boolean(data);
        this.emit('pause', this.state.paused);
        break;
      case 'eof-reached':
        this.state.eofReached = Boolean(data);
        this.emit('eof-state', this.state.eofReached);
        if (data === true) {
          this._triggerEof();
        }
        break;
      case 'volume':
        if (typeof data === 'number') {
          this.state.volume = Math.round(data);
          this.emit('volume', this.state.volume);
        }
        break;
      case 'mute':
        this.state.mute = Boolean(data);
        this.emit('mute', this.state.mute);
        break;
      case 'speed':
        if (typeof data === 'number') {
          this.state.speed = data;
          this.emit('speed', data);
        }
        break;
      case 'track-list':
        if (Array.isArray(data)) {
          this.state.tracks = data;
          this.emit('tracks', data);
        }
        break;
      case 'aid':
        this.state.aid = data;
        this.emit('aid', data);
        break;
      case 'sid':
        this.state.sid = data;
        this.emit('sid', data);
        break;
      case 'video-params':
        this.state.videoParams = data || null;
        this.emit('video-params', this.state.videoParams);
        break;
    }
  }

  _triggerEof() {
    if (this.eofSentForGeneration === this.loadGeneration) return;
    if (this.loadGeneration === 0) return;
    this.eofSentForGeneration = this.loadGeneration;
    this.emit('eof');
  }

  async _onFileLoaded() {
    const gen = this.loadGeneration;
    const opts = this.pendingLoadOptions;
    this.pendingLoadOptions = null;

    try {
      await this.setProperty('start', 'none');
    } catch {}
    if (gen !== this.loadGeneration) return;

    if (opts) {
      try {
        if (typeof opts.volume === 'number') {
          await this.setProperty('volume', opts.volume);
        }
        if (typeof opts.mute === 'boolean') {
          await this.setProperty('mute', opts.mute);
        }
        if (typeof opts.speed === 'number') {
          await this.setProperty('speed', opts.speed);
        }
        if (typeof opts.gamma === 'number') {
          this.state.gamma = opts.gamma;
          await this.setProperty('gamma', opts.gamma);
        }
        if (typeof opts.subScale === 'number') {
          this.state.subScale = opts.subScale;
          await this.setProperty('sub-ass-override', 'scale');
          await this.setProperty('sub-scale', opts.subScale);
        }
        if (typeof opts.dialogueNormalizer === 'boolean') {
          await this.setDialogueNormalizer(opts.dialogueNormalizer);
        }
        let tracks = await this.getProperty('track-list').catch(() => []);
        if ((!Array.isArray(tracks) || tracks.length === 0)) {
          await new Promise((r) => setTimeout(r, 120));
          tracks = await this.getProperty('track-list').catch(() => []);
        }
        if (Array.isArray(tracks)) {
          this.state.tracks = tracks;
          this.emit('tracks', tracks);
        }

        // Word-boundary language matching so e.g. "Chihiro" never matches "hi" (L15)
        const matchLang = (track, pref) => {
          if (!pref || pref === 'file' || pref === 'off' || pref === 'forced') return false;
          const code = String(track.lang || '').toLowerCase().trim();
          const title = String(track.title || '').toLowerCase().trim();
          const map = {
            hi: ['hi', 'hin', 'hindi'],
            en: ['en', 'eng', 'english'],
            ta: ['ta', 'tam', 'tamil'],
            te: ['te', 'tel', 'telugu'],
            ml: ['ml', 'mal', 'malayalam'],
            kn: ['kn', 'kan', 'kannada'],
            bn: ['bn', 'ben', 'bengali'],
            ja: ['ja', 'jpn', 'japanese'],
            ko: ['ko', 'kor', 'korean'],
            de: ['de', 'deu', 'ger', 'german'],
            es: ['es', 'spa', 'spanish'],
            fr: ['fr', 'fre', 'fra', 'french']
          };
          const keys = map[pref] || [String(pref).toLowerCase()];
          return keys.some((k) => {
            if (!k) return false;
            if (code === k || code.startsWith(`${k}-`) || code.startsWith(`${k}_`)) return true;
            const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return new RegExp(`\\b${esc}\\b`, 'i').test(title);
          });
        };

        let audioApplied = false;
        if (opts.aid && Array.isArray(tracks)) {
          const hasAudio = tracks.some((t) => t.type === 'audio' && t.id === opts.aid);
          if (hasAudio) {
            await this.setProperty('aid', opts.aid);
            this.state.aid = opts.aid;
            this.emit('aid', opts.aid);
            audioApplied = true;
          }
        }
        if (!audioApplied && opts.defaultAudioLang && opts.defaultAudioLang !== 'file' && Array.isArray(tracks)) {
          const match = tracks.find((t) => t.type === 'audio' && matchLang(t, opts.defaultAudioLang));
          if (match) {
            await this.setProperty('aid', match.id);
            this.state.aid = match.id;
            this.emit('aid', match.id);
          }
        }

        let subApplied = false;
        if (opts.externalSubPath && fs.existsSync(opts.externalSubPath)) {
          await this.command(['sub-add', opts.externalSubPath, 'select']);
          subApplied = true;
        } else if (opts.sid === false || opts.sid === 'no') {
          await this.setProperty('sid', 'no');
          this.state.sid = false;
          this.emit('sid', false);
          subApplied = true;
        } else if (typeof opts.sid === 'number' && Array.isArray(tracks)) {
          const hasSub = tracks.some((t) => t.type === 'sub' && t.id === opts.sid);
          if (hasSub) {
            await this.setProperty('sid', opts.sid);
            this.state.sid = opts.sid;
            this.emit('sid', opts.sid);
            subApplied = true;
          }
        }
        if (!subApplied && opts.defaultSubLang && opts.defaultSubLang !== 'file' && Array.isArray(tracks)) {
          if (opts.defaultSubLang === 'off') {
            await this.setProperty('sid', 'no');
            this.state.sid = false;
            this.emit('sid', false);
          } else if (opts.defaultSubLang === 'forced') {
            const forcedTrack = tracks.find((t) => t.type === 'sub' && (t.forced || String(t.title || '').toLowerCase().includes('forced')));
            const targetSid = forcedTrack ? forcedTrack.id : 'no';
            await this.setProperty('sid', targetSid);
            this.state.sid = forcedTrack ? forcedTrack.id : false;
            this.emit('sid', this.state.sid);
          } else {
            const subMatch = tracks.find((t) => t.type === 'sub' && matchLang(t, opts.defaultSubLang));
            if (subMatch) {
              await this.setProperty('sid', subMatch.id);
              this.state.sid = subMatch.id;
              this.emit('sid', subMatch.id);
            }
          }
        }
        // Re-sync track-list selection flags so UI highlights match immediately
        if (gen !== this.loadGeneration) return;
        const refreshedTracks = await this.getProperty('track-list').catch(() => null);
        if (gen !== this.loadGeneration) return;
        if (Array.isArray(refreshedTracks)) {
          this.state.tracks = refreshedTracks;
          this.emit('tracks', refreshedTracks);
        }
      } catch {
        // Non-fatal option restoration error
      }
    }

    if (gen !== this.loadGeneration) return;
    this.emit('file-loaded', { ...this.state });
  }

  command(args, timeoutMs = 2500) {
    if (!Array.isArray(args) || args.length === 0 || !ALLOWED_COMMANDS.has(args[0])) {
      return Promise.reject(new Error(`Disallowed MPV command: ${Array.isArray(args) ? args[0] : ''}`));
    }
    if (!this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('MPV IPC not connected'));
    }
    const id = this.reqId++;
    const payload = JSON.stringify({ command: args, request_id: id }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          const cmdName = Array.isArray(args) ? args[0] : 'cmd';
          this._log('warn', `MPV IPC timeout (${timeoutMs}ms) on ${cmdName}`);
          reject(new Error(`MPV IPC timeout: ${cmdName}`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.write(payload, (err) => {
          if (err && this.pending.has(id)) {
            clearTimeout(timer);
            this.pending.delete(id);
            reject(err);
          }
        });
      } catch (err) {
        if (this.pending.has(id)) {
          clearTimeout(timer);
          this.pending.delete(id);
        }
        reject(err);
      }
    });
  }

  getProperty(name) {
    return this.command(['get_property', name]);
  }

  setProperty(name, value) {
    return this.command(['set_property', name, value]);
  }

  async ensureAlive() {
    if (!this.proc || this.proc.killed || this.proc.exitCode !== null || !this.socket || this.socket.destroyed) {
      if (this.wid && !this.disposed) {
        this.profileIndex = 0;
        if (!this.spawnPromise) {
          this.spawnPromise = this._spawnWithFallback().finally(() => {
            this.spawnPromise = null;
          });
        }
        await this.spawnPromise;
      }
    }
  }

  async loadFile(filePath, options = {}) {
    const check = security.isAllowedLocalMediaPath(filePath, security.VIDEO_EXT_SET);
    if (!check.ok) {
      throw new Error(`Rejected media path: ${check.error}`);
    }
    const safePath = check.resolved;
    await this.ensureAlive();
    this.loadGeneration++;
    this.eofSentForGeneration = -1;
    this.state.eofReached = false;
    this.state.rotate = 0;
    this.state.abLoopA = null;
    this.state.abLoopB = null;
    this.state.timePos = security.clampNumber(options.startSeconds, 0, 60 * 60 * 24, 0);
    this.state.duration = 0;
    this.state.tracks = [];
    this.state.aid = null;
    this.state.sid = null;
    this.state.videoParams = null;
    this.pendingLoadOptions = {
      ...options,
      volume: typeof options.volume === 'number' ? Math.round(security.clampNumber(options.volume, 0, 200, 100)) : undefined,
      speed: typeof options.speed === 'number' ? security.clampNumber(options.speed, 0.25, 3.0, 1) : undefined,
      gamma: typeof options.gamma === 'number' ? Math.round(security.clampNumber(options.gamma, 0, 25, 0)) : undefined,
      subScale: typeof options.subScale === 'number' ? security.clampNumber(options.subScale, 0.5, 2.0, 1.0) : undefined
    };

    await this.setProperty('video-rotate', 0).catch(() => {});
    await this.setProperty('ab-loop-a', 'no').catch(() => {});
    await this.setProperty('ab-loop-b', 'no').catch(() => {});
    if (typeof this.pendingLoadOptions.volume === 'number') {
      await this.setProperty('volume', this.pendingLoadOptions.volume).catch(() => {});
    }
    if (typeof this.pendingLoadOptions.mute === 'boolean') {
      await this.setProperty('mute', this.pendingLoadOptions.mute).catch(() => {});
    }
    await this.setLoopFile(Boolean(this.pendingLoadOptions.loopFile)).catch(() => {});

    if (this.state.timePos > 1) {
      await this.setProperty('start', String(this.state.timePos)).catch(() => {});
    } else {
      await this.setProperty('start', 'none').catch(() => {});
    }

    await this.setProperty('pause', false).catch(() => {});
    await this.command(['loadfile', safePath, 'replace'], 5000);
  }

  async stop() {
    this.loadGeneration = 0;
    this.eofSentForGeneration = -1;
    this.state.eofReached = false;
    this.state.rotate = 0;
    this.state.abLoopA = null;
    this.state.abLoopB = null;
    this.state.loopFile = false;
    this.pendingLoadOptions = null;
    if (this.socket && !this.socket.destroyed) {
      await this.setProperty('loop-file', 'no').catch(() => {});
      await this.setProperty('video-rotate', 0).catch(() => {});
      await this.setProperty('ab-loop-a', 'no').catch(() => {});
      await this.setProperty('ab-loop-b', 'no').catch(() => {});
      await this.command(['stop']).catch(() => {});
    }
  }

  _isAtEof() {
    if (this.state.eofReached) return true;
    if (this.state.duration > 1 && this.state.timePos >= this.state.duration - 0.35) {
      return true;
    }
    return false;
  }

  async togglePause() {
    if (this.state.paused && this._isAtEof()) {
      this.state.eofReached = false;
      this.eofSentForGeneration = -1;
      await this.command(['seek', 0, 'absolute']).catch(() => {});
      await this.setProperty('pause', false).catch(() => {});
      return;
    }
    await this.command(['cycle', 'pause']);
  }

  async setPaused(paused) {
    const flag = Boolean(paused);
    if (!flag && this._isAtEof()) {
      this.state.eofReached = false;
      this.eofSentForGeneration = -1;
      await this.command(['seek', 0, 'absolute']).catch(() => {});
    }
    await this.setProperty('pause', flag);
  }

  async seekAbsolute(seconds) {
    const target = Math.max(0, Number(seconds) || 0);
    if (this.state.duration <= 0 || target < this.state.duration - 0.5) {
      this.state.eofReached = false;
      this.eofSentForGeneration = -1;
    }
    await this.command(['seek', target, 'absolute']);
  }

  async seekRelative(deltaSeconds) {
    const delta = Number(deltaSeconds) || 0;
    if (delta < 0) {
      this.state.eofReached = false;
      this.eofSentForGeneration = -1;
    }
    await this.command(['seek', delta, 'relative']);
  }

  async setVolume(vol) {
    const clamped = Math.max(0, Math.min(200, Math.round(Number(vol) || 0)));
    await this.setProperty('volume', clamped);
  }

  async setMute(muted) {
    await this.setProperty('mute', Boolean(muted));
  }

  async toggleMute() {
    await this.command(['cycle', 'mute']);
  }

  async setSpeed(speed) {
    const val = Math.max(0.25, Math.min(3.0, Number(speed) || 1));
    await this.setProperty('speed', val);
  }

  async setAudioTrack(id) {
    await this.setProperty('aid', id);
  }

  async setSubtitleTrack(id) {
    if (id === 'no' || id === false || id === null || id === 0) {
      await this.setProperty('sid', 'no');
    } else {
      await this.setProperty('sid', id);
      // Re-apply subtitle scale & ASS override when switching subtitle tracks
      await this.setProperty('sub-ass-override', 'scale').catch(() => {});
      await this.setProperty('sub-scale', this.state.subScale || 1.0).catch(() => {});
    }
  }

  async addExternalSubtitle(subPath) {
    const check = security.isAllowedLocalMediaPath(subPath, security.SUB_EXT_SET);
    if (!check.ok) {
      throw new Error(`Rejected subtitle path: ${check.error}`);
    }
    await this.command(['sub-add', check.resolved, 'select']);
    await this.setProperty('sub-ass-override', 'scale').catch(() => {});
    await this.setProperty('sub-scale', this.state.subScale || 1.0).catch(() => {});
  }

  async setSubtitleScale(scale) {
    const clamped = Math.max(0.4, Math.min(2.5, Math.round((Number(scale) || 1.0) * 100) / 100));
    this.state.subScale = clamped;
    await this.setProperty('sub-ass-override', 'scale').catch(() => {});
    await this.setProperty('sub-scale', clamped);
  }

  async setGamma(val) {
    // Gentle dark-scene gamma lift (0..+25). Keep MPV brightness strictly at 0!
    const clamped = Math.max(0, Math.min(25, Math.round(Number(val) || 0)));
    this.state.gamma = clamped;
    await this.setProperty('gamma', clamped);
  }

  async setRotate(deg) {
    const norm = ((Math.round(Number(deg) || 0) % 360) + 360) % 360;
    this.state.rotate = norm;
    await this.setProperty('video-rotate', norm);
  }

  async setDialogueNormalizer(enabled) {
    const flag = Boolean(enabled);
    this.state.dialogueNormalizer = flag;
    if (flag) {
      await this.setProperty('af', 'lavfi=[dynaudnorm=f=150:g=15:p=0.95]');
    } else {
      await this.setProperty('af', '');
    }
  }

  async setAbLoop(a, b) {
    if (typeof a === 'number' && Number.isFinite(a)) {
      this.state.abLoopA = a;
      await this.setProperty('ab-loop-a', a);
    } else {
      this.state.abLoopA = null;
      await this.setProperty('ab-loop-a', 'no');
    }
    if (typeof b === 'number' && Number.isFinite(b)) {
      this.state.abLoopB = b;
      await this.setProperty('ab-loop-b', b);
    } else {
      this.state.abLoopB = null;
      await this.setProperty('ab-loop-b', 'no');
    }
  }

  async setLoopFile(enabled) {
    const flag = Boolean(enabled);
    this.state.loopFile = flag;
    if (flag) {
      this.state.eofReached = false;
      this.eofSentForGeneration = -1;
    }
    await this.setProperty('loop-file', flag ? 'inf' : 'no');
  }

  async takeScreenshot(outPath) {
    if (typeof outPath !== 'string' || !outPath.trim()) {
      throw new Error('Invalid screenshot path');
    }
    const resolved = path.resolve(outPath);
    if (this.allowedScreenshotsDir && !security.isPathInsideDir(resolved, this.allowedScreenshotsDir, false)) {
      throw new Error('Screenshot target outside allowed screenshots directory');
    }
    if (path.extname(resolved).toLowerCase() !== '.png') {
      throw new Error('Screenshot must be a PNG file');
    }
    await this.command(['screenshot-to-file', resolved, 'video'], 5000);
    return resolved;
  }

  async frameStep() {
    await this.command(['frame-step']);
  }

  async setScreenMode({ display = 'fit', aspect = 'default' }) {
    if (display === 'stretch') {
      await this.setProperty('keepaspect', false);
      await this.setProperty('panscan', 0.0);
    } else if (display === 'crop') {
      await this.setProperty('keepaspect', true);
      await this.setProperty('panscan', 1.0);
    } else {
      await this.setProperty('keepaspect', true);
      await this.setProperty('panscan', 0.0);
    }

    if (!aspect || aspect === 'default') {
      await this.setProperty('video-aspect-override', -1);
    } else {
      await this.setProperty('video-aspect-override', aspect);
    }
  }

  _rejectAllPending(err) {
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  _cleanupCurrentProcess() {
    const sock = this.socket;
    const proc = this.proc;
    this.socket = null;
    this.proc = null;
    if (sock && !sock.destroyed) {
      try { sock.write(JSON.stringify({ command: ['quit'] }) + '\n'); } catch {}
      try { sock.destroy(); } catch {}
    }
    if (proc && proc.pid && proc.exitCode === null) {
      try { proc.kill('SIGKILL'); } catch {}
      if (process.platform === 'win32') {
        // Non-blocking fallback only while exitCode is null (M24)
        const pid = Number(proc.pid);
        if (Number.isInteger(pid) && pid > 0) {
          setTimeout(() => {
            if (proc.exitCode === null) {
              execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, timeout: 2000 }, () => {});
            }
          }, 150);
        }
      }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this._rejectAllPending(new Error('Disposed'));
    this._cleanupCurrentProcess();
  }
}

module.exports = MpvController;
