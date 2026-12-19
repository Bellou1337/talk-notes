import { SAMPLE_RATE, SpeechSegmenter } from './speech-segmenter.mjs';

class PhraseCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.meterSamples = 0;
    this.energy = 0;
    this.peak = 0;
    this.segmenter = new SpeechSegmenter(
      (wav, manual) => this.port.postMessage({ type: 'phrase', wav, manual }, [wav]),
      { system: options?.processorOptions?.system === true },
    );
    this.port.onmessage = ({ data }) => {
      if (data === 'finish') {
        const emitted = this.segmenter.finish(true);
        this.port.postMessage({ type: 'finished', emitted });
      }
    };
  }

  process(inputs, outputs) {
    const channels = inputs[0];
    if (!channels?.length || !channels[0].length) {
      // Some loopback drivers stop supplying frames during a silent pause.
      if (this.segmenter.size || this.segmenter.candidate) {
        this.segmenter.push(new Float32Array(outputs?.[0]?.[0]?.length || 128));
      }
      return true;
    }
    const frame = new Float32Array(channels[0].length);
    for (const channel of channels) {
      for (let i = 0; i < frame.length; i++) frame[i] += channel[i] / channels.length;
    }
    this.segmenter.push(frame);
    for (const sample of frame) {
      this.peak = Math.max(this.peak, Math.abs(sample));
      this.energy += sample * sample;
    }
    this.meterSamples += frame.length;
    if (this.meterSamples >= SAMPLE_RATE * 0.096) {
      this.port.postMessage({
        type: 'meter', level: this.peak, rms: Math.sqrt(this.energy / this.meterSamples),
        speaking: this.segmenter.speaking,
      });
      this.meterSamples = 0;
      this.peak = 0;
      this.energy = 0;
    }
    return true;
  }
}

registerProcessor('phrase-capture', PhraseCapture);
