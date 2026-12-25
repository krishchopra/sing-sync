// Added to every page before the app's own scripts. Replaces the ears, mouth, network
// addresses and computer clock around the app; the app itself is not modified.
(() => {
  const cfg = window.__e2eConfig;
  const realNow = Date.now.bind(Date);

  // --- A computer clock that is wrong by a fixed amount.
  if (cfg.clockSkewMs) {
    const RealDate = Date;
    const skewed = () => realNow() + cfg.clockSkewMs;
    window.Date = class extends RealDate {
      constructor(...a) { if (a.length) super(...a); else super(skewed()); }
      static now() { return skewed(); }
    };
    const origin = performance.timeOrigin + cfg.clockSkewMs;
    Object.defineProperty(performance, 'timeOrigin', { get: () => origin });
  }

  // --- Every address the partner offers is swapped for the simulated link.
  const pc = RTCPeerConnection.prototype;
  const realAdd = pc.addIceCandidate, realSet = pc.setRemoteDescription;
  window.__pcs = [];
  const RealPC = RTCPeerConnection;
  window.RTCPeerConnection = class extends RealPC { constructor(...a) { super(...a); window.__pcs.push(this); } };
  pc.addIceCandidate = async function (c) {
    if (!c || !c.candidate) return realAdd.call(this, c);
    const line = await window.__relayCandidate(c.candidate);
    if (!line) return;
    return realAdd.call(this, { candidate: line, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment });
  };
  pc.setRemoteDescription = async function (d) {
    const out = [];
    for (const l of (d.sdp ?? '').split('\r\n')) {
      if (!l.startsWith('a=candidate:')) { out.push(l); continue; }
      const line = await window.__relayCandidate(l.slice(2));
      if (line) out.push('a=' + line);
    }
    return realSet.call(this, { type: d.type, sdp: out.join('\r\n') });
  };

  // --- One AudioContext, shared by the app and the singer, so everything is measured on one clock.
  const RealContext = AudioContext;
  const connect = AudioNode.prototype.connect, disconnect = AudioNode.prototype.disconnect;
  let shared = null;
  const h = window.__e2e = { ear: [], mouth: [], constraints: [], contexts: 0, wallAtZero: Infinity };

  const send = (msg) => shared.ready.then(() => shared.node.port.postMessage(msg));
  h.sing = (active, singing) => send({ active, singing });
  h.flush = () => shared.ready.then(() => new Promise((r) => { h.flushed = r; shared.node.port.postMessage({ flush: true }); }));
  h.take = async () => {
    await h.flush();
    const start = h.ear.length ? h.ear[0].frame : 0;
    const end = h.ear.length ? h.ear.at(-1).frame + h.ear.at(-1).ear.length : 0;
    const pack = (key) => {
      const pcm = new Int16Array(end - start);
      for (const c of h.ear) for (let i = 0; i < c[key].length; i++) pcm[c.frame - start + i] = Math.max(-1, Math.min(1, c[key][i])) * 32767;
      const bytes = new Uint8Array(pcm.buffer);
      let s = '';
      for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(s);
    };
    const r = { rate: shared.ctx.sampleRate, start: start / shared.ctx.sampleRate, wallAtZero: h.wallAtZero, ear: pack('ear'), mouth: pack('mouth') };
    h.ear = [];
    return r;
  };

  function share() {
    if (shared) return shared;
    const ctx = new RealContext({ latencyHint: 'interactive' });
    const speakers = ctx.createGain();
    connect.call(speakers, ctx.destination);
    const mic = ctx.createMediaStreamDestination();
    mic.channelCount = 1;
    shared = { ctx, speakers, mic };
    const code = URL.createObjectURL(new Blob([cfg.worklet], { type: 'text/javascript' }));
    shared.ready = ctx.audioWorklet.addModule(code).then(() => {
      const node = shared.node = new AudioWorkletNode(ctx, 'e2e-ear', { outputChannelCount: [1], processorOptions: cfg.ear });
      node.port.onmessage = ({ data }) => { if (data.flushed) h.flushed(); else h.ear.push(data); };
      connect.call(speakers, node);
      connect.call(node, mic);
    });
    setInterval(() => { if (ctx.state === 'running') h.wallAtZero = Math.min(h.wallAtZero, realNow() - ctx.currentTime * 1000); }, 50);
    // What the "hardware" admits to about its own headphone delay.
    const reported = cfg.reportedOutputMs / 1000;
    Object.defineProperty(ctx, 'outputLatency', { get: () => reported });
    Object.defineProperty(ctx, 'baseLatency', { get: () => 0 });
    ctx.getOutputTimestamp = () => ({ contextTime: Math.max(0, ctx.currentTime - reported), performanceTime: performance.now() });
    return shared;
  }
  window.AudioContext = new Proxy(RealContext, { construct: () => { h.contexts++; return share().ctx; } });

  const isSpeakers = (n) => shared && n === shared.ctx.destination;
  AudioNode.prototype.connect = function (to, ...rest) { return isSpeakers(to) ? (connect.call(this, shared.speakers, ...rest), to) : connect.call(this, to, ...rest); };
  AudioNode.prototype.disconnect = function (...a) { if (isSpeakers(a[0])) a[0] = shared.speakers; return disconnect.apply(this, a); };

  // --- Sound played by an <audio>/<video> element reaches the same ears.
  const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    get() { return src.get.call(this); },
    set(stream) {
      src.set.call(this, stream);
      this.__tap?.disconnect();
      if (!stream || !stream.getAudioTracks().length) return;
      const s = share();
      const node = s.ctx.createMediaStreamSource(stream), gain = this.__tap = s.ctx.createGain();
      const level = () => { gain.gain.value = this.muted ? 0 : this.volume; };
      level(); this.addEventListener('volumechange', level);
      connect.call(node, gain); connect.call(gain, s.speakers);
    },
  });

  // --- The microphone is the synthetic singer; the camera is a moving test card.
  if (navigator.mediaDevices) {
    const realGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (cfg.noCamera && c.video && !c.audio) throw new DOMException('No camera', 'NotFoundError');
      h.constraints.push(JSON.parse(JSON.stringify(c)));
      const out = new MediaStream();
      if (c.audio) {
        const s = share();
        await s.ready;
        const track = s.mic.stream.getAudioTracks()[0].clone();
        const settings = track.getSettings.bind(track);
        track.getSettings = () => ({ ...settings(), latency: cfg.reportedInputMs / 1000, echoCancellation: false, noiseSuppression: false, autoGainControl: false });
        out.addTrack(track);
      }
      if (c.video) (await realGum({ video: c.video })).getVideoTracks().forEach((t) => out.addTrack(t));
      return out;
    };
  }
})();
