<p align="center">
  <img src="icon.png" alt="OTT Play Logo" width="112" height="112" />
</p>

<h1 align="center">OTT Play</h1>

<p align="center">
  A modern, standalone <strong>offline Windows desktop video player</strong> powered by <strong>Electron</strong> and bundled <strong>MPV</strong> — featuring an OTT-style folder library, 200% audio boost, Loop &amp; Sleep Timer, rounded Always-on-Top PiP, and VLC-style keyboard shortcuts.
</p>

<p align="center">
  <a href="https://github.com/md-manawwar/OTT-Play/releases/latest"><strong>⬇ Download Latest Installer</strong></a>
  &nbsp;&bull;&nbsp;
  <a href="https://github.com/md-manawwar/OTT-Play/releases">All Releases / Rollback</a>
  &nbsp;&bull;&nbsp;
  <a href="https://github.com/md-manawwar/OTT-Play/issues">Report an Issue</a>
</p>

---

## Download & Rollback

- **Latest Release:** [Download `OTT-Play-Setup.exe`](https://github.com/md-manawwar/OTT-Play/releases/latest)
  Universal Windows 10/11 (x64) installer with portable MPV and all codecs bundled — no external players or codec packs needed.
- **All Versions / Rollback:** [Browse all GitHub Releases](https://github.com/md-manawwar/OTT-Play/releases)
  Every published version remains archived permanently. If a newer version introduces an issue, open **Settings (`Ctrl+P`) → All Releases / Older Versions** inside the app to download any previous installer.

---

## Key Features

- **Bundled Portable MPV Engine (26 Formats):** Plays `.mkv`, `.mp4`, `.avi`, `.mov`, `.webm`, `.wmv`, `.flv`, `.m4v`, `.ts`, `.mts`, `.m2ts`, `.mpg`, `.mpeg`, `.3gp`, `.3g2`, `.ogv`, `.ogm`, `.vob`, `.asf`, `.f4v`, `.divx`, `.rmvb`, `.rm`, `.mxf`, `.wtv`, and `.dv` with hardware decoding (`--hwdec=auto-copy`) and automatic software fallback.
- **Dual-Audio & Subtitles:** Live switching for embedded multi-language audio tracks (AAC, AC3, E-AC3/DD+, DTS, FLAC, Opus, Vorbis, PCM) and embedded/external subtitles (`.srt`, `.ass`/`.ssa`, `.vtt`, PGS, VobSub), live subtitle scaling (`50%–200%`), crisp white `CC OFF` vs orange `CC ON` indicator, and global default language settings.
- **200% Audio Boost & Dialogue Normalizer:** VLC-style volume slider up to `200%` (with amber-red boost indicator) plus real-time `dynaudnorm` Dialogue Normalizer for loud, clear voices on 5.1 surround movies downmixed to stereo laptop speakers.
- **Folder-by-Folder Playlist Library:** Netflix/Hotstar-inspired dark-orange UI (`#0f0f0f` / `#ff8c00`) with natural episode sorting (`EP01`, `EP02`, ..., `EP10`), auto-generated thumbnails, **Continue Watching** row with dynamic scroll arrows, exact timestamp/track resume, and a confirmation modal before removing folders (never deletes files on disk).
- **Automatic `All Videos` Discovery:** Automatically scans your laptop drives in the background without manual folder setup, strictly skips Windows hidden/system files and folders (`FILE_ATTRIBUTE_HIDDEN`/`SYSTEM`), separates non-hidden `AppData\Local` & `AppData\Roaming` media into its own **App Data** tab, supports smart category filters (`Movies`, `Episodes`, `Clips / Shorts`, `Duplicates`), collapsible **By Folder** grouping, **Hide Folder**, **Select Mode**, safe locked-extension **Rename** (with optional sibling subtitle rename), and **bulk Move to Windows Recycle Bin**.
- **Loop & Sleep Timer:**
  - **Loop (`L`):** Cycles `Off → Loop One → Loop All` independently from **Auto-Next** and **A–B Loop (`Shift+L`)**.
  - **Sleep Timer (`Alt+T`):** Clean glass popup with presets (`Off`, `End of Video`, `15–120 min`), custom `1–480 min` timer, action choice (`Pause Video`, `Return to Home`, `Close OTT Play`), optional `10s` audio fade-out (safely restores saved volume!), `+5 min`, and `Cancel Timer`. **End of Video** strictly overrides `Loop One` and `Auto-Next`.
- **Always-on-Top Rounded PiP:** True `HWND_TOPMOST` mini-player with real Win32 rounded corners, aspect-ratio-locked 8-direction resizing, and smooth playback controls.
- **Video-Only Brightness & 20%/80% Wheel Split:** Scrolling the left `20%` of the video adjusts video-only dimming (`10%–100%`) and gentle gamma boost (`100%–150%`) without touching your Windows system brightness; scrolling the right `80%` adjusts volume (`0%–200%`).
- **Fast Seek Bar Hover Preview:** Persistent headless MPV preview worker for snappy, cached scrubbing thumbnails with zero playback stutter.
- **Lockstep Window Dragging & Windows Integration:** Smoothly drag the unmaximized window from empty header/background areas on Home or directly over the Player canvas (`6px` threshold preserves click/double-click/wheel gestures). Registers cleanly in Windows 10/11 **"Open with"** without hijacking your default player.
- **Built-in Stability & Diagnostics:** Rolling debug log (`<userData>/logs/ott-play-debug.log`), strict MPV IPC timeouts, automatic crash recovery, clickable remaining/total time toggle, and safe in-app GitHub Releases update checker.

---

## Keyboard Shortcuts (VLC-Matched)

| Category | Shortcut | Action |
|---|---|---|
| **Playback** | `Space` | Play / Pause (restarts from `0:00` at EOF) |
| | `S` | Stop & return to Home |
| | `Shift + S` | Save PNG screenshot (`Pictures\OTT Play Screenshots`) |
| | `E` / `T` | Next frame / Show time & duration HUD |
| **Seek** | `←` / `→` | Seek −10s / +10s |
| | `Shift + ←` / `→` | Seek −3s / +3s |
| | `Ctrl + ←` / `→` | Seek −60s / +60s |
| **Audio & Subs** | `↑` / `↓` | Volume +5% / −5% (`0%–200%`) |
| | `M` | Mute / Unmute |
| | `B` / `Ctrl + B` | Cycle audio track / Toggle Dialogue Normalizer |
| | `V` / `Shift + V` | Cycle subtitle track / Toggle subtitles On/Off |
| | `Alt + S` | Load external `.srt` / `.ass` subtitle |
| **View & Speed** | `[` / `]` / `=` | Decrease / Increase speed (`0.25x–3x`) / Reset `1x` |
| | `A` / `C` | Cycle aspect ratio / Cycle Fit, Crop, Stretch |
| | `R` / `Shift + R` | Rotate video +90° / −90° |
| | `F` / `Alt + P` | Toggle Fullscreen / Picture-in-Picture |
| | `Ctrl+Shift+↑/↓` | Video-only brightness ±5% |
| **Playlist & Extras** | `N` / `P` | Next / Previous video |
| | `L` / `Shift + L` | Cycle Loop (`Off`/`One`/`All`) / A–B Loop |
| | `Ctrl + L` | Toggle Episodes / Playlist drawer |
| | `I` / `Alt + T` | Skip Intro / Sleep Timer |
| | `Ctrl + P` / `F1` | Settings / Keyboard Shortcuts cheat sheet |
| | `Ctrl + Q` | Quit OTT Play |

---

## Build from Source

### Prerequisites
- Windows 10/11 (x64)
- Node.js 18+ and npm
- Portable Windows x64 **MPV** binary (`mpv.exe` and `d3dcompiler_43.dll`) — kept out of git history due to binary size.

### Steps
```powershell
# 1. Clone repository
git clone https://github.com/md-manawwar/OTT-Play.git
cd OTT-Play

# 2. Install dependencies
npm install

# 3. Place portable Windows x64 MPV binaries into resources/bin/
#    Required files:
#      resources/bin/mpv.exe
#      resources/bin/d3dcompiler_43.dll

# 4. Run in development mode
npm start

# 5. Build the universal NSIS setup installer (dist/OTT-Play-Setup.exe)
npm run build
```

---

## License & Third-Party Notices

- **OTT Play source code:** Released under the [MIT License](LICENSE) — Copyright (c) 2026 Md Manawwar.
- **Third-Party Software:**
  - Built with [Electron](https://www.electronjs.org/) (MIT License) and [koffi](https://koffi.dev/) (MIT License).
  - Packaged Windows releases bundle portable [MPV](https://mpv.io/) and [FFmpeg](https://ffmpeg.org/) binaries under their respective open-source licenses (GPLv2+ / LGPLv2.1+). See the [MPV copyright documentation](https://github.com/mpv-player/mpv/blob/master/Copyright) for full details.
