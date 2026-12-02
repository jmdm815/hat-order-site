// JM Remote input bridge (JavaScript for Automation, run by /usr/bin/osascript).
// Reads one JSON command per line on stdin and posts the matching mouse or
// keyboard event to macOS. The JM Remote app validates and scales every
// command before it gets here.
ObjC.import('Cocoa');
ObjC.import('CoreGraphics');

var KEYS = {
  'return': 36, tab: 48, space: 49, 'delete': 51, escape: 53, left: 123, right: 124, down: 125, up: 126,
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46
};
var FLAGS = { cmd: 0x100000, shift: 0x20000, alt: 0x80000, ctrl: 0x40000 };
var systemEvents = null;

function post(ev) { $.CGEventPost(0, ev); }

// Replies (window lists) go back to the app as one JSON line on stdout.
function reply(obj) {
  var line = $.NSString.alloc.initWithUTF8String(JSON.stringify(obj) + '\n');
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(line.dataUsingEncoding($.NSUTF8StringEncoding));
}

// On-screen app windows with their position, front-most first.
function windows() {
  var info = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
  var out = [];
  info.forEach(function (w) {
    var b = w.kCGWindowBounds || {};
    if (w.kCGWindowLayer !== 0 || !b.Width || b.Width < 120 || b.Height < 80) return;
    out.push({ id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, app: w.kCGWindowOwnerName || '', title: w.kCGWindowName || '', x: b.X, y: b.Y, w: b.Width, h: b.Height });
  });
  return out;
}

// Bring one window to the front: activate its app, then raise the window.
function raise(c) {
  var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(c.pid);
  if (app && !app.isNil()) app.activateWithOptions(2);
  if (!c.title) return;
  try {
    if (!systemEvents) systemEvents = Application('System Events');
    var procs = systemEvents.processes.whose({ unixId: c.pid });
    if (!procs.length) return;
    var wins = procs[0].windows.whose({ name: c.title });
    if (wins.length) wins[0].actions.byName('AXRaise').perform();
  } catch (e) { /* the app is still in front, which is good enough */ }
}

function mouse(type, x, y, button, clicks) {
  var ev = $.CGEventCreateMouseEvent(null, type, { x: x, y: y }, button);
  if (clicks) $.CGEventSetIntegerValueField(ev, 1, clicks); // kCGMouseEventClickState
  post(ev);
}

function handle(c) {
  if (c.op === 'windows') {
    reply({ re: 'windows', n: c.n, list: windows() });
  } else if (c.op === 'raise') {
    raise(c);
  } else if (c.op === 'move') {
    mouse(5, c.x, c.y, 0);
  } else if (c.op === 'click') {
    var right = c.b === 'right';
    mouse(5, c.x, c.y, 0);
    mouse(right ? 3 : 1, c.x, c.y, right ? 1 : 0, c.n);
    mouse(right ? 4 : 2, c.x, c.y, right ? 1 : 0, c.n);
  } else if (c.op === 'down') {
    mouse(5, c.x, c.y, 0);
    mouse(1, c.x, c.y, 0, 1);
  } else if (c.op === 'drag') {
    mouse(6, c.x, c.y, 0, 1); // left mouse dragged
  } else if (c.op === 'up') {
    mouse(6, c.x, c.y, 0, 1);
    mouse(2, c.x, c.y, 0, 1);
  } else if (c.op === 'scroll') {
    mouse(5, c.x, c.y, 0);
    post($.CGEventCreateScrollWheelEvent2(null, 0, 1, c.dy, 0, 0)); // pixel units
  } else if (c.op === 'key') {
    var code = KEYS[c.k];
    if (code === undefined) return;
    var flags = 0;
    (c.mods || []).forEach(function (m) { flags += FLAGS[m] || 0; });
    var down = $.CGEventCreateKeyboardEvent(null, code, true);
    var up = $.CGEventCreateKeyboardEvent(null, code, false);
    if (flags) { $.CGEventSetFlags(down, flags); $.CGEventSetFlags(up, flags); }
    post(down);
    post(up);
  } else if (c.op === 'type') {
    if (!systemEvents) systemEvents = Application('System Events');
    systemEvents.keystroke(c.text);
  }
}

function run() {
  var input = $.NSFileHandle.fileHandleWithStandardInput;
  var buf = '';
  while (true) {
    var data = input.availableData;
    if (data.length == 0) break; // the app closed the pipe
    buf += $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
    var i;
    while ((i = buf.indexOf('\n')) >= 0) {
      var line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try { handle(JSON.parse(line)); } catch (e) { console.log('input error: ' + e); }
    }
  }
}
