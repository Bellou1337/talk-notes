import { SpeechSegmenter } from './speech-segmenter.mjs';

class PhraseCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.meterFrames = 0;
    this.peak = 0;
    this.segmenter = new SpeechSegmenter((wav) => this.port.postMessage({ type: 'phrase', wav }, [wav]));
    this.port.onmessage = ({ data }) => {
      if (data === 'finish') this.segmenter.finish();
    };
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length || !channels[0].length) return true;
    const frame = new Float32Array(channels[0].length);
    for (const channel of channels) {
      for (let i = 0; i < frame.length; i++) frame[i] += channel[i] / channels.length;
    }
    for (const sample of frame) this.peak = Math.max(this.peak, Math.abs(sample));
    if (++this.meterFrames >= 12) {
      this.port.postMessage({ type: 'meter', level: this.peak });
      this.meterFrames = 0;
      this.peak = 0;
    }
    this.segmenter.push(frame);
    return true;
  }
}

registerProcessor('phrase-capture', PhraseCapture);
