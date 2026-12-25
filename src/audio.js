// Procedural Web Audio SFX + music. No asset files needed.
export class GameAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.musicOn = true;
    this._musicTimer = null;
    this._step = 0;
    this.intensity = 0; // 0..2 music layers
  }

  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0.8;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.2;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.gain.value = 0.9; this.sfx.connect(this.master);
    this.music = ctx.createGain(); this.music.gain.value = 0.16; this.music.connect(this.master);
    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }

  _out(pan, bus) {
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan || 0));
    p.connect(bus || this.sfx);
    return p;
  }

  tone({ type = 'square', f0 = 440, f1 = null, dur = 0.1, vol = 0.2, pan = 0, attack = 0.002, t = 0, bus = null }) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime + t;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, now);
    if (f1) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), now + dur);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(vol, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    o.connect(g).connect(this._out(pan, bus));
    o.start(now); o.stop(now + dur + 0.05);
  }

  noise({ dur = 0.2, vol = 0.2, pan = 0, type = 'lowpass', f0 = 2000, f1 = null, q = 1, t = 0, attack = 0.002, bus = null }) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime + t;
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    s.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, now);
    if (f1) f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(vol, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    s.connect(f).connect(g).connect(this._out(pan, bus));
    s.start(now, Math.random() * 0.5); s.stop(now + dur + 0.05);
  }

  // ---- SFX library ----
  shoot(pan, over) {
    const p = over ? 1.25 : 1;
    this.tone({ type: 'square', f0: 1100 * p, f1: 160, dur: 0.09, vol: 0.09, pan });
    this.tone({ type: 'sawtooth', f0: 520 * p, f1: 90, dur: 0.07, vol: 0.06, pan });
    this.noise({ dur: 0.05, vol: 0.12, pan, type: 'highpass', f0: 2500 });
  }
  rocket(pan) {
    this.noise({ dur: 0.45, vol: 0.25, pan, type: 'bandpass', f0: 900, f1: 200, q: 0.8 });
    this.tone({ type: 'sawtooth', f0: 220, f1: 60, dur: 0.35, vol: 0.12, pan });
  }
  explosion(vol = 1, pan = 0) {
    this.noise({ dur: 1.1, vol: 0.55 * vol, pan, type: 'lowpass', f0: 1800, f1: 60, q: 0.5 });
    this.tone({ type: 'sine', f0: 140, f1: 28, dur: 0.7, vol: 0.5 * vol, pan });
    this.noise({ dur: 0.12, vol: 0.3 * vol, pan, type: 'highpass', f0: 3000 });
  }
  hit(pan, head) {
    this.tone({ type: 'triangle', f0: head ? 1800 : 1250, f1: head ? 2400 : 900, dur: 0.07, vol: 0.14, pan });
    if (head) this.tone({ type: 'sine', f0: 2600, dur: 0.18, vol: 0.08, pan, t: 0.02 });
  }
  hurt(pan) {
    this.tone({ type: 'sawtooth', f0: 260, f1: 90, dur: 0.16, vol: 0.12, pan });
    this.noise({ dur: 0.1, vol: 0.12, pan, type: 'bandpass', f0: 700, q: 2 });
  }
  impact(pan) { this.noise({ dur: 0.06, vol: 0.05, pan, type: 'bandpass', f0: 1800, q: 1.5 }); }
  jump(pan) { this.tone({ type: 'square', f0: 260, f1: 560, dur: 0.12, vol: 0.06, pan }); }
  land(pan, v = 1) { this.noise({ dur: 0.12, vol: 0.12 * v, pan, type: 'lowpass', f0: 600, f1: 120 }); }
  dash(pan) {
    this.noise({ dur: 0.25, vol: 0.2, pan, type: 'bandpass', f0: 600, f1: 3200, q: 1.2 });
    this.tone({ type: 'sine', f0: 300, f1: 900, dur: 0.18, vol: 0.06, pan });
  }
  pad(pan) {
    this.tone({ type: 'sine', f0: 200, f1: 1200, dur: 0.4, vol: 0.18, pan });
    this.noise({ dur: 0.3, vol: 0.1, pan, type: 'highpass', f0: 1500, f1: 5000 });
  }
  pickup(pan, kind) {
    const base = kind === 'health' ? 520 : kind === 'rocket' ? 330 : 660;
    [0, 4, 7, 12].forEach((s, i) => this.tone({ type: 'triangle', f0: base * Math.pow(2, s / 12), dur: 0.12, vol: 0.1, pan, t: i * 0.05 }));
  }
  overheat(pan) {
    this.noise({ dur: 0.6, vol: 0.15, pan, type: 'highpass', f0: 4000, f1: 800 });
    this.tone({ type: 'square', f0: 180, dur: 0.12, vol: 0.06, pan, t: 0.02 });
  }
  empty(pan) { this.tone({ type: 'square', f0: 120, dur: 0.04, vol: 0.05, pan }); }
  kill(pan) {
    [0, 7, 12, 19].forEach((s, i) => this.tone({ type: 'square', f0: 392 * Math.pow(2, s / 12), dur: 0.16, vol: 0.08, pan, t: i * 0.06 }));
    this.noise({ dur: 0.4, vol: 0.12, pan, type: 'highpass', f0: 3000 });
  }
  death(pan) {
    this.tone({ type: 'sawtooth', f0: 600, f1: 50, dur: 0.7, vol: 0.14, pan });
    this.noise({ dur: 0.5, vol: 0.2, pan, type: 'lowpass', f0: 2000, f1: 100 });
  }
  respawn(pan) { [0, 5, 9].forEach((s, i) => this.tone({ type: 'sine', f0: 440 * Math.pow(2, s / 12), dur: 0.2, vol: 0.08, pan, t: i * 0.07 })); }
  beep(final) { this.tone({ type: 'square', f0: final ? 880 : 440, dur: final ? 0.5 : 0.15, vol: 0.12 }); }
  ui(alt) { this.tone({ type: 'triangle', f0: alt ? 660 : 520, f1: alt ? 880 : 0 || null, dur: 0.06, vol: 0.08 }); }
  win() {
    const seq = [0, 4, 7, 12, 7, 12, 16, 19];
    seq.forEach((s, i) => this.tone({ type: 'square', f0: 330 * Math.pow(2, s / 12), dur: 0.22, vol: 0.09, t: i * 0.11 }));
  }

  // ---- Music: tiny step sequencer ----
  startMusic() {
    if (!this.ctx || this._musicTimer) return;
    this._next = this.ctx.currentTime + 0.1;
    this._step = 0;
    const bpm = 118, stepDur = 60 / bpm / 4;
    const bass = [45, 45, 57, 45, 48, 48, 60, 48, 43, 43, 55, 43, 40, 40, 52, 47];
    const arp = [69, 72, 76, 72, 67, 71, 74, 71, 67, 72, 76, 79, 64, 68, 71, 76];
    const m2f = (m) => 440 * Math.pow(2, (m - 69) / 12);
    this._musicTimer = setInterval(() => {
      if (!this.musicOn || this.muted) { this._next = this.ctx.currentTime + 0.1; return; }
      while (this._next < this.ctx.currentTime + 0.15) {
        const s = this._step % 16, bar = Math.floor(this._step / 16) % 4;
        const t = this._next - this.ctx.currentTime;
        if (s % 4 === 0) this.tone({ type: 'sine', f0: 130, f1: 38, dur: 0.22, vol: 0.5, t, bus: this.music });
        if (s % 4 === 2) this.noise({ dur: 0.04, vol: 0.12, type: 'highpass', f0: 7000, t, bus: this.music });
        if (s === 4 || s === 12) this.noise({ dur: 0.14, vol: 0.18, type: 'bandpass', f0: 1800, q: 0.7, t, bus: this.music });
        if (s % 2 === 0) {
          const n = bass[(bar * 4 + (s >> 2)) % 16];
          this.tone({ type: 'sawtooth', f0: m2f(n), dur: stepDur * 1.8, vol: 0.18, t, bus: this.music, attack: 0.005 });
        }
        if (this.intensity >= 1) {
          const n = arp[(s + bar * 3) % 16];
          this.tone({ type: 'square', f0: m2f(n), dur: stepDur * 0.9, vol: 0.05, t, bus: this.music });
        }
        if (this.intensity >= 2 && s % 2 === 1) this.noise({ dur: 0.03, vol: 0.08, type: 'highpass', f0: 9000, t, bus: this.music });
        this._next += stepDur;
        this._step++;
      }
    }, 25);
  }
  stopMusic() { clearInterval(this._musicTimer); this._musicTimer = null; }
}
