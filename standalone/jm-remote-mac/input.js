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

function mouse(type, x, y, button, clicks) {
  var ev = $.CGEventCreateMouseEvent(null, type, { x: x, y: y }, button);
  if (clicks) $.CGEventSetIntegerValueField(ev, 1, clicks); // kCGMouseEventClickState
  post(ev);
}

function handle(c) {
  if (c.op === 'move') {
    mouse(5, c.x, c.y, 0);
  } else if (c.op === 'click') {
    var right = c.b === 'right';
    mouse(5, c.x, c.y, 0);
    mouse(right ? 3 : 1, c.x, c.y, right ? 1 : 0, c.n);
    mouse(right ? 4 : 2, c.x, c.y, right ? 1 : 0, c.n);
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
