# Releasing OTT Play

Every published version of **OTT Play** stays permanently archived on GitHub Releases so users can always roll back.

## Release Checklist

1. **Ensure a clean working tree**
   ```powershell
   git status
   ```
   Do not build or release from uncommitted changes.

2. **Bump version (syncs `package.json` and `package-lock.json`)**
   ```powershell
   npm version patch   # or minor / major
   ```
   Keep `"appId": "com.ottplay.desktop"` unchanged so NSIS upgrades existing installations in place.

3. **Clean install, lint, test, and verify MPV hashes**
   ```powershell
   npm ci
   npm run lint
   npm test
   npm run verify:mpv
   ```
   Confirm `resources/bin/mpv.exe` and `resources/bin/d3dcompiler_43.dll` match the pinned SHA-256 hashes in `scripts/verify-mpv.js` and `THIRD-PARTY-NOTICES.md`.

4. **Build (and sign if certificate configured)**
   ```powershell
   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
   npm run build
   ```
   Optional signing: provide `CSC_LINK` and `CSC_KEY_PASSWORD` in your environment (or CI secrets).

5. **Generate the SHA-256 checksum file**
   ```powershell
   $hash = (Get-FileHash "dist\OTT-Play-Setup.exe" -Algorithm SHA256).Hash.ToLower()
   "$hash  OTT-Play-Setup.exe" | Set-Content -Path "dist\OTT-Play-Setup.exe.sha256" -Encoding ascii
   ```
   > **Important:** The in-app updater refuses to install any release that is missing `OTT-Play-Setup.exe.sha256`.

6. **Smoke test on a clean Windows 10/11 (x64) machine / VM**
   - Fresh install → launch → play video → seek/PiP/Sleep Timer → Library add/rename/Recycle Bin trash → Check for Updates.
   - Upgrade test over previous version (verify Library & Settings persist).
   - Uninstall test (verify shortcuts/registry cleanup).

7. **Commit only intended source/metadata files, tag, and push**
   ```powershell
   git add package.json package-lock.json CHANGELOG.md
   git commit -m "Release v1.1.0"
   git tag -a v1.1.0 -m "OTT Play v1.1.0"
   git push origin main --tags
   ```

8. **Publish a new GitHub Release (with `.sha256` checksum asset)**
   ```powershell
   gh release create v1.1.0 "dist/OTT-Play-Setup.exe" "dist/OTT-Play-Setup.exe.sha256" --title "OTT Play v1.1.0" --notes-file release-notes.md --latest
   ```
   Never delete, rename, or overwrite older tags or releases (`v1.0.0`, etc.).
