// JM Remote helper for the Mac mini.
//
// - Checks in with the JM Remote server (long poll) so your phone can see the
//   Mac is online, and receives connection requests from paired phones.
// - Shares the main display with the phone over a direct WebRTC connection.
// - Turns the phone's taps and typing into mouse and keyboard events through a
//   small JavaScript-for-Automation bridge (input.js).
// - Shows a status window: online state, permissions, pairing codes, paired
//   phones, and a banner with a Disconnect button while a phone is connected.
//
// config.json (next to this file, never committed) holds { server, token }.

const { app, BrowserWindow, ipcMain, session, desktopCapturer, screen, powerSaveBlocker, systemPreferences, shell, Notification, Tray, Menu, nativeImage } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const VERSION = require('./package.json').version;
let config = {};
try { config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); } catch (e) { config = {}; }
const SERVER = (config.server || '').replace(/\/$/, '');
const TOKEN = config.token || '';

// Use the system DNS resolver (Chromium's own failed to find the STUN servers)
// and share real local addresses instead of .local names the phone can't resolve.
app.commandLine.appendSwitch('disable-features', 'AsyncDns,WebRtcHideLocalIpsWithMdns');

if (!app.requestSingleInstanceLock()) app.quit();

let statusWin = null;
let rtcWin = null;
let tray = null;
let quitting = false;
let bridge = null;
let target = null; // null = whole screen, else { id, pid, app, title, x, y, w, h } of one window
const state = { online: false, error: '', session: null, pairing: null, permissions: {} };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function permissions() {
  return {
    screen: systemPreferences.getMediaAccessStatus('screen'), // granted | denied | not-determined | restricted
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
  };
}

function pushState(patch) {
  Object.assign(state, patch, { permissions: permissions() });
  if (statusWin && !statusWin.isDestroyed()) statusWin.webContents.send('state', state);
  if (tray) tray.setToolTip(state.session ? `JM Remote: ${state.session.device} connected` : state.online ? 'JM Remote: online' : 'JM Remote: offline');
}

async function call(pathname, opts = {}) {
  const res = await fetch(SERVER + pathname, {
    ...opts,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

function primarySize() {
  const b = screen.getPrimaryDisplay().bounds;
  return { w: b.width, h: b.height };
}

// ---------------------------------------------------------------- check-in loop
async function pollLoop() {
  if (!SERVER || !TOKEN) {
    pushState({ online: false, error: 'This Mac is not set up yet (config.json is missing). Run the installer again.' });
    return;
  }
  while (!quitting) {
    try {
      const data = await call('/api/remote/helper/wait', {
        method: 'POST',
        body: JSON.stringify({ screen: primarySize(), version: VERSION }),
        signal: AbortSignal.timeout(45000),
      });
      if (!state.online || state.error) pushState({ online: true, error: '' });
      if (data.request) startShare(data.request, data.iceServers);
    } catch (e) {
      if (e.status === 401) {
        pushState({ online: false, error: "The server didn't accept this Mac's key. Run the installer again." });
        await sleep(60000);
      } else {
        pushState({ online: false, error: '' });
        await sleep(5000);
      }
    }
  }
}

function startShare(request, iceServers) {
  const p = permissions();
  if (p.screen !== 'granted') {
    // getDisplayMedia would fail; tell the phone why and show the fix here.
    call('/api/remote/helper/answer', { method: 'POST', body: JSON.stringify({ sid: request.sid, error: 'Screen Recording permission is off for JM Remote on the Mac.' }) }).catch(() => {});
    showStatus();
    if (p.screen === 'not-determined') desktopCapturer.getSources({ types: ['screen'] }).catch(() => {}); // triggers the macOS prompt
    return;
  }
  rtcWin.webContents.send('offer', { sid: request.sid, offer: request.offer, iceServers, device: request.device });
}

// ---------------------------------------------------------------- input
const waiting = new Map(); // window-list requests waiting for the bridge
let reqN = 0;
function startBridge() {
  bridge = spawn('/usr/bin/osascript', ['-l', 'JavaScript', path.join(__dirname, 'input.js')], { stdio: ['pipe', 'pipe', 'pipe'] });
  bridge.stderr.on('data', (d) => console.log('[input]', String(d).trim()));
  let out = '';
  bridge.stdout.on('data', (d) => {
    out += String(d);
    let i;
    while ((i = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, i);
      out = out.slice(i + 1);
      try { const r = JSON.parse(line); const w = waiting.get(r.n); if (w) { waiting.delete(r.n); w(r.list || []); } } catch (e) { /* ignore */ }
    }
  });
  bridge.on('exit', () => { bridge = null; if (!quitting) setTimeout(startBridge, 1000); });
}

const KEYS = new Set(['return', 'tab', 'space', 'delete', 'escape', 'left', 'right', 'down', 'up', ...'abcdefghijklmnopqrstuvwxyz'.split('')]);
const MODS = new Set(['cmd', 'shift', 'alt', 'ctrl']);
const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));

function bridgeWindows() {
  return new Promise((resolve) => {
    if (!bridge || !bridge.stdin.writable) return resolve([]);
    const n = ++reqN;
    const t = setTimeout(() => { waiting.delete(n); resolve([]); }, 4000);
    waiting.set(n, (list) => { clearTimeout(t); resolve(list); });
    bridge.stdin.write(JSON.stringify({ op: 'windows', n }) + '\n');
  });
}

function toPhone(obj) { rtcWin.webContents.send('to-phone', JSON.stringify(obj)); }

// Send the phone a picture of each open window, one message each (keeps
// every message small enough for the phone's data channel).
async function listWindows() {
  const [cg, sources] = await Promise.all([
    bridgeWindows(),
    desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 320, height: 210 } }).catch(() => []),
  ]);
  const byId = new Map(cg.map((w) => [w.id, w]));
  const me = process.pid;
  let count = 0;
  for (const src of sources) {
    const id = Number(String(src.id).split(':')[1]);
    const w = byId.get(id);
    if (!w || w.app === 'JM Remote' || w.app === 'Electron' || w.pid === me) continue;
    const img = src.thumbnail && !src.thumbnail.isEmpty() ? 'data:image/jpeg;base64,' + src.thumbnail.toJPEG(55).toString('base64') : '';
    toPhone({ re: 'win', id, app: w.app, title: src.name || w.title || w.app, img: img.length < 45000 ? img : '' });
    if (++count >= 24) break;
  }
  toPhone({ re: 'wins-done', current: target ? target.id : null });
}

