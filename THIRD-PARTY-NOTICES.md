# Third-Party Notices

OTT Play's own source code is licensed under the **MIT License** (see `LICENSE`).
Packaged builds of OTT Play incorporate or bundle the following third-party software:

## Core Runtime & Dependencies
- **Electron** (`^45.x`) — MIT License — https://www.electronjs.org/
  - Includes **Chromium** (BSD-style / multi-license) and **Node.js** (MIT License).
- **koffi** (`^3.5.1`) — MIT License — https://koffi.dev/
  - Includes `@koromix/*` native addon binaries.
- **NSIS (Nullsoft Scriptable Install System)** — zlib/libpng License — https://nsis.sourceforge.io/

## Bundled Portable Media Binaries (Windows x64 Releases)
The following binaries are bundled in `resources/bin/` of packaged releases (not committed to git):

- **`mpv.exe`**
  - **Version:** `mpv v0.42.0-269-gafd386480` (built Dec 7 2026 00:13:17)
  - **Bundled libraries:** `libplacebo v7.408.0`, `FFmpeg N-129634-g20ecb7c5b` (`libavcodec 63.29.101`, `libavdevice 63.6.100`, `libavfilter 12.12.101`)
  - **SHA-256:** `AD41D7A5ABC4369337A73C22A3B4189807B0B234153C9A93FB252273596C9949`
  - **Upstream source & license:** TODO — verify exact build variant (GPLv2+ or LGPLv2.1+) and insert the exact Windows build release URL used when downloading `mpv.exe`.
    - MPV project & copyright: https://github.com/mpv-player/mpv/blob/master/Copyright
    - FFmpeg license/legal: https://ffmpeg.org/legal.html
- **`d3dcompiler_43.dll`**
  - **SHA-256:** `4B074A3976399DC735484F5D43D04B519B7BDEE8AC719D9AB8ED6BD4E6BE0345`
  - **Notice:** DirectX HLSL Compiler redistributable shipped with portable Windows MPV builds (Microsoft Software License Terms).
