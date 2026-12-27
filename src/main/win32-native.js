const isWin = process.platform === 'win32';

let api = null;

function loadApi() {
  if (!isWin) return null;
  if (api) return api;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const gdi32 = koffi.load('gdi32.dll');
    const kernel32 = koffi.load('kernel32.dll');
    let dwmapi = null;
    try {
      dwmapi = koffi.load('dwmapi.dll');
    } catch {
      dwmapi = null;
    }

    const RECT = koffi.struct('OTT_RECT', {
      left: 'int32',
      top: 'int32',
      right: 'int32',
      bottom: 'int32'
    });

    api = {
      koffi,
      RECT,
      CreateWindowExW: user32.func('void* CreateWindowExW(uint32, str16, str16, uint32, int, int, int, int, void*, void*, void*, void*)'),
      DestroyWindow: user32.func('int DestroyWindow(void*)'),
      ShowWindow: user32.func('int ShowWindow(void*, int)'),
      SetWindowPos: user32.func('int SetWindowPos(void*, intptr, int, int, int, int, uint32)'),
      GetClientRect: user32.func('int GetClientRect(void*, _Out_ OTT_RECT*)'),
      GetWindowRect: user32.func('int GetWindowRect(void*, _Out_ OTT_RECT*)'),
      GetWindowLongW: user32.func('uint32 GetWindowLongW(void*, int)'),
      SetWindowLongW: user32.func('uint32 SetWindowLongW(void*, int, uint32)'),
      SetWindowRgn: user32.func('int SetWindowRgn(void*, void*, int)'),
      SetWindowTextW: user32.func('int SetWindowTextW(void*, str16)'),
      InvalidateRect: user32.func('int InvalidateRect(void*, void*, int)'),
      IsWindow: user32.func('int IsWindow(void*)'),
      CreateRoundRectRgn: gdi32.func('void* CreateRoundRectRgn(int, int, int, int, int, int)'),
      DeleteObject: gdi32.func('int DeleteObject(void*)'),
      GetModuleHandleW: kernel32.func('void* GetModuleHandleW(str16)'),
      GetFileAttributesW: kernel32.func('uint32 GetFileAttributesW(str16)'),
      GetLastError: kernel32.func('uint32 GetLastError()'),
      DwmSetWindowAttribute: dwmapi
        ? dwmapi.func('int DwmSetWindowAttribute(void*, uint32, uint32*, uint32)')
        : null
    };
    return api;
  } catch (err) {
    loadFailed = true;
    console.error('[win32-native] Failed to load Win32 APIs via koffi:', err);
    return null;
  }
}

let loadFailed = false;
const ownedChildHandles = new Set();
const registeredTopHandles = new Set();

function hwndToKey(a, hwnd) {
  if (!hwnd) return '';
  if (typeof hwnd === 'number' || typeof hwnd === 'bigint') return String(hwnd);
  if (Buffer.isBuffer(hwnd)) {
    return hwnd.length >= 8 ? String(hwnd.readBigUInt64LE(0)) : String(hwnd.readUInt32LE(0));
  }
  try {
    return String(a.koffi.address(hwnd));
  } catch {
    return '';
  }
}

function registerOwnedWindow(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return;
  const key = hwndToKey(a, hwnd);
  if (key && key !== '0') registeredTopHandles.add(key);
}

function isValidTrackedHwnd(hwnd, allowTop = true) {
  const a = loadApi();
  if (!a || !hwnd) return false;
  try {
    const key = hwndToKey(a, hwnd);
    if (!key || key === '0') return false;
    const tracked = ownedChildHandles.has(key) || (allowTop && registeredTopHandles.has(key));
    if (!tracked) return false;
    return Boolean(a.IsWindow(Number(key)));
  } catch {
    return false;
  }
}

function hasNativeLoadFailed() {
  return isWin && loadFailed;
}

const WS_CHILD = 0x40000000;
const WS_CLIPSIBLINGS = 0x04000000;
const WS_CLIPCHILDREN = 0x02000000;
const SS_BLACKRECT = 0x00000004;

