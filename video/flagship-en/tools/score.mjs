// A stereo score in four voices: bowed air, struck glass, felt bass and paper.
// All positions are in seconds on the same 60-second clock as the film.
import { writeFileSync } from "node:fs";
const rate = 48000,
  duration = 60,
  samples = rate * duration,
  tau = 2 * Math.PI;
const L = new Float32Array(samples),
  R = new Float32Array(samples);
const hz = (n) => 440 * 2 ** ((n - 69) / 12);
let seed = 5096817;
function noise() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2147483648 - 1;
}
function voice(start, length, pan, fn) {
  const offset = Math.round(start * rate),
    p = ((pan + 1) * Math.PI) / 4;
  for (let i = 0; i < Math.round(length * rate) && i + offset < samples; i++) {
    const t = i / rate,
      v = fn(t, t / length);
    L[offset + i] += v * Math.cos(p);
    R[offset + i] += v * Math.sin(p);
  }
}
function strike(time, note, gain = 0.13, pan = 0, damp = 1.6) {
  const f = hz(note);
  voice(
    time,
    4.9,
    pan,
    (t, u) =>
      gain *
      (1 - Math.exp(-t * 92)) *
      Math.exp(-t * damp) *
      (1 - u) ** 2 *
      (Math.sin(tau * f * t) +
        0.36 * Math.sin(tau * f * 2.005 * t) * Math.exp(-t * 1.4) +
        0.105 * Math.sin(tau * f * 3.97 * t) * Math.exp(-t * 4)),
  );
}
function bow(start, len, note, gain, pan) {
  const f = hz(note);
  let smooth = 0;
  voice(start, len, pan, (t, u) => {
    smooth = 0.989 * smooth + 0.011 * noise();
    const env = Math.sin(Math.PI * u) ** 1.8;
    return (
      gain *
      env *
      (0.72 * Math.sin(tau * f * t + 0.21 * Math.sin(1.2 * t)) +
        0.24 * Math.sin(tau * (2 * f + 0.27) * t) +
        0.13 * Math.sin(tau * f * 3 * t + 1.3) +
        smooth * 0.95)
    );
  });
}
function brush(start, len, pan, gain) {
  let fast = 0,
    slow = 0;
  voice(start, len, pan, (t, u) => {
    const w = noise();
    fast = 0.71 * fast + 0.29 * w;
    slow = 0.972 * slow + 0.028 * w;
    return (
      (fast - slow) *
      gain *
      Math.sin(Math.PI * u) ** 3 *
      (1 + 0.25 * Math.sin(tau * t * 15))
    );
  });
}
const harmony = [
  [0, 9, [38, 57, 64]],
  [5.2, 11, [45, 60, 67]],
  [11.8, 13, [41, 57, 64]],
  [20.6, 13, [36, 55, 62]],
  [29.8, 14, [38, 57, 65]],
  [39.8, 12, [43, 58, 65]],
  [47.6, 11, [38, 57, 64]],
  [54.5, 5.48, [38, 57, 62]],
];
for (const [s, len, notes] of harmony) {
  notes.forEach((n, i) =>
    bow(s, len, n, i === 0 ? 0.112 : 0.048, [-0.05, -0.56, 0.58][i]),
  );
}
const motif = [
  [1.04, 57],
  [2.1, 64],
  [5.84, 50],
  [6.56, 69],
  [9.62, 67],
  [12.9, 55],
  [14.16, 65],
  [16.94, 69],
  [17.78, 64],
  [20.42, 57],
  [23.08, 48],
  [24.08, 62],
  [25.2, 67],
  [27.13, 55],
  [29.65, 62],
  [31.95, 50],
  [32.46, 57],
  [33.32, 65],
  [34.81, 69],
  [36.14, 64],
  [37.63, 57],
  [38.17, 69],
  [40.13, 74],
  [42.84, 55],
  [44.49, 67],
  [46.23, 70],
  [49.8, 50],
  [51.42, 57],
  [52.14, 64],
  [53.06, 69],
  [56.92, 62],
  [57.22, 69],
  [57.73, 76],
];
motif.forEach(([s, n], i) => {
  const pan = Math.sin(i * 2.3) * 0.44;
  strike(s, n, i > 30 ? 0.135 : 0.1, pan, 1.2);
  strike(s + 0.205, n, 0.023, -pan, 0.99);
});
for (const [s, len] of [
  [0.28, 2],
  [4.94, 1.42],
  [9.14, 1.04],
  [12.83, 1.6],
  [22.37, 1.7],
  [31.43, 2.1],
  [37.4, 1.1],
  [42.02, 2.12],
  [48.5, 2.45],
  [55.83, 1.64],
]) {
  brush(s, len, -0.43, 0.073);
  brush(s + 0.071, len, 0.52, 0.061);
}
for (const [s, n] of [
  [6, 38],
  [14.12, 41],
  [23.12, 36],
  [32.65, 38],
  [43.16, 43],
  [50.55, 38],
  [57.36, 50],
])
  strike(s, n, 0.124, -0.03, 1.75);
let peak = 0,
  power = 0;
for (let i = 0; i < samples; i++) {
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  power += L[i] ** 2 + R[i] ** 2;
}
const gain = Math.min(0.78 / peak, 0.116 / Math.sqrt(power / (samples * 2))),
  out = Buffer.alloc(44 + samples * 4);
out.write("RIFF");
out.writeUInt32LE(out.length - 8, 4);
out.write("WAVEfmt ", 8);
out.writeUInt32LE(16, 16);
out.writeUInt16LE(1, 20);
out.writeUInt16LE(2, 22);
out.writeUInt32LE(rate, 24);
out.writeUInt32LE(rate * 4, 28);
out.writeUInt16LE(4, 32);
out.writeUInt16LE(16, 34);
out.write("data", 36);
out.writeUInt32LE(samples * 4, 40);
for (let i = 0; i < samples; i++) {
  const end = Math.min(1, (samples - i) / (rate * 0.39));
  out.writeInt16LE(Math.round(L[i] * gain * 32767 * end), 44 + i * 4);
  out.writeInt16LE(Math.round(R[i] * gain * 32767 * end), 46 + i * 4);
}
writeFileSync(new URL("../public/score.wav", import.meta.url), out);
console.log(
  "60.000 s · stereo PCM · 48 kHz · peak " +
    (20 * Math.log10(peak * gain)).toFixed(1) +
    " dBFS",
);