async function pickWindow(id) {
  if (id === null) {
    target = null;
  } else {
    const w = (await bridgeWindows()).find((x) => x.id === id);
    if (!w) { toPhone({ re: 'view', id: null, error: 'That window is gone.' }); return; }
    target = w;
    if (bridge && bridge.stdin.writable) bridge.stdin.write(JSON.stringify({ op: 'raise', pid: w.pid, title: w.title }) + '\n');
    await sleep(250);
  }
  rtcWin.webContents.send('recapture');
  toPhone({ re: 'view', id: target ? target.id : null, title: target ? (target.title || target.app) : 'Whole screen' });
}

// Keep the window's position current while viewing one window (it may move).
setInterval(async () => {
  if (!target || !state.session) return;
  const w = (await bridgeWindows()).find((x) => x.id === target.id);
  if (w) target = w;
}, 3000);

// A drag in progress: where the button is held down. If the phone goes away
// mid-drag, let go so the Mac isn't left with the mouse button stuck.
let held = null;
function releaseHeld() {
  if (!held) return;
  if (bridge && bridge.stdin.writable) bridge.stdin.write(JSON.stringify({ op: 'up', x: held.x, y: held.y }) + '\n');
  held = null;
}
setInterval(() => { if (held && (Date.now() - held.at > 12000 || !state.session || state.session.state !== 'live')) releaseHeld(); }, 1000);

function onInput(raw) {
  if (!state.session || state.session.state !== 'live') return;
  let m;
  try { m = JSON.parse(raw); } catch (e) { return; }
  if (held) held.at = Date.now(); // any message, pings included, means the phone is still there
  const b = target ? { x: target.x, y: target.y, width: target.w, height: target.h } : screen.getPrimaryDisplay().bounds;
  const x = () => b.x + clamp01(m.x) * b.width;
  const y = () => b.y + clamp01(m.y) * b.height;
  let cmd = null;
  switch (m.t) {
    case 'move': cmd = { op: 'move', x: x(), y: y() }; break;
    case 'click': cmd = { op: 'click', x: x(), y: y(), b: m.b === 'right' ? 'right' : 'left', n: m.n === 2 ? 2 : 1 }; break;
    case 'scroll': cmd = { op: 'scroll', x: x(), y: y(), dy: Math.max(-3000, Math.min(3000, Math.round(Number(m.dy) || 0))) }; break;
    case 'type': if (typeof m.text === 'string' && m.text.length && m.text.length <= 500) cmd = { op: 'type', text: m.text }; break;
    case 'key':
      if (KEYS.has(m.k)) cmd = { op: 'key', k: m.k, mods: Array.isArray(m.mods) ? m.mods.filter((x) => MODS.has(x)) : [] };
      break;
    // Click and drag: button down, moves with the button held, button up.
    case 'down': cmd = { op: 'down', x: x(), y: y() }; held = { x: cmd.x, y: cmd.y, at: Date.now() }; break;
    case 'drag': if (held) { cmd = { op: 'drag', x: x(), y: y() }; held = { x: cmd.x, y: cmd.y, at: Date.now() }; } break;
    case 'up': if (held) { cmd = { op: 'up', x: x(), y: y() }; held = null; } break;
    case 'bye': releaseHeld(); rtcWin.webContents.send('hangup'); return;
    case 'windows': listWindows().catch(() => toPhone({ re: 'wins-done', current: null })); return;
    case 'pick': pickWindow(m.id === null || m.id === undefined ? null : Number(m.id)).catch(() => {}); return;
    default: return; // pings and anything unknown
  }
  if (cmd && bridge && bridge.stdin.writable) bridge.stdin.write(JSON.stringify(cmd) + '\n');
}