const SWP_NOACTIVATE = 0x0010;
const SWP_NOMOVE = 0x0002;
const SWP_NOSIZE = 0x0001;
const SWP_SHOWWINDOW = 0x0040;
const SWP_HIDEWINDOW = 0x0080;

const SW_HIDE = 0;
const SW_SHOWNA = 8;

const GWL_STYLE = -16;
const WS_CAPTION = 0x00C00000;
const WS_BORDER = 0x00800000;
const WS_DLGFRAME = 0x00400000;
const WS_THICKFRAME = 0x00040000;

const DWMWA_WINDOW_CORNER_PREFERENCE = 33;
const DWMWCP_DEFAULT = 0;
const DWMWCP_DONOTROUND = 1;
const DWMWCP_ROUND = 2;

function getClientSizePx(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return null;
  const rect = {};
  if (!a.GetClientRect(hwnd, rect)) return null;
  return {
    width: Math.max(0, rect.right - rect.left),
    height: Math.max(0, rect.bottom - rect.top)
  };
}

function getWindowSizePx(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return null;
  const rect = {};
  if (!a.GetWindowRect(hwnd, rect)) return null;
  return {
    x: rect.left,
    y: rect.top,
    width: Math.max(0, rect.right - rect.left),
    height: Math.max(0, rect.bottom - rect.top)
  };
}

function createVideoChildWindow(parentHwnd, widthPx = 1280, heightPx = 720) {
  const a = loadApi();
  if (!a || !parentHwnd) return null;

  const hInst = a.GetModuleHandleW(null);
  const style = WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | SS_BLACKRECT;
  const hwnd = a.CreateWindowExW(
    0,
    'STATIC',
    '',
    style,
    0,
    0,
    Math.max(1, Math.round(widthPx)),
    Math.max(1, Math.round(heightPx)),
    parentHwnd,
    null,
    hInst,
    null
  );

  if (!hwnd) return null;
  const wid = Number(a.koffi.address(hwnd));
  ownedChildHandles.add(String(a.koffi.address(hwnd)));
  return { hwnd, wid };
}

function destroyVideoChildWindow(childHwnd) {
  const a = loadApi();
  if (!a || !childHwnd) return;
  try {
    const addr = hwndToKey(a, childHwnd);
    if (!ownedChildHandles.has(addr)) return;
    ownedChildHandles.delete(addr);
    if (a.IsWindow(Number(addr))) {
      a.DestroyWindow(childHwnd);
    }
  } catch {}
}

function positionVideoChildWindow(childHwnd, x, y, widthPx, heightPx, visible = true) {
  const a = loadApi();
  if (!a || !isValidTrackedHwnd(childHwnd, false)) return;

  const w = Math.max(1, Math.round(Number(widthPx) || 1));
  const h = Math.max(1, Math.round(Number(heightPx) || 1));
  const flags = SWP_NOACTIVATE | (visible ? SWP_SHOWWINDOW : SWP_HIDEWINDOW);
  // HWND_TOP = 0 keeps video child above host window background
  a.SetWindowPos(childHwnd, 0, Math.round(Number(x) || 0), Math.round(Number(y) || 0), w, h, flags);
  if (!visible) {
    a.ShowWindow(childHwnd, SW_HIDE);
  } else {
    a.ShowWindow(childHwnd, SW_SHOWNA);
  }
}

function stripWindowCaption(hwnd, options = {}) {
  const a = loadApi();
  if (!a || !hwnd) return;
  try {
    const h = Number(hwndToKey(a, hwnd));
    if (!h) return;
    if (options.clearTitle) {
      a.SetWindowTextW(h, '');
    }
    const cur = a.GetWindowLongW(h, GWL_STYLE);
    const mask = options.stripBorder
      ? (WS_CAPTION | WS_BORDER | WS_DLGFRAME | WS_THICKFRAME)
      : (WS_CAPTION | WS_DLGFRAME);
    const next = (cur & ~mask) >>> 0;
    if (next !== cur) {
      // Omit synchronous SWP_FRAMECHANGED: Electron 45 crashes in win32u.dll
      // when SWP_FRAMECHANGED fires on a frameless Chromium HWND during startup.
      a.SetWindowLongW(h, GWL_STYLE, next);
    }
  } catch {}
}

