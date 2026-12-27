const fs = require('fs');
const path = require('path');
const security = require('./security');

const MAX_LOG_BYTES = 2 * 1024 * 1024; // ~2 MB rolling cap
const MAX_PREINIT_LINES = 50;

let logFilePath = null;
let initialized = false;
let currentSizeBytes = 0;
let writeQueue = [];
let writing = false;
let preInitBuffer = [];

function resolveLogDir(electronApp) {
  if (electronApp && typeof electronApp.getPath === 'function') {
    return path.join(electronApp.getPath('userData'), 'logs');
  }
  return null;
}

function sanitizeLinePart(val) {
  const s = typeof val === 'string' ? val : String(val ?? '');
  // Strip CR/LF to prevent forged log lines (M14) and redact user home path
  return security.redactHomePath(s.replace(/[\r\n]+/g, ' \\n '));
}

function formatDetail(detail) {
  if (detail === undefined || detail === null) return '';
  if (detail instanceof Error) {
    const stack = detail.stack ? ` :: ${detail.stack.split('\n').slice(1, 3).join(' ')}` : '';
    return ` | ${sanitizeLinePart(detail.message + stack)}`;
  }
  if (typeof detail === 'object') {
    try {
      return ` | ${sanitizeLinePart(JSON.stringify(detail))}`;
    } catch {
      return ` | ${sanitizeLinePart(String(detail))}`;
    }
  }
  return ` | ${sanitizeLinePart(String(detail))}`;
}

function drainQueue() {
  if (writing || !logFilePath || writeQueue.length === 0) return;
  writing = true;
  const chunk = writeQueue.join('');
  writeQueue = [];

  try {
    if (currentSizeBytes + Buffer.byteLength(chunk, 'utf8') >= MAX_LOG_BYTES) {
      const backup = `${logFilePath}.1`;
      try {
        if (fs.existsSync(backup)) fs.unlinkSync(backup);
      } catch {}
      try {
        if (fs.existsSync(logFilePath)) fs.renameSync(logFilePath, backup);
      } catch {}
      currentSizeBytes = 0;
    }
  } catch {}

  fs.appendFile(logFilePath, chunk, 'utf8', (err) => {
    if (!err) currentSizeBytes += Buffer.byteLength(chunk, 'utf8');
    writing = false;
    if (writeQueue.length > 0) drainQueue();
  });
}

function init(electronApp) {
  if (initialized && logFilePath) return logFilePath;
  let dir = null;
  try {
    dir = resolveLogDir(electronApp);
  } catch {
    dir = null;
  }
  if (!dir) return null; // Never fall back to predictable shared os.tmpdir() (M14)

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    logFilePath = path.join(dir, 'ott-play-debug.log');
    try {
      currentSizeBytes = fs.existsSync(logFilePath) ? fs.statSync(logFilePath).size : 0;
    } catch {
      currentSizeBytes = 0;
    }
    initialized = true;
    if (preInitBuffer.length > 0) {
      writeQueue.push(...preInitBuffer);
      preInitBuffer = [];
    }
    write('INFO', 'logger', 'Initialized debug log');
  } catch {
    logFilePath = null;
  }
  return logFilePath;
}

function getLogPath() {
  return logFilePath;
}

function write(level, scope, message, detail) {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${level}] [${sanitizeLinePart(scope)}] ${sanitizeLinePart(message)}${formatDetail(detail)}\n`;
  if (!logFilePath) {
    if (preInitBuffer.length < MAX_PREINIT_LINES) preInitBuffer.push(line);
    return;
  }
  writeQueue.push(line);
  drainQueue();
}

module.exports = {
  init,
  getLogPath,
  info: (scope, msg, detail) => write('INFO', scope, msg, detail),
  warn: (scope, msg, detail) => write('WARN', scope, msg, detail),
  error: (scope, msg, detail) => write('ERROR', scope, msg, detail)
};
