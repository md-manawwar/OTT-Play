const fs = require('fs');
const path = require('path');
const os = require('os');

const MAX_LOG_BYTES = 2 * 1024 * 1024; // ~2 MB rolling cap
let logFilePath = null;
let initialized = false;

function resolveLogDir(electronApp) {
  try {
    if (electronApp && typeof electronApp.getPath === 'function') {
      return path.join(electronApp.getPath('userData'), 'logs');
    }
  } catch {}
  return path.join(os.tmpdir(), 'ott-play-logs');
}

function init(electronApp) {
  if (initialized && logFilePath) return logFilePath;
  const dir = resolveLogDir(electronApp);
  try {
    fs.mkdirSync(dir, { recursive: true });
    logFilePath = path.join(dir, 'ott-play-debug.log');
    initialized = true;
    write('INFO', 'logger', `Initialized debug log at ${logFilePath}`);
  } catch {
    logFilePath = null;
  }
  return logFilePath;
}

function getLogPath() {
  return logFilePath;
}

function rotateIfNeeded() {
  if (!logFilePath) return;
  try {
    if (fs.existsSync(logFilePath)) {
      const stat = fs.statSync(logFilePath);
      if (stat.size >= MAX_LOG_BYTES) {
        const backup = `${logFilePath}.1`;
        try {
          if (fs.existsSync(backup)) fs.unlinkSync(backup);
        } catch {}
        fs.renameSync(logFilePath, backup);
      }
    }
  } catch {}
}

function formatDetail(detail) {
  if (detail === undefined || detail === null) return '';
  if (detail instanceof Error) {
    return ` | ${detail.message}${detail.stack ? ` :: ${detail.stack.split('\n').slice(1, 3).join(' ')}` : ''}`;
  }
  if (typeof detail === 'object') {
    try {
      return ` | ${JSON.stringify(detail)}`;
    } catch {
      return ` | ${String(detail)}`;
    }
  }
  return ` | ${String(detail)}`;
}

function write(level, scope, message, detail) {
  if (!logFilePath) return;
  try {
    rotateIfNeeded();
    const ts = new Date().toISOString();
    const line = `[${ts}] [${level}] [${scope}] ${message}${formatDetail(detail)}\n`;
    fs.appendFile(logFilePath, line, 'utf8', () => {});
  } catch {}
}

module.exports = {
  init,
  getLogPath,
  info: (scope, msg, detail) => write('INFO', scope, msg, detail),
  warn: (scope, msg, detail) => write('WARN', scope, msg, detail),
  error: (scope, msg, detail) => write('ERROR', scope, msg, detail)
};
