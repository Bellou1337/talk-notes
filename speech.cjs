const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { Transform, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const os = require('node:os');

const revision = '32a4c7cc81809bd132e2d935ab99e9e6ab47fbec';
const modelUrl = `https://huggingface.co/csukuangfj/sherpa-onnx-nemo-ctc-giga-am-v3-russian-2025-12-16/resolve/${revision}/`;
const files = [
  ['LICENSE', 1070, 'f00de6715714c7a63d08639cdbfaa40224eefc407302614bd19f1a8b98c875aa'],
  ['tokens.txt', 196, '17cc514451bcceac9c280068c71502f8448f99e9fb1456b8d0761651fd0392f2'],
  ['model.int8.onnx', 224721476, 'f86ebfa0429ced91be6054fc344827e9c6c2572f3c318416cd974b06f66437ec'],
];
const legacyFiles = [
  ['base-encoder.int8.onnx', 29_120_534],
  ['base-decoder.int8.onnx', 130_672_026],
  ['base-tokens.txt', 816_730],
];
const total = files.reduce((sum, [, size]) => sum + size, 0);
const sampleRate = 16_000;

let preparation;
let recognizerPromise;

function modelDir(legacy = false) {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'speech', legacy ? 'whisper-base-int8' : 'gigaam-v3-ctc');
}

async function hasSize(file, size) {
  const info = await fs.stat(file).catch(() => undefined);
  return Boolean(info?.isFile() && info.size === size);
}

async function getSpeechState() {
  const ready = async (dir, list) => (await Promise.all(list.map(([name, size]) => hasSize(path.join(dir,name),size)))).every(Boolean);
  const russianReady = await ready(modelDir(), files);
  const modelReady = russianReady || await ready(modelDir(true), legacyFiles);
  return {
    modelReady, russianReady,
    modelMessage: russianReady ? 'Русская речь · GigaAM v3' : modelReady
      ? 'Whisper готов. Доступна русская модель GigaAM · 225 МБ'
      : 'Загрузите модель русской речи · 225 МБ',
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
    recognizerPromise = undefined;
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
    const { modelReady, russianReady } = await getSpeechState();
    if (!modelReady) throw new Error('Сначала загрузите модель распознавания в настройках.');
    const { OfflineRecognizer } = require('sherpa-onnx-node');
    const dir = modelDir(!russianReady);
    const model = russianReady ? {
      nemoCtc: { model: path.join(dir,'model.int8.onnx') },
      tokens: path.join(dir,'tokens.txt'),
    } : {
      whisper: {
        encoder: path.join(dir,legacyFiles[0][0]),
        decoder: path.join(dir,legacyFiles[1][0]),
        language:'ru', task:'transcribe',
      },
      tokens: path.join(dir,legacyFiles[2][0]),
      modelType:'whisper',
    };
    return OfflineRecognizer.createAsync({
      featConfig: { sampleRate, featureDim: 80 },
      modelConfig: {
        ...model,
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
