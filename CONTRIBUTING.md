# Contributing to OTT Play

Thanks for helping improve **OTT Play**!

## Development Setup

- **OS:** Windows 10/11 (x64)
- **Node.js:** 22 LTS (see `.nvmrc`)
- **Portable MPV binary:** Place Windows x64 `mpv.exe` and `d3dcompiler_43.dll` inside `resources/bin/`. Verify checksums with `npm run verify:mpv` before building.

```bash
npm ci
npm run lint
npm test
npm run pack
```

## Guidelines

1. Keep changes focused and minimal; avoid unrelated reformatting.
2. Never commit `resources/bin/`, `dist/`, `node_modules/`, personal configs, logs, or test media.
3. Validate all IPC payloads in `src/main/security.js` / `src/main/main.js` before touching disk or spawning MPV.
4. Keep `src/renderer/index.html` compatible with the strict CSP (`style-src 'self'`, no inline scripts or inline `style=` attributes).
5. Run `npm run lint` and `npm test` before opening a pull request.
