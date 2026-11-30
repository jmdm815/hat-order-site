// Status window logic. Everything comes from the main process through window.jm.
const $ = (id) => document.getElementById(id);
let pairTimer = null;

function setDot(el, on) { el.classList.toggle('on', !!on); }

function render(s) {
  setDot($('onlineDot'), s.online);
  $('onlineText').textContent = s.online ? 'Online. Your phone can connect.' : 'Offline. Check this Mac’s internet connection.';
  $('error').hidden = !s.error;
  $('error').textContent = s.error || '';

  const p = s.permissions || {};
  setDot($('screenDot'), p.screen === 'granted');
  setDot($('axDot'), p.accessibility);
  $('screenFix').hidden = p.screen === 'granted';
  $('axFix').hidden = !!p.accessibility;
  $('permHint').hidden = p.screen === 'granted' && p.accessibility;
  $('restartRow').hidden = p.screen === 'granted' && p.accessibility;

  const live = s.session && s.session.state === 'live';
  $('live').hidden = !s.session;
  $('liveText').textContent = live ? `${s.session.device} is connected` : `${s.session ? s.session.device : 'A phone'} is connecting…`;

  if (s.pairing) showCode(s.pairing);
  if (s.startPair && !s.pairing) startPair();
}

function showCode(p) {
  $('pairBox').hidden = false;
  $('pairRow').hidden = true;
  $('code').textContent = p.code;
  clearInterval(pairTimer);
  const tick = () => {
    const left = Math.max(0, Math.round((p.expires - Date.now()) / 1000));
    $('expires').textContent = left ? `Good for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}. You can pair one phone with it.` : 'This code expired. Click Done and get a new one.';
    if (!left) clearInterval(pairTimer);
  };
  tick();
  pairTimer = setInterval(tick, 1000);
}

async function startPair() {
  try {
    showCode(await window.jm.pair());
  } catch (e) {
    $('error').hidden = false;
    $('error').textContent = 'Couldn’t get a pairing code. Check the internet connection.';
  }
}

async function loadDevices() {
  let list = [];
  try { list = await window.jm.devices(); } catch (e) { return; }
  const ul = $('devices');
  ul.textContent = '';
  for (const d of list) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'grow';
    name.textContent = d.name;
    const sub = document.createElement('span');
    sub.className = 'muted';
    sub.textContent = d.lastUsed ? `used ${new Date(d.lastUsed).toLocaleDateString()}` : '';
    const rm = document.createElement('button');
    rm.className = 'link';
    rm.textContent = 'Remove';
    rm.onclick = async () => { await window.jm.removeDevice(d.id); loadDevices(); };
    li.append(name, sub, rm);
    ul.append(li);
  }
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No phones paired yet.';
    ul.append(li);
  }
  $('removeAll').hidden = list.length < 2;
}

$('pair').onclick = startPair;
$('cancelPair').onclick = async () => {
  clearInterval(pairTimer);
  await window.jm.cancelPair();
  $('pairBox').hidden = true;
  $('pairRow').hidden = false;
  loadDevices();
};
$('removeAll').onclick = async () => { await window.jm.removeDevice(null); loadDevices(); };
$('disconnect').onclick = () => window.jm.disconnect();
$('restart').onclick = () => window.jm.restart();
$('screenFix').onclick = () => window.jm.openSettings('screen');
$('axFix').onclick = async () => { const ok = await window.jm.askAccessibility(); if (!ok) window.jm.openSettings('accessibility'); };

window.jm.onState(render);
window.jm.getState().then(render);
loadDevices();
setInterval(loadDevices, 30000);
