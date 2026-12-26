/**
 * Central configuration for OTT Play profile link and GitHub Releases updater.
 *
 * Publishing future updates (keep old tags/releases for rollback):
 * 1. Bump "version" in package.json (e.g. "1.0.0" -> "1.1.0").
 * 2. Run `npm run build` to generate dist/OTT-Play-Setup.exe.
 * 3. Commit, create a new annotated tag `vX.Y.Z`, and push with `--tags`.
 * 4. Publish a new GitHub Release for `vX.Y.Z` with `OTT-Play-Setup.exe` attached.
 */

module.exports = {
  GITHUB_PROFILE_URL: 'https://github.com/md-manawwar',
  GITHUB_REPO: 'md-manawwar/OTT-Play'
};
