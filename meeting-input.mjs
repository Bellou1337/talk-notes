import { SAMPLE_RATE } from './speech-segmenter.mjs';

export const AUTO = 'auto';

export function savedInput(settings) {
  // Before 1.2 there was no automatic mode, so every profile had a hard-coded input.
  if (!settings?.autoAvailable && ['system','mic:'].includes(settings?.source)) return AUTO;
  return settings?.source || AUTO;
}

export function wantsLoopback(source, supported) {
  return source === 'system' || (source === AUTO && supported);
}

function stop(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

export class MeetingInput {
  constructor({source, supported, devices, onSource, onData, onError, onQuiet}) {
    Object.assign(this,{source, supported, devices, onSource, onData, onError, onQuiet});
    this.closed = false;
  }

  async start() {
    const system = wantsLoopback(this.source, this.supported);
    if (!system) return this.connect(false);
    try {
      await this.connect(true);
    } catch (error) {
      if (this.closed) return;
      if (this.source !== AUTO) throw error;
      await this.fallback();
    }
  }

  async fallback() {
    if (this.closed || this.switching) return;
    this.switching = true;
    this.disconnect();
    this.onSource('switching');
    try {
      await this.connect(false);
    } finally { this.switching = false; }
  }

  async connect(system) {
    const device = this.source.startsWith('mic:') ? this.source.slice(4) : '';
    const stream = system
      ? await this.devices.getDisplayMedia({
          video:true, systemAudio:'include',
          audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},
        })
      : await this.devices.getUserMedia({video:false,audio:{
          ...(device ? {deviceId:{exact:device}} : {}),
          echoCancellation:!device,noiseSuppression:!device,autoGainControl:!device,
        }});
    if (this.closed) return stop(stream);
    this.stream = stream;
    stream.getVideoTracks().forEach(track => track.stop());
    const [track] = stream.getAudioTracks();
    if (!track || track.readyState !== 'live') throw new Error('В источнике нет активной аудиодорожки.');
    const lost = () => {
      if (this.closed || this.stream !== stream) return;
      if (system && this.source === AUTO) this.fallback().catch(this.onError);
      else this.onError(new Error('Источник звука отключён. Проверьте устройство и включите прослушивание ещё раз.'));
    };
    track.onended = lost;
    const ctx = this.context = new AudioContext({sampleRate:SAMPLE_RATE});
    if (ctx.sampleRate !== SAMPLE_RATE) throw new Error('Не удалось подготовить звук с частотой 16 кГц.');
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.mjs', import.meta.url));
    if (this.closed || this.stream !== stream) return;
    const node = this.node = new AudioWorkletNode(ctx,'phrase-capture',{processorOptions:{system}});
    node.onprocessorerror = () => {
      if (this.stream === stream) this.onError(new Error('Обработка звука остановилась. Запустите прослушивание снова.'));
    };
    let lastAudio = performance.now(), quiet = false;
    node.port.onmessage = ({ data }) => {
      if (this.closed || this.stream !== stream) return;
      if (data.type === 'meter' && (data.speaking || data.rms > (system ? 0.00012 : 0.008))) {
        lastAudio = performance.now();
        if (quiet) { quiet = false; this.onQuiet(false); }
      }
      this.onData(data);
    };
    const silent = ctx.createGain();
    silent.gain.value = 0;
    this.input = ctx.createMediaStreamSource(new MediaStream([track]));
    this.input.connect(node).connect(silent).connect(ctx.destination);
    await ctx.resume();
    if (this.closed || this.stream !== stream) return;
    if (track.readyState !== 'live') return lost();
    this.onSource(system ? 'system' : 'mic');
    this.watch = setInterval(() => {
      if (!quiet && performance.now() - lastAudio >= 8000) {
        quiet = true;
        this.onQuiet(true);
      }
    },1000);
  }

  disconnect() {
    clearInterval(this.watch);
    const stream = this.stream;
    this.stream = null;
    this.node?.port.close();
    this.input?.disconnect();
    this.context?.close().catch(() => {});
    this.input = this.node = this.context = null;
    stop(stream);
  }

  close() {
    this.closed = true;
    this.disconnect();
  }
}