// ---------------------------------------------------------------- windows
function showStatus() {
  if (statusWin && !statusWin.isDestroyed()) { statusWin.show(); statusWin.focus(); return; }
  statusWin = new BrowserWindow({
    width: 440, height: 620, resizable: false, title: 'JM Remote', backgroundColor: '#0f1730',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  statusWin.loadFile('status.html');
  statusWin.on('close', (e) => { if (!quitting) { e.preventDefault(); statusWin.hide(); } });
}

// Permissions only take effect after a restart.
function restart() {
  quitting = true;
  if (bridge) bridge.kill();
  app.relaunch();
  app.exit(0);
}

function trayIcon() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'trayTemplate.png'));
  img.setTemplateImage(true);
  return img;
}

function buildTray() {
  tray = new Tray(trayIcon());
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show JM Remote', click: showStatus },
    { label: 'Pair a phone…', click: () => { showStatus(); setTimeout(() => statusWin && statusWin.webContents.send('state', { ...state, startPair: true }), 300); } },
    { label: 'Disconnect phone', click: () => rtcWin.webContents.send('hangup') },
    { label: 'Restart JM Remote', click: restart },
    { type: 'separator' },
    { label: 'Quit JM Remote', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showStatus);
}

// ---------------------------------------------------------------- ipc
ipcMain.on('answer', (_e, d) => {
  const body = d.error ? { sid: d.sid, error: String(d.error).slice(0, 200) } : { sid: d.sid, answer: d.answer };
  call('/api/remote/helper/answer', { method: 'POST', body: JSON.stringify(body) }).catch((e) => console.log('answer failed', e.message));
});
ipcMain.on('input', (_e, raw) => onInput(raw));
ipcMain.on('capture-ended', () => { if (target) pickWindow(null).catch(() => {}); }); // the window closed
ipcMain.on('rtc-state', (_e, s) => {
  const before = state.session;
  if (s.state === 'idle') {
    target = null;
    pushState({ session: null });
    if (before && before.state === 'live') new Notification({ title: 'JM Remote', body: 'Your phone disconnected.' }).show();
  } else {
    pushState({ session: { state: s.state, device: s.device || 'Phone' } });
    if (s.state === 'live' && (!before || before.state !== 'live')) {
      new Notification({ title: 'JM Remote', body: `${s.device || 'Your phone'} is viewing and controlling this Mac.` }).show();
    }
  }
});
ipcMain.handle('get-state', () => ({ ...state, permissions: permissions() }));
ipcMain.handle('pair', async () => {
  const r = await call('/api/remote/helper/pair', { method: 'POST', body: '{}' });
  pushState({ pairing: r });
  return r;
});
ipcMain.handle('cancel-pair', async () => {
  await call('/api/remote/helper/pair', { method: 'DELETE' }).catch(() => {});
  pushState({ pairing: null });
});
ipcMain.handle('devices', async () => (await call('/api/remote/helper/devices')).devices);
ipcMain.handle('remove-device', async (_e, id) => {
  await call(`/api/remote/helper/devices${id ? `?id=${encodeURIComponent(id)}` : ''}`, { method: 'DELETE' });
  return true;
});
ipcMain.handle('ask-accessibility', () => systemPreferences.isTrustedAccessibilityClient(true));
ipcMain.handle('restart', () => restart());
ipcMain.handle('open-settings', async (_e, pane) => {
  if (pane === 'screen') await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {});
  const panes = { screen: 'Privacy_ScreenCapture', accessibility: 'Privacy_Accessibility', automation: 'Privacy_Automation' };
  if (panes[pane]) shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${panes[pane]}`);
});
ipcMain.handle('disconnect', () => rtcWin.webContents.send('hangup'));

// ---------------------------------------------------------------- start
app.on('second-instance', showStatus);
app.on('window-all-closed', (e) => e.preventDefault()); // keep running in the menu bar
app.on('before-quit', () => { quitting = true; if (bridge) bridge.kill(); });

app.whenReady().then(() => {
  powerSaveBlocker.start('prevent-app-suspension'); // stay reachable
  if (app.dock) app.dock.hide();

  // Screen sharing: the main display, or the one window the phone picked. No picker.
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    try {
      if (target) {
        const wins = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1, height: 1 } });
        const hit = wins.find((s) => Number(String(s.id).split(':')[1]) === target.id);
        if (hit) return callback({ video: hit });
        target = null;
      }
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const primary = String(screen.getPrimaryDisplay().id);
      callback({ video: sources.find((s) => s.display_id === primary) || sources[0] });
    } catch (e) {
      callback({});
    }
  });

  rtcWin = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  rtcWin.loadFile('rtc.html');

  // macOS only lists an app under Screen & System Audio Recording after it
  // asks, so ask right away instead of waiting for the first phone.
  if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {});
  }

  buildTray();
  startBridge();
  showStatus();
  pushState({});
  pollLoop();
  setInterval(() => pushState({}), 15000); // refresh permission status
});
