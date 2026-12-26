# Releasing OTT Play

Every published version of **OTT Play** stays permanently archived on GitHub Releases so users can always roll back if a future release introduces an issue.

Follow these 4 steps for every new update:

1. **Bump `"version"` in `package.json`**
   - Update `"version"` using semantic versioning (for example, `"1.0.0"` → `"1.1.0"`).
   - Keep `"appId": "com.ottplay.desktop"` unchanged so NSIS cleanly upgrades existing installations in place.

2. **Build the installer**
   ```powershell
   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
   npm run build
   ```
   Confirm `dist/OTT-Play-Setup.exe` is generated cleanly and smoke-test `dist\win-unpacked\OTT Play.exe`.

3. **Commit, create a new annotated tag, and push**
   ```powershell
   git add -A
   git commit -m "Release v1.1.0"
   git tag -a v1.1.0 -m "OTT Play v1.1.0"
   git push origin main --tags
   ```

4. **Publish a new GitHub Release**
   ```powershell
   gh release create v1.1.0 "dist/OTT-Play-Setup.exe" --title "OTT Play v1.1.0" --notes "Release notes here..." --latest
   ```
   > **Important:** Never delete, rename, or overwrite older tags or releases (`v1.0.0`, etc.). The in-app **Settings → All Releases / Older Versions** link relies on archived releases remaining available for rollback.
