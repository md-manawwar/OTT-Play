<p align="center">
  <img src="build/icon.png" alt="OTT Play Logo" width="112" height="112" />
</p>

<h1 align="center">OTT Play</h1>

<p align="center">
  A modern, standalone <strong>offline Windows 10/11 (x64) desktop video player</strong> powered by <strong>Electron</strong> and bundled <strong>MPV</strong> — featuring an OTT-style folder library, 200% audio boost, Loop &amp; Sleep Timer, rounded Always-on-Top PiP, and VLC-style keyboard shortcuts.
</p>

<p align="center">
  <a href="https://github.com/md-manawwar/OTT-Play/releases/latest"><strong>⬇ Download Latest Installer</strong></a>
  &nbsp;&bull;&nbsp;
  <a href="https://github.com/md-manawwar/OTT-Play/releases">All Releases / Rollback</a>
  &nbsp;&bull;&nbsp;
  <a href="https://github.com/md-manawwar/OTT-Play/issues">Report an Issue</a>
</p>

---

## System Requirements

- **Operating System:** Windows 10 or Windows 11 (**x64** only)
- **External codecs/players:** Not required for formats supported by the bundled portable MPV/FFmpeg build

## Download, Verify & Rollback

- **Latest Release:** [Download `OTT-Play-Setup.exe`](https://github.com/md-manawwar/OTT-Play/releases/latest)
- **Windows SmartScreen Note:** Releases are currently unsigned. If Windows Defender SmartScreen displays *"Windows protected your PC"*, verify the downloaded installer's SHA-256 checksum first, then click **More info → Run anyway** only if it matches the release `.sha256` file:
  ```powershell
  Get-FileHash .\OTT-Play-Setup.exe -Algorithm SHA256
  ```
- **All Versions / Rollback:** [Browse all GitHub Releases](https://github.com/md-manawwar/OTT-Play/releases)
  Open **Settings (`Ctrl+P`) → All Releases / Older Versions** inside the app to download any previous installer.

> **Screenshots:** _TODO — add real screenshots of the Home Library, All Videos, Video Player, and PiP mode._

---

## Key Features

- **Bundled Portable MPV Engine (26 Container Extensions):** Plays `.mkv`, `.mp4`, `.avi`, `.mov`, `.webm`, `.wmv`, `.flv`, `.m4v`, `.ts`, `.mts`, `.m2ts`, `.mpg`, `.mpeg`, `.3gp`, `.3g2`, `.ogv`, `.ogm`, `.vob`, `.asf`, `.f4v`, `.divx`, `.rmvb`, `.rm`, `.mxf`, `.wtv`, and `.dv` with hardware decoding (`--hwdec=auto-copy`) and automatic software fallback.
- **Dual-Audio & Subtitles:** Live switching for embedded multi-language audio tracks and embedded/external subtitles (`.srt`, `.ass`/`.ssa`, `.vtt`, PGS, VobSub), live subtitle scaling (`50%–200%`), crisp white `CC OFF` vs orange `CC ON` indicator, and global default language settings.
- **200% Audio Boost & Dialogue Normalizer:** VLC-style volume slider up to `200%` plus real-time `dynaudnorm` Dialogue Normalizer for clearer voices on stereo laptop speakers.
- **Folder-by-Folder Playlist Library:** Dark-orange UI (`#0f0f0f` / `#ff8c00`) with natural episode sorting (`EP01`…`EP10`), auto-generated thumbnails, **Continue Watching** row with dynamic scroll arrows, exact timestamp/track resume, and a confirmation modal before removing folders.
- **`All Videos` Discovery (Opt-In):** Scans selected drives/folders locally in the background after first-run consent, strictly skips Windows hidden/system files and folders (fail-closed), keeps `AppData` discovery opt-in inside **Settings** and isolated in its own **App Data** tab, supports category filters (`Movies`, `Episodes`, `Clips / Shorts`, `Duplicates` with partial SHA-256 verification), collapsible **By Folder** grouping, **Select Mode**, safe locked-extension **Rename**, and **bulk Move to Windows Recycle Bin**.
- **Loop & Sleep Timer:** Loop (`L`: `Off → Loop One → Loop All`), A–B Loop (`Shift+L`), and Sleep Timer (`Alt+T`: presets, custom `1–480 min`, `End of Video`, action choice, optional 10s fade-out with volume restore).
- **Always-on-Top Rounded PiP:** True `HWND_TOPMOST` mini-player with rounded corners and aspect-ratio-locked 8-direction resizing.
- **Video-Only Brightness & 20%/80% Wheel Split:** Left `20%` adjusts video-only dimming (`10%–100%`) and gentle gamma boost (`100%–150%`) without modifying Windows system brightness; right `80%` adjusts volume (`0%–200%`).
- **Fast Seek Bar Hover Preview:** Persistent headless MPV preview worker for cached scrubbing thumbnails.

---

## Privacy & Security

- **No telemetry or analytics.** OTT Play never uploads watch history, filenames, or paths anywhere.
- **Local-only scanning.** Whole-PC scanning in **All Videos** runs strictly locally and requires explicit first-run consent; `AppData` scanning is disabled by default.
- **Network access:** Only used when you click **Check for Updates** or **Download Update**, connecting strictly to GitHub HTTPS hosts (`github.com`, `api.github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`). Downloaded installers require a matching `.sha256` checksum asset before execution.
- **Local data location:** Config, thumbnails, previews, and rolling debug logs live in `%APPDATA%\OTT Play\`. Uninstalling does not delete your videos or saved preferences (`deleteAppDataOnUninstall: false`). Delete that folder manually if you want to remove all app data.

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

## Troubleshooting / FAQ

- **Video stays black or stutters:** OTT Play automatically falls back across `d3d11-flip-hwdec-copy → d3d11-flip-swdec → opengl-win → direct3d-sw`. Check `%APPDATA%\OTT Play\logs\ott-play-debug.log` for active profile details.
- **Update says checksum missing:** Older releases without an attached `OTT-Play-Setup.exe.sha256` file cannot be auto-installed by the hardened updater; click **View Release** to download and verify manually.
- **Where are my screenshots saved?** `%USERPROFILE%\Pictures\OTT Play Screenshots`.

---

## Build from Source

### Prerequisites
- Windows 10/11 (x64)
- **Node.js 22 LTS** (see `.nvmrc`) and npm
- Portable Windows x64 **MPV** binaries placed in `resources/bin/` (not committed to git):
  - `mpv.exe` — tested locally with `mpv v0.42.0-269-gafd386480` (SHA-256: `AD41D7A5ABC4369337A73C22A3B4189807B0B234153C9A93FB252273596C9949`)
  - `d3dcompiler_43.dll` (SHA-256: `4B074A3976399DC735484F5D43D04B519B7BDEE8AC719D9AB8ED6BD4E6BE0345`)

### Steps
```powershell
git clone https://github.com/md-manawwar/OTT-Play.git
cd OTT-Play
npm ci
npm run verify:mpv
npm run lint
npm test
npm run pack
npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [RELEASING.md](RELEASING.md), and [SECURITY.md](SECURITY.md) for more details.

---

## License & Third-Party Notices

- **OTT Play source code:** Released under the [MIT License](LICENSE) — Copyright (c) 2026 Md Manawwar.
- **Third-Party Software:** See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for Electron, `koffi`, MPV, and FFmpeg notices and checksums.
