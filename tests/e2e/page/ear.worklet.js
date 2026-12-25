// Runs inside the app's own AudioContext. Hears what the page plays, and sings.
// Input 0: everything headed for the speakers. Output 0: the microphone signal.
class Ear extends AudioWorkletProcessor {
  constructor({ processorOptions: o }) {
    super();
    this.o = o;
    this.singing = o.singing;               // array of beats, or null for every beat
    this.active = false;
    this.earDelay = new Float32Array(Math.round(o.outputMs * sampleRate / 1000) + 1);
    this.micDelay = new Float32Array(Math.round(o.inputMs * sampleRate / 1000) + 1);
    this.ei = 0; this.mi = 0;
    this.W = Math.round(0.02 * sampleRate); // listening window; pitches are orthogonal over it
    this.ring = new Float32Array(this.W);
    this.ri = 0;
    this.bank = o.trackHz.map((hz) => ({ w: 2 * Math.PI * hz / sampleRate, re: 0, im: 0, hist: new Float32Array(this.W * 2), quiet: true }));
    this.notes = [];                        // { frame, beat }
    this.doubt = null;                      // a note that did not fit the pulse
    this.recent = [];
    this.last = null;                       // { frame, beat } of the last beat heard or felt
    this.carried = 0;                       // beats sung on feel alone since the last one heard
    this.pcm = [];
    this.port.onmessage = ({ data }) => {
      if (data.singing !== undefined) this.singing = data.singing;
      if (data.active !== undefined) { this.active = data.active; this.last = this.doubt = null; this.recent = []; this.notes = []; }
      if (data.flush) { this.flush(); this.port.postMessage({ flushed: true }); }
    };
  }

  flush() {
    if (!this.pcm.length) return;
    const ear = new Float32Array(this.pcm.length * 128), mouth = new Float32Array(ear.length);
    this.pcm.forEach((p, i) => { ear.set(p.ear, i * 128); mouth.set(p.mouth, i * 128); });
    this.port.postMessage({ frame: this.pcm[0].frame, ear, mouth }, [ear.buffer, mouth.buffer]);
    this.pcm = [];
  }

  /** Sing `beat` one beat after hearing the one before it, as a person anticipates the pulse. */
  feel(frame, beat) {
    const next = beat + 1;
    this.last = { frame, beat };
    if (this.notes.some((n) => n.beat === next && n.frame <= currentFrame)) return;
    this.notes = this.notes.filter((n) => n.beat !== next);
    if (!this.singing || this.singing.includes(next)) this.notes.push({ frame: frame + this.o.beatSec * sampleRate, beat: next });
  }

  /**
   * Decide which beat a heard note is. One stray or damaged note never moves a singer: the
   * pulse only jumps (at a handover) once two notes in a row agree on the new place.
   */
  place(onset, slot) {
    const n = this.o.trackHz.length, period = this.o.beatSec * sampleRate;
    const follows = (from) => {
      const steps = Math.round((onset - from.frame) / period);
      return steps >= 1 && (from.beat + steps) % n === slot && Math.abs(onset - from.frame - steps * period) < 0.3 * period ? from.beat + steps : null;
    };
    let beat = this.last && follows(this.last);
    if (beat === null) {
      const agreed = this.doubt && follows(this.doubt) !== null;
      this.doubt = { frame: onset, beat: slot };
      if (!agreed) return;
      if (this.last) {
        const about = this.last.beat + Math.round((onset - this.last.frame) / period);
        beat = about + ((((slot - about) % n) + n + 2) % n) - 2;
      } else beat = slot;
      this.recent = [];
    }
    this.doubt = null;
    this.carried = 0;
    // The pulse is the middle one of the last three notes, so one smeared onset is ignored.
    this.recent = [...this.recent, { frame: onset, beat }].slice(-3);
    const says = this.recent.map((r) => r.frame + (beat - r.beat) * period).sort((a, b) => a - b);
    this.feel(says[says.length >> 1], beat);
  }

  hear(x, frame) {
    const old = this.ring[this.ri];
    this.ring[this.ri] = x;
    this.ri = (this.ri + 1) % this.W;
    const n = this.o.trackHz.length;
    for (let s = 0; s < n; s++) {
      const b = this.bank[s];
      const p = b.w * frame, q = b.w * (frame - this.W);
      b.re += x * Math.cos(p) - old * Math.cos(q);
      b.im += x * Math.sin(p) - old * Math.sin(q);
      const m = 2 / this.W * Math.hypot(b.re, b.im);
      b.hist[frame % b.hist.length] = m;
      // Wait until the window is full of note, then look back for the half-way crossing.
      const early = b.hist[(frame - this.W + b.hist.length) % b.hist.length];
      if (m < this.o.threshold / 2) b.quiet = true;
      if (!b.quiet || early < this.o.threshold) continue;
      let top = 0;
      for (let i = 0; i < this.W; i++) top = Math.max(top, b.hist[(frame - i + b.hist.length) % b.hist.length]);
      if (m < top * 0.7) continue;          // a click or another note's edge, not a held note
      b.quiet = false;
      let i = 0;
      while (i < b.hist.length - 1 && b.hist[(frame - i + b.hist.length) % b.hist.length] >= top / 2) i++;
      const onset = frame - i - this.W / 2;
      this.place(onset, s);
    }
    // A beat lost on the network: keep the pulse going for up to two, like a person would.
    if (this.last && frame - this.last.frame > (this.o.beatSec + 0.1) * sampleRate && this.carried < 2) {
      this.carried++;
      this.feel(this.last.frame + this.o.beatSec * sampleRate, this.last.beat + 1);
    }
  }

  process([input], [output]) {
    const ear = new Float32Array(128), mouth = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      let x = 0;
      for (const ch of input) x += ch[i] / input.length;
      const frame = currentFrame + i;
      this.earDelay[this.ei] = x;
      this.ei = (this.ei + 1) % this.earDelay.length;
      ear[i] = this.earDelay[this.ei];
      if (this.active) this.hear(ear[i], frame);
      for (const n of this.notes) {
        const t = (frame - n.frame) / sampleRate;
        if (t < 0 || t > this.o.noteSec) continue;
        const env = Math.min(1, t / this.o.rampSec, (this.o.noteSec - t) / this.o.rampSec);
        mouth[i] += 0.25 * env * Math.sin(2 * Math.PI * this.o.voiceHz[n.beat % this.o.voiceHz.length] * t);
      }
      this.micDelay[this.mi] = mouth[i];
      this.mi = (this.mi + 1) % this.micDelay.length;
      const mic = this.micDelay[this.mi];
      for (const ch of output) ch[i] = mic;
    }
    this.notes = this.notes.filter((n) => currentFrame - n.frame < sampleRate);
    this.pcm.push({ frame: currentFrame, ear, mouth });
    if (this.pcm.length >= 100) this.flush();
    return true;
  }
}
registerProcessor('e2e-ear', Ear);