function setCornerPreference(hwnd, mode = 'round') {
  const a = loadApi();
  if (!a || !a.DwmSetWindowAttribute || !hwnd) return;
  try {
    const val = mode === 'round' ? DWMWCP_ROUND : mode === 'square' ? DWMWCP_DONOTROUND : DWMWCP_DEFAULT;
    const buf = new Uint32Array([val]);
    a.DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, buf, 4);
  } catch {}
}

function applyRoundRectRegion(hwnd, widthPx, heightPx, radiusPx) {
  const a = loadApi();
  if (!a || !hwnd) return;
  try {
    const h = typeof hwnd === 'number' || typeof hwnd === 'bigint' ? hwnd : a.koffi.address(hwnd);
    const w = Math.max(1, Math.round(Number(widthPx) || 1));
    const hPx = Math.max(1, Math.round(Number(heightPx) || 1));
    const diam = Math.max(0, Math.round((Number(radiusPx) || 0) * 2));
    const rgn = a.CreateRoundRectRgn(0, 0, w + 1, hPx + 1, diam, diam);
    if (rgn) {
      const ok = a.SetWindowRgn(h, rgn, 1);
      if (!ok) {
        a.DeleteObject(rgn);
      }
      a.InvalidateRect(h, null, 0);
    }
  } catch {}
}

function clearWindowRegion(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return;
  try {
    const h = typeof hwnd === 'number' || typeof hwnd === 'bigint' ? hwnd : a.koffi.address(hwnd);
    a.SetWindowRgn(h, null, 1);
  } catch {}
}

function setWindowTopmost(hwnd, topmost = true, insertAfterHwnd = null) {
  const a = loadApi();
  if (!a || !hwnd) return false;
  try {
    const flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
    if (topmost) {
      if (insertAfterHwnd) {
        // Place hostWin topmost first, then uiWin immediately above or HWND_TOPMOST
        a.SetWindowPos(insertAfterHwnd, -1, 0, 0, 0, 0, flags);
      }
      return Boolean(a.SetWindowPos(hwnd, -1, 0, 0, 0, 0, flags));
    }
    return Boolean(a.SetWindowPos(hwnd, -2, 0, 0, 0, 0, flags));
  } catch (err) {
    console.error('[win32-native] setWindowTopmost error:', err);
    return false;
  }
}

const FILE_ATTRIBUTE_HIDDEN = 0x2;
const FILE_ATTRIBUTE_SYSTEM = 0x4;
const INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;

function toLongPath(filePath) {
  if (!isWin || typeof filePath !== 'string' || filePath.length < 240) return filePath;
  if (filePath.startsWith('\\\\?\\')) return filePath;
  if (filePath.startsWith('\\\\')) return `\\\\?\\UNC\\${filePath.slice(2)}`;
  return `\\\\?\\${filePath}`;
}

function isHiddenOrSystem(filePath) {
  if (!isWin) return false;
  const a = loadApi();
  // Fail CLOSED when native Win32 API fails to load on Windows (M28)
  if (!a || !a.GetFileAttributesW || !filePath) return true;
  try {
    const attrs = a.GetFileAttributesW(toLongPath(filePath));
    if (attrs === INVALID_FILE_ATTRIBUTES) return true;
    return Boolean(attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM));
  } catch {
    return true;
  }
}

module.exports = {
  isWin,
  hasNativeLoadFailed,
  registerOwnedWindow,
  getClientSizePx,
  getWindowSizePx,
  createVideoChildWindow,
  destroyVideoChildWindow,
  positionVideoChildWindow,
  stripWindowCaption,
  setCornerPreference,
  applyRoundRectRegion,
  clearWindowRegion,
  setWindowTopmost,
  isHiddenOrSystem
};
