/**
 * Central configuration for OTT Play profile link, GitHub Releases updater,
 * and shared video/subtitle extension lists (single source of truth).
 */

const VIDEO_EXTENSIONS = [
  '.mp4', '.mkv', '.avi', '.webm', '.mov',
  '.m4v', '.ts', '.flv', '.wmv', '.mpg',
  '.mpeg', '.3gp', '.3g2', '.ogv', '.ogm',
  '.vob', '.mts', '.m2ts', '.asf', '.f4v',
  '.divx', '.rmvb', '.rm', '.mxf', '.wtv', '.dv'
];

const SUBTITLE_EXTENSIONS = ['.srt', '.ass', '.ssa', '.vtt', '.sub'];

const PLAYLIST_EXTENSIONS = ['.m3u', '.m3u8', '.pls', '.xspf', '.asx', '.wpl'];

const MAX_TRASH_BATCH = 500;
const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_RESULTS = 20000;
const MAX_LIBRARY_FILES = 15000;
const MAX_INSTALLER_BYTES = 350 * 1024 * 1024; // 350 MB hard cap

module.exports = {
  GITHUB_PROFILE_URL: 'https://github.com/md-manawwar',
  GITHUB_REPO: 'md-manawwar/OTT-Play',
  VIDEO_EXTENSIONS,
  SUBTITLE_EXTENSIONS,
  PLAYLIST_EXTENSIONS,
  MAX_TRASH_BATCH,
  MAX_SCAN_DEPTH,
  MAX_SCAN_RESULTS,
  MAX_LIBRARY_FILES,
  MAX_INSTALLER_BYTES
};
