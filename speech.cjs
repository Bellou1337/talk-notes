const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { Transform, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const os = require('node:os');

const revision = 'bb53ee204431c90d314c1cc08d28d23e5b7927cc';
const modelUrl = `https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/${revision}/`;
const files = [
  ['base-encoder.int8.onnx', 29_120_534, '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11'],
  ['base-decoder.int8.onnx', 130_672_026, '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d'],
  ['base-tokens.txt', 816_730, 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126'],
];
const total = files.reduce((sum, [, size]) => sum + size, 0);
const sampleRate = 16_000;

let preparation;
let recognizerPromise;

function modelDir() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'speech', 'whisper-base-int8');
}

async function hasSize(file, size) {
  const info = await fs.stat(file).catch(() => undefined);
  return Boolean(info?.isFile() && info.size === size);
}

async function getSpeechState() {
  const dir = modelDir();
  const status = await Promise.all(files.map(([name, size]) => hasSize(path.join(dir, name), size)));
  const modelReady = status.every(Boolean);
  return {
    modelReady,
    modelMessage: modelReady ? 'Локальное распознавание готово' : 'Загрузите модель речи один раз · 161 МБ',
  };
}

async function downloadFile(dir, [name, size, checksum], onBytes) {
  const target = path.join(dir, name);
  if (await hasSize(target, size)) {
    onBytes(size);
    return;
  }
  const temporary = `${target}.partial`;
  const timeout = AbortSignal.timeout(420_000);
  const response = await fetch(new URL(name, modelUrl), { signal: timeout });
  if (!response.ok || !response.body) {
    throw new Error(`Не удалось загрузить модель речи (HTTP ${response.status}). Повторите попытку.`);
  }

  const digest = createHash('sha256');
  let written = 0;
  const verify = new Transform({
    transform(chunk, _encoding, done) {
      written += chunk.byteLength;
      if (written > size) return done(new Error('Размер файла модели не совпал с ожидаемым.'));
      digest.update(chunk);
      onBytes(chunk.byteLength);
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(temporary, { mode: 0o600 }), { signal: timeout });
    if (written !== size || digest.digest('hex') !== checksum) throw new Error('Проверка файла модели не прошла. Повторите загрузку.');
    await fs.rm(target, { force: true });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

async function prepareSpeech(onProgress = () => {}) {
  if (preparation) return preparation;
  preparation = (async () => {
    const dir = modelDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    let downloaded = 0;
    let lastProgress = 0;
    onProgress({ downloaded, total });
    for (const file of files) {
      await downloadFile(dir, file, (count) => {
        downloaded += count;
        const now = Date.now();
        if (now - lastProgress >= 100 || downloaded === total) {
          lastProgress = now;
          onProgress({ downloaded, total });
        }
      });
    }
    return getSpeechState();
  })().finally(() => { preparation = undefined; });
  return preparation;
}

function readPcmWav(bytes) {
  const wave = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (wave.byteLength < 44 || wave.byteLength > 960_044 || wave.toString('ascii', 0, 4) !== 'RIFF' ||
      wave.toString('ascii', 8, 16) !== 'WAVEfmt ' || wave.readUInt32LE(16) !== 16 ||
      wave.readUInt16LE(20) !== 1 || wave.readUInt16LE(22) !== 1 || wave.readUInt32LE(24) !== sampleRate ||
      wave.readUInt16LE(34) !== 16 || wave.toString('ascii', 36, 40) !== 'data' ||
      wave.readUInt32LE(40) !== wave.length - 44 || wave.length % 2 !== 0) {
    throw new Error('Ожидается моно WAV, PCM 16 бит, 16 кГц, до 30 секунд.');
  }
  const samples = new Float32Array((wave.length - 44) / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = wave.readInt16LE(44 + i * 2) / 32768;
  return samples;
}

function getRecognizer() {
  if (recognizerPromise) return recognizerPromise;
  recognizerPromise = (async () => {
    const { modelReady } = await getSpeechState();
    if (!modelReady) throw new Error('Сначала загрузите модель распознавания в настройках.');
    const { OfflineRecognizer } = require('sherpa-onnx-node');
    const dir = modelDir();
    return OfflineRecognizer.createAsync({
      featConfig: { sampleRate, featureDim: 80 },
      modelConfig: {
        whisper: {
          encoder: path.join(dir, files[0][0]),
          decoder: path.join(dir, files[1][0]),
          language: '',
          task: 'transcribe',
        },
        tokens: path.join(dir, files[2][0]),
        modelType: 'whisper',
        numThreads: Math.min(4, os.availableParallelism()),
        provider: 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
    });
  })().catch((error) => {
    recognizerPromise = undefined;
    throw error;
  });
  return recognizerPromise;
}

async function transcribeSpeech({ bytes, signal }) {
  signal?.throwIfAborted();
  const samples = readPcmWav(bytes);
  const recognizer = await getRecognizer();
  signal?.throwIfAborted();
  const stream = recognizer.createStream();
  stream.acceptWaveform({ samples, sampleRate });
  const result = await recognizer.decodeAsync(stream);
  signal?.throwIfAborted();
  return { text: (result.text ?? '').trim().replace(/^\[[^\]]+\]$/u, '').trim() };
}

module.exports = { getSpeechState, prepareSpeech, transcribeSpeech, readPcmWav };
