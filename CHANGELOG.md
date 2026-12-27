# Changelog

All notable changes to **OTT Play** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.1] - 2026-12-27

### Security
- Removed `webSecurity: false`, enabled `sandbox: true` on both windows, and served cached thumbnails/previews via realpath-contained `ott-media://` custom protocol.
- Enforced strict CSP (including `style-src 'self'` without `'unsafe-inline'`) via both meta tag and main-process `onHeadersReceived`.
- Added navigation/window-open/permission lockdowns and `event.sender === uiWin.webContents` checks across all IPC handlers.
- Added strict IPC validation, SHA-1 `cacheKey` validation, random MPV IPC pipe names, `--no-config --load-scripts=no`, MPV command allowlist, and fail-closed hidden-attribute checks.
- Hardened updater with main-process-owned URL/file state, exact `OTT-Play-Setup.exe` asset match, strict 4-host allowlist, private temp download dir, size caps, proxy support, and mandatory `.sha256` verification.
- Gated automatic PC-wide scanning behind explicit first-run consent and kept `AppData` discovery opt-in.
- Upgraded Electron to `45.8.2` (with `@electron/fuses` integrity flags), replaced `electron-store` v8 with zero-dependency atomic `SafeJsonStore` (`.bak` recovery + v8 config compatibility), pinned local MPV hashes in `scripts/verify-mpv.js`, and added GitHub Actions CI (gated so MPV-less builds never publish), Dependabot, ESLint 9, and `node:test` unit tests.

### Fixed
- Electron 45 Windows `win32u.dll` crash inside `stripWindowCaption` (omitted synchronous `SWP_FRAMECHANGED` on frameless Chromium HWND startup).
- Crash/lifecycle hardening: single-instance `whenReady` guard, bounded exponential-backoff renderer recovery, `playbackGeneration` MPV recovery token, serialized play/stop/rename/trash queue, and idempotent cleanup.
- Duplicate detection verifies partial SHA-256 hashes (head + tail 1 MB) before marking `DUPLICATE` or auto-selecting extra copies; Recycle Bin confirmation lists all selected full paths.
- Async library folder walking with event-loop yields and file caps; stricter episode regex (`Wall E 2` false positive); word-boundary track-language matching; full 160-bit preview cache keys.
- Accessibility & performance: WCAG AA `--text-muted`, `:focus-visible`, modal `Tab`/`Shift+Tab` focus-trap cycling, seek-bar `role="slider"` + arrow/Home/End keys, Escape handling for all modals, 140ms search debounce, delegated `#all-videos-grid` listeners, per-tab search state, reduced-motion/forced-colors queries, and narrow-width breakpoints.
- Unhandled Ctrl/Alt keyboard shortcuts no longer collide with single-key player bindings.

## [1.0.0] - 2026-12-27
- Initial public release of OTT Play for Windows 10/11 (x64) with bundled MPV engine, folder Library, All Videos discovery, dual-audio & subtitles, 200% boost + dialogue normalizer, PiP, Loop, Sleep Timer, VLC-style shortcuts, and GitHub release updater.
