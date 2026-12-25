import type { Person } from '../lib/person.ts';

/**
 * A minimal call used to prove the tools, not the app.
 *  - "ordinary": what FaceTime does. Both start the same track together and sing.
 *  - "led": A sends voice and track as one mix; B sings along to it.
 */
export async function connectCall(a: Person, b: Person, mode: 'ordinary' | 'led', trackWav: Buffer) {
  for (const p of [a, b]) {
    await p.page.route('**/*', (r) => r.request().url().endsWith('.wav')
      ? r.fulfill({ body: trackWav, contentType: 'audio/wav' })
      : r.fulfill({ body: '<!doctype html><title>call</title>', contentType: 'text/html' }));
    await p.page.goto('http://localhost/');
    await p.page.exposeFunction('__signal', (m: string) => (p === a ? b : a).page.evaluate((x) => (window as any).__receive(JSON.parse(x)), m).catch(() => {}));
    await p.page.evaluate(async ({ mode, side }) => {
      const w = window as any;
      const ctx = new AudioContext();
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      const out = ctx.createMediaStreamDestination();
      ctx.createMediaStreamSource(mic).connect(out);
      const pc = new RTCPeerConnection();
      out.stream.getTracks().forEach((t) => pc.addTrack(t, out.stream));
      pc.ontrack = (e) => {
        const quiet = new Audio(); quiet.muted = true; quiet.srcObject = e.streams[0]; quiet.play();
        ctx.createMediaStreamSource(e.streams[0]).connect(ctx.destination);
      };
      pc.onicecandidate = (e) => e.candidate && w.__signal(JSON.stringify({ candidate: e.candidate.toJSON() }));
      const waiting: any[] = [];
      w.__receive = async (m: any) => {
        if (m.sdp) {
          await pc.setRemoteDescription(m.sdp);
          for (const c of waiting.splice(0)) await pc.addIceCandidate(c);
          if (m.sdp.type === 'offer') { await pc.setLocalDescription(); w.__signal(JSON.stringify({ sdp: pc.localDescription })); }
        } else if (pc.remoteDescription) await pc.addIceCandidate(m.candidate);
        else waiting.push(m.candidate);
      };
      w.__offer = async () => { await pc.setLocalDescription(); w.__signal(JSON.stringify({ sdp: pc.localDescription })); };
      w.__state = () => pc.connectionState;
      const track = await ctx.decodeAudioData(await (await fetch('/track.wav')).arrayBuffer());
      w.__play = (atEpochMs: number) => {
        if (mode === 'led' && side === 'B') return;
        const s = ctx.createBufferSource(); s.buffer = track;
        s.connect(ctx.destination);
        if (mode === 'led') s.connect(out);
        s.start(ctx.currentTime + (atEpochMs - Date.now()) / 1000);
      };
    }, { mode, side: p.side });
  }
  await a.page.evaluate(() => (window as any).__offer());
  for (const p of [a, b]) await p.page.waitForFunction(() => (window as any).__state() === 'connected', null, { timeout: 20_000 });
}
