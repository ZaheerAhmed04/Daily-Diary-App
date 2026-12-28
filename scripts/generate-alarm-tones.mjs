import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webOutDir = path.join(root, "www", "assets", "alarms");
const rawOutDir = path.join(root, "android", "app", "src", "main", "res", "raw");

const SAMPLE_RATE = 22050;

function writeWav(filePath, samples) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  fs.writeFileSync(filePath, buffer);
}

function envelope(t, duration, attack = 0.015, release = 0.08) {
  if (t < 0 || t > duration) return 0;
  if (t < attack) return t / attack;
  if (t > duration - release) return Math.max(0, (duration - t) / release);
  return 1;
}

function generateSamples(durationSec, fn) {
  const count = Math.floor(durationSec * SAMPLE_RATE);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = fn(i / SAMPLE_RATE, durationSec);
  }
  return out;
}

const tones = [
  {
    id: "morning_bell",
    duration: 3.0,
    synth: (t) => {
      const cycle = t % 1.5;
      const decay = Math.exp(-cycle * 2.8);
      const env = Math.min(1, cycle / 0.01) * decay;
      const fundamental = 523.25; // C5
      const hit2 = t % 1.5 > 0.75 ? (t % 0.75) : -1;
      let val =
        env *
        (0.5 * Math.sin(2 * Math.PI * fundamental * cycle) +
          0.26 * Math.sin(2 * Math.PI * fundamental * 2.0 * cycle) +
          0.14 * Math.sin(2 * Math.PI * fundamental * 3.01 * cycle) +
          0.08 * Math.sin(2 * Math.PI * fundamental * 4.02 * cycle));
      if (hit2 >= 0) {
        const d2 = Math.exp(-hit2 * 3.1) * Math.min(1, hit2 / 0.01);
        const f2 = 659.25; // E5
        val +=
          0.65 *
          d2 *
          (0.52 * Math.sin(2 * Math.PI * f2 * hit2) +
            0.25 * Math.sin(2 * Math.PI * f2 * 2.0 * hit2) +
            0.12 * Math.sin(2 * Math.PI * f2 * 3.0 * hit2));
      }
      return val * 0.72;
    }
  },
  {
    id: "gentle_wake",
    duration: 4.0,
    synth: (t) => {
      const notes = [392.0, 440.0, 493.88, 587.33, 659.25, 587.33, 493.88, 440.0];
      const step = 0.5;
      const idx = Math.floor(t / step) % notes.length;
      const local = t % step;
      const f = notes[idx];
      const env = envelope(local, step, 0.04, 0.25) * Math.exp(-local * 1.9);
      const pad = 0.16 * Math.sin(2 * Math.PI * 196.0 * t) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 0.25 * t));
      return (
        pad +
        env *
          (0.6 * Math.sin(2 * Math.PI * f * local) +
            0.18 * Math.sin(2 * Math.PI * f * 2 * local))
      ) * 0.75;
    }
  },
  {
    id: "classic_alarm",
    duration: 2.0,
    synth: (t) => {
      const active = t < 1.35;
      if (!active) return 0;
      const strike = Math.sin(2 * Math.PI * 18 * t) >= 0 ? 1 : 0.25;
      const ring =
        0.48 * Math.sin(2 * Math.PI * 1046.5 * t) +
        0.34 * Math.sin(2 * Math.PI * 1318.5 * t) +
        0.2 * Math.sin(2 * Math.PI * 2093.0 * t);
      return ring * strike * envelope(t, 1.35, 0.01, 0.05) * 0.7;
    }
  },
  {
    id: "digital_alarm",
    duration: 2.0,
    synth: (t) => {
      if (t >= 0.96) return 0;
      const beat = t % 0.24;
      if (beat > 0.12) return 0;
      const f = 1760; // A6 crisp digital beep
      const wave =
        0.75 * Math.sin(2 * Math.PI * f * t) +
        0.18 * Math.sin(2 * Math.PI * f * 3 * t) +
        0.07 * Math.sin(2 * Math.PI * f * 5 * t);
      return wave * envelope(beat, 0.12, 0.008, 0.015) * 0.65;
    }
  },
  {
    id: "sunrise",
    duration: 4.0,
    synth: (t, dur) => {
      const swell = Math.sin((Math.PI * t) / dur);
      const freqs = [261.63, 329.63, 392.0, 523.25]; // C major warm chord
      let chord = 0;
      freqs.forEach((f, idx) => {
        const detune = 1 + (idx % 2 === 0 ? 0.0018 : -0.0018);
        chord += Math.sin(2 * Math.PI * f * t) * 0.18 + Math.sin(2 * Math.PI * f * detune * t) * 0.12;
      });
      const sparkleT = t % 1.0;
      const sparkleF = t < 2.0 ? 783.99 : 987.77;
      const sparkle =
        envelope(sparkleT, 0.65, 0.03, 0.3) *
        Math.exp(-sparkleT * 3.0) *
        0.22 *
        Math.sin(2 * Math.PI * sparkleF * sparkleT);
      return (chord * (0.35 + 0.65 * swell) + sparkle) * 0.85;
    }
  },
  {
    id: "strong_wake_up",
    duration: 2.0,
    synth: (t) => {
      const sweep = t % 0.5;
      const f = sweep < 0.25 ? 880 + (sweep / 0.25) * 520 : 1400 - ((sweep - 0.25) / 0.25) * 520;
      const phase = 2 * Math.PI * (f * 0.5 + 880 * 0.5) * t;
      const pulse = (t % 0.25) < 0.2 ? 1 : 0.2;
      const wave =
        0.55 * Math.sin(phase) +
        0.3 * Math.sin(2 * Math.PI * f * t) +
        0.15 * Math.sin(2 * Math.PI * 1975.5 * t);
      return wave * pulse * envelope(t, 2.0, 0.01, 0.03) * 0.78;
    }
  }
];

fs.mkdirSync(webOutDir, { recursive: true });
fs.mkdirSync(rawOutDir, { recursive: true });

for (const tone of tones) {
  const samples = generateSamples(tone.duration, tone.synth);
  const fileName = `${tone.id}.wav`;
  const webPath = path.join(webOutDir, fileName);
  const rawPath = path.join(rawOutDir, fileName);
  writeWav(webPath, samples);
  writeWav(rawPath, samples);
  console.log(`Generated ${fileName} (${Math.round(fs.statSync(webPath).size / 1024)} KB)`);
}
