export const SAMPLE_RATE = 16_000;
const minVoicedSamples = SAMPLE_RATE * 0.24;
const maxSamples = SAMPLE_RATE * 17;
const trailingSilence = SAMPLE_RATE * 0.68;
const preRollSamples = SAMPLE_RATE * 0.3;

function energy(samples) {
  let total = 0;
  for (const sample of samples) total += sample * sample;
  return Math.sqrt(total / samples.length);
}

export class SpeechSegmenter {
  constructor(onPhrase) {
    this.onPhrase = onPhrase;
    this.preRoll = [];
    this.preRollSize = 0;
    this.noise = 0.004;
    this.voiced = 0;
    this.quiet = 0;
    this.size = 0;
    this.phrase = [];
    this.candidate = 0;
  }

  push(frame) {
    const rms = energy(frame);
    const isVoice = rms > Math.max(0.008, this.noise * 2.45);
    if (!this.size) {
      if (!isVoice) this.noise = 0.985 * this.noise + 0.015 * rms;
      this.preRoll.push(frame);
      this.preRollSize += frame.length;
      while (this.preRollSize > preRollSamples + frame.length) this.preRollSize -= this.preRoll.shift().length;

      this.candidate = isVoice ? this.candidate + frame.length : 0;
      if (this.candidate >= SAMPLE_RATE * 0.06) {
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

  finish() {
    if (this.voiced >= minVoicedSamples) this.onPhrase(encodeWav(this.phrase, this.size));
    this.candidate = 0;
    this.voiced = 0;
    this.quiet = 0;
    this.size = 0;
    this.phrase = [];
  }
}

export function encodeWav(frames, sampleCount) {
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
      const limited = Math.max(-1, Math.min(1, sample));
      data.setInt16(index, limited * (limited < 0 ? 32768 : 32767), true);
      index += 2;
    }
  }
  return bytes;
}
