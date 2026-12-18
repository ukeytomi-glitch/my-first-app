// 効果音はすべて Web Audio API で合成する（音声ファイル不要）。
let ctx = null;
let master = null;
let muted = false;

/** ブラウザの自動再生制限のため、ボタン操作の中から呼ぶこと。 */
export function unlockAudio() {
  if (!ctx) {
    const AC = window.AudioContext ?? window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.5;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}

export function setMuted(value) {
  muted = value;
  if (master) master.gain.setTargetAtTime(muted ? 0 : 0.5, ctx.currentTime, 0.01);
}

function tone(freq, at, length, { type = 'sine', volume = 0.4, to = freq } = {}) {
  const start = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (to !== freq) osc.frequency.exponentialRampToValueAtTime(to, start + length);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(master);
  osc.start(start);
  osc.stop(start + length + 0.02);
}

const sounds = {
  count: () => tone(660, 0, 0.16, { type: 'triangle' }),
  start: () => { tone(1320, 0, 0.45, { type: 'triangle' }); tone(1980, 0, 0.45, { volume: 0.15 }); },
  correct: () => { tone(988, 0, 0.12, { type: 'triangle' }); tone(1319, 0.09, 0.3, { type: 'triangle' }); },
  wrong: () => { tone(155, 0, 0.16, { type: 'square', volume: 0.22 }); tone(130, 0.18, 0.28, { type: 'square', volume: 0.22 }); },
  pass: () => tone(620, 0, 0.32, { type: 'sawtooth', volume: 0.16, to: 210 }),
  warning: () => [0, 0.16, 0.32].forEach((t) => tone(1046, t, 0.11, { type: 'square', volume: 0.16 })),
  tick: () => tone(880, 0, 0.06, { type: 'square', volume: 0.1 }),
  timeup: () => { tone(392, 0, 0.3, { type: 'sawtooth', volume: 0.25 }); tone(196, 0.25, 1.1, { type: 'sawtooth', volume: 0.28, to: 98 }); },
  clear: () => {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.12, 0.22, { type: 'triangle' }));
    [1047, 1319, 1568].forEach((f) => tone(f, 0.5, 1.2, { type: 'triangle', volume: 0.22 }));
  },
};

export function play(name) {
  if (ctx && !muted) sounds[name]();
}
