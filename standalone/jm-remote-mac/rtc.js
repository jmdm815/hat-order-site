// Hidden window: shares the main display with the phone over WebRTC and
// passes the phone's taps back to the main process. One phone at a time.
let pc = null;
let stream = null;
let lastHeard = 0;
let dc = null;
const VIDEO = { frameRate: { ideal: 24, max: 30 }, width: { max: 1920 } };

function watchEnd(track) {
  track.onended = () => { if (stream && stream.getVideoTracks()[0] === track) window.jm.captureEnded(); };
}

function hangup(reason) {
  if (pc) { try { pc.close(); } catch (e) {} }
  pc = null;
  dc = null;
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  window.jm.rtcState({ state: 'idle', reason: reason || 'ended' });
}

function gathered(conn, ms) {
  return new Promise((resolve) => {
    if (conn.iceGatheringState === 'complete') return resolve();
    const t = setTimeout(resolve, ms);
    conn.addEventListener('icegatheringstatechange', () => {
      if (conn.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
    });
  });
}

window.jm.onOffer(async ({ sid, offer, iceServers, device }) => {
  try {
    hangup('replaced');
    stream = await navigator.mediaDevices.getDisplayMedia({ video: VIDEO, audio: false });
    const track = stream.getVideoTracks()[0];
    track.contentHint = 'detail'; // keep text sharp
    watchEnd(track);
    pc = new RTCPeerConnection({ iceServers });
    pc.addTrack(track, stream);
    const conn = pc;
    conn.ondatachannel = (ev) => {
      dc = ev.channel;
      dc.onmessage = (m) => { lastHeard = Date.now(); if (typeof m.data === 'string' && m.data.length < 4000) window.jm.input(m.data); };
      dc.onclose = () => { if (pc === conn) hangup('phone left'); };
    };
    conn.onconnectionstatechange = () => {
      if (pc !== conn) return;
      const s = conn.connectionState;
      if (s === 'connected') window.jm.rtcState({ state: 'live', device });
      if (s === 'failed' || s === 'closed') hangup('connection lost');
    };
    await conn.setRemoteDescription(offer);
    await conn.setLocalDescription(await conn.createAnswer());
    await gathered(conn, 3000);
    const ld = conn.localDescription;
    window.jm.answer({ sid, answer: { type: ld.type, sdp: ld.sdp } }); // plain object: the bridge drops RTCSessionDescription fields
    window.jm.rtcState({ state: 'connecting', device });
    lastHeard = Date.now();
    const sender = conn.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (sender) {
      const p = sender.getParameters();
      p.degradationPreference = 'maintain-resolution';
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = 4000000;
      p.encodings[0].maxFramerate = 30;
      sender.setParameters(p).catch(() => {});
    }
  } catch (e) {
    window.jm.answer({ sid, error: e && e.message ? e.message : String(e) });
    hangup('error');
  }
});

// Messages for the phone (window list, current view).
window.jm.onToPhone((msg) => { if (dc && dc.readyState === 'open') { try { dc.send(msg); } catch (e) { /* too big or closing */ } } });

// Switch between the whole screen and one window without reconnecting.
window.jm.onRecapture(async () => {
  if (!pc) return;
  try {
    const next = await navigator.mediaDevices.getDisplayMedia({ video: VIDEO, audio: false });
    const track = next.getVideoTracks()[0];
    track.contentHint = 'detail';
    const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (sender) await sender.replaceTrack(track);
    const old = stream;
    stream = next;
    watchEnd(track);
    if (old) old.getTracks().forEach((t) => t.stop());
  } catch (e) {
    console.log('recapture failed', e && e.message);
  }
});

window.jm.onHangup(() => hangup('disconnected on the Mac'));

// The phone pings every 10 s; drop the share if it goes quiet.
setInterval(() => { if (pc && Date.now() - lastHeard > 35000) hangup('phone went quiet'); }, 5000);
