export const SAMPLE_RATE = 16_000;
const minVoicedSamples = SAMPLE_RATE * 0.24;
const maxSamples = SAMPLE_RATE * 17;
const trailingSilence = SAMPLE_RATE * 0.92;
const preRollSamples = SAMPLE_RATE * 0.3;

function energy(samples) {
  let total = 0;
  for (const sample of samples) total += sample * sample;
  return Math.sqrt(total / samples.length);
}

export class SpeechSegmenter {
  constructor(onPhrase, { system = false } = {}) {
    this.system = system;
    this.floor = system ? 0.00012 : 0.008;
    this.noise = 0;
    this.levels = [];
    this.onPhrase = onPhrase;
    this.preRoll = [];
    this.preRollSize = 0;
    this.voiced = 0;
    this.quiet = 0;
    this.size = 0;
    this.phrase = [];
    this.candidate = 0;
  }

  get speaking() {
    return this.size > 0 && this.voiced >= minVoicedSamples;
  }

  steadyBackground(rms, samples) {
    // Loopback can be almost silent. Learn a steady background before it
    // reaches minVoicedSamples, but do not chase the peaks of a spoken word.
    this.levels.push(rms);
    const windowLength = Math.ceil(SAMPLE_RATE * (this.speaking ? 0.4 : 0.16) / samples);
    if (this.levels.length > windowLength) this.levels.splice(0, this.levels.length - windowLength);
    if (this.levels.length < windowLength) return false;
    const mean = this.levels.reduce((sum, level) => sum + level, 0) / this.levels.length;
    const variance = this.levels.reduce((sum, level) => sum + (level - mean) ** 2, 0) / this.levels.length;
    // A sustained vowel also has low RMS variance. Mute only the stable
    // window, never raise the persistent noise floor mid-sentence.
    return (this.system || mean < 0.025) && variance <= (0.15 * mean) ** 2;
  }

  push(frame) {
    const rms = energy(frame);
    const steady = this.steadyBackground(rms, frame.length);
    const isVoice = !steady && rms > Math.max(this.floor, this.noise * (this.system ? 2 : 2.45));
    if (!this.size) {
      if (steady) this.noise = rms;
      else if (!isVoice) this.noise = 0.985 * this.noise + 0.015 * rms;
      this.preRoll.push(frame);
      this.preRollSize += frame.length;
      while (this.preRollSize > preRollSamples + frame.length) this.preRollSize -= this.preRoll.shift().length;

      this.candidate = isVoice ? this.candidate + frame.length : Math.max(0, this.candidate - frame.length);
      if (this.candidate >= SAMPLE_RATE * 0.04) {
        this.phrase = this.preRoll;
        this.size = this.preRollSize;
        this.voiced = this.candidate;
        this.preRoll = [];
        this.preRollSize = 0;
      }
      return;
    }
    this.phrase.push(frame);
    this.size += frame.length;
    this.voiced += isVoice ? frame.length : 0;
    this.quiet = isVoice ? 0 : this.quiet + frame.length;
    if (this.quiet >= trailingSilence || this.size >= maxSamples) this.finish();
  }

  finish(manual = false) {
    const emitted = this.speaking;
    if (emitted) {
      let gain = 1;
      if (this.system) {
        let peak = 0;
        for (const frame of this.phrase) {
          for (const sample of frame) peak = Math.max(peak, Math.abs(sample));
        }
        gain = Math.min(128, Math.max(1, 0.65 / peak));
      }
      this.onPhrase(encodeWav(this.phrase, this.size, gain), manual);
    }
    this.preRoll = [];
    this.preRollSize = 0;
    this.candidate = 0;
    this.voiced = 0;
    this.quiet = 0;
    this.size = 0;
    this.phrase = [];
    return emitted;
  }
}

export function encodeWav(frames, sampleCount, gain = 1) {
  const bytes = new ArrayBuffer(44 + sampleCount * 2);
  const data = new DataView(bytes);
  const ascii = (i, text) => [...text].forEach((letter, j) => data.setUint8(i + j, letter.charCodeAt(0)));
  ascii(0, 'RIFF');
  data.setUint32(4, bytes.byteLength - 8, true);
  ascii(8, 'WAVEfmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, SAMPLE_RATE, true);
  data.setUint32(28, SAMPLE_RATE * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  ascii(36, 'data');
  data.setUint32(40, sampleCount * 2, true);
  let index = 44;
  for (const frame of frames) {
    for (const sample of frame) {
      const limited = Math.max(-1, Math.min(1, sample * gain));
      data.setInt16(index, limited * (limited < 0 ? 32768 : 32767), true);
      index += 2;
    }
  }
  return bytes;
}
