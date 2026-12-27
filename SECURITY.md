# Security Policy

## Reporting a Vulnerability

Please report security issues privately through **GitHub Security Advisories** (`https://github.com/md-manawwar/OTT-Play/security/advisories/new`) rather than opening a public issue.

Include:
- Affected version (`Help / Settings -> Current version`)
- Clear reproduction steps
- Impact assessment (e.g., IPC validation, path handling, updater, bundled binary)

## Security Boundaries

- Renderer runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, and strict CSP.
- Local thumbnails/previews are served exclusively through the realpath-contained `ott-media://` protocol.
- File deletions use `shell.trashItem` (Windows Recycle Bin) rather than permanent unlinking.
- Updates download only from GitHub HTTPS hosts (`github.com`, `api.github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`) and require a matching `.sha256` checksum asset before execution.
- TODO: Add a PGP key or dedicated security contact email if desired by the maintainer.
