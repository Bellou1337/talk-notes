import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeechSegmenter, SAMPLE_RATE, encodeWav } from './speech-segmenter.mjs';
import { readPcmWav } from './speech.cjs';
import { sections, materials } from './notes.mjs';

test('speaker notes keep timing and paragraph breaks across Markdown sections', () => {
  const script = '# Тема\r\n## Начало · 0:00\r\n**Привет**\r\n\r\nТекст\r\n## Итог | 01:20\nКод `a+b`';
  assert.deepEqual(sections(script), [
    { title: 'Начало', time: '0:00', body: 'Привет\n\nТекст' },
    { title: 'Итог', time: '01:20', body: 'Код a+b' },
  ]);
  assert.deepEqual(sections('  '), []);
  assert.equal(sections('Простой текст', 'Тема')[0].title, 'Тема');
});

test('the active profile fits the context budget with reference materials first', () => {
  const { context, extraContext } = materials({ context: 'Описание', script: 'а'.repeat(50000) });
  assert.equal(context.length, 40000);
  assert.equal(extraContext.length, 8000);
  assert.ok(context.startsWith('Описание\n\n'));
});

test('WAV sent from worklet matches recognizer, clips peaks and rejects malformed header', () => {
  const wave = encodeWav([Float32Array.of(0, -2, 0.5, 1.5)], 4);
  const samples = readPcmWav(wave);
  assert.deepEqual([...samples], [0,-1,16383/32768,32767/32768]);
  new DataView(wave).setUint32(24, 44100, true);
  assert.throws(() => readPcmWav(wave), /16 кГц/);
});

function feed(segmenter, seconds, level) {
  for (let i = 0; i < seconds * SAMPLE_RATE / 128; i++) segmenter.push(new Float32Array(128).fill(level));
}
test('silence and short transients are ignored, speech is separated at pauses', () => {
  const wavs = [];
  const vad = new SpeechSegmenter(wav => wavs.push(wav));
  feed(vad, 1, 0);
  feed(vad, .1, .2);
  feed(vad, 1, 0);
  assert.equal(wavs.length, 0);
  feed(vad, 1, .2);
  feed(vad, .3, 0);
  feed(vad, 1, .2);
  feed(vad, 1, 0);
  assert.equal(wavs.length, 1);
  assert.ok(readPcmWav(wavs[0]).length > SAMPLE_RATE * 2.3);
});
test('manual finish works on a noisy background and does not duplicate the last phrase', () => {
  const wavs = [];
  const vad = new SpeechSegmenter(wav => wavs.push(wav));
  feed(vad, 1, .015);
  feed(vad, 2, .14);
  vad.finish();
  vad.finish();
  assert.equal(wavs.length, 1);
  feed(vad, 18, .2);
  assert.equal(wavs.length, 2);
  assert.ok(readPcmWav(wavs[1]).length < SAMPLE_RATE * 18);
});

import { forDeck } from './notes.mjs';
test('numbered slides align with PDF despite preface, extras and missing notes', () => {
  const script = '# План\nНе читать\n## 1. Вступление · 0:00\nНачало\n## 3. Выводы\nИтог\n## Резерв\nДополнения';
  const pages = sections(script);
  assert.equal(pages.length, 4);
  const slides = forDeck(pages, 3);
  assert.equal(slides[0].body, 'Начало');
  assert.match(slides[1].body, /нет заметок/);
  assert.equal(slides[2].body, 'Итог');
  assert.equal(forDeck(sections('## Первый\nРаз\n## Второй\nДва'),2)[1].body,'Два');
});
test('a blank title slide does not move the remaining notes to earlier slides', () => {
  const script = '## 1. Заголовок\n## 2. Задача\nПроблема\n## 3. Цель\nИтог';
  const pages = forDeck(sections(script), 3);
  assert.match(pages[0].body, /нет заметок/);
  assert.equal(pages[1].body, 'Проблема');
  assert.equal(pages[2].body, 'Итог');
});

function feedQuietSpeech(vad) {
  // Eight-millisecond frames, syllables separated by low-energy consonants.
  for (let i = 0; i < 10; i++) {
    feed(vad, .032, .0009);
    feed(vad, .016, .0003);
    feed(vad, .016, 0);
  }
}

test('loopback detects soft syllables, keeps pauses and limits WAV gain', () => {
  const wavs = [];
  const vad = new SpeechSegmenter(wav => wavs.push(wav), { system:true });
  feedQuietSpeech(vad);
  assert.equal(vad.speaking, true);
  feed(vad, .8, 0);
  assert.equal(wavs.length, 0);
  feedQuietSpeech(vad);
  feed(vad, 1, 0);
  assert.equal(wavs.length, 1);
  assert.equal(vad.speaking, false);
  const samples = readPcmWav(wavs[0]);
  assert.ok(samples.length > SAMPLE_RATE * 2.8);
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)),0);
  assert.ok(peak >= .1 && peak < 1);

  const mic = new SpeechSegmenter(() => assert.fail('microphone noise detected as speech'));
  feedQuietSpeech(mic);
  feed(mic, 1, 0);
});

test('loopback rejects stationary noise and isolated transients, even after leading silence', () => {
  for (const silence of [0, .032, .105, .31]) {
    const vad = new SpeechSegmenter(() => assert.fail('unexpected WAV'), { system:true });
    feed(vad, silence, 0);
    feed(vad, 1.6, .001);
    feed(vad, 1.1, 0);
    feed(vad, 1.6, .04);
    feed(vad, 1.1, 0);
    feed(vad, .096, .1);
    feed(vad, 1.1, 0);
    vad.finish();
  }
});

test('manual finish clears pre-roll, emits a single complete fragment and avoids clipping', () => {
  const wavs = [];
  const vad = new SpeechSegmenter(wav => wavs.push(wav), { system:true });
  feed(vad, .024, .97);
  vad.finish();
  feedQuietSpeech(vad);
  feed(vad, .016, -.03);
  vad.finish();
  vad.finish();
  assert.equal(wavs.length, 1);
  const samples = readPcmWav(wavs[0]);
  assert.ok(samples[0] > 0 && samples[0] < .05);
  assert.ok(samples.at(-1) < -.6 && samples.at(-1) > -.7);
});

test('worklet sends raw meter data and flushes speech when loopback has no more channels', async () => {
  const messages = [];
  let Processor;
  globalThis.AudioWorkletProcessor = class {
    port = { postMessage: message => messages.push(message) };
  };
  globalThis.registerProcessor = (_, ctor) => { Processor = ctor; };
  try {
    await import('./capture-worklet.mjs');
    const capture = new Processor({ processorOptions: { system:true } });
    feedQuietSpeech({ push(frame) { capture.process([[frame]]); } });
    const meter = messages.find(message => message.type === 'meter' && message.speaking);
    assert.ok(meter.rms > 0 && meter.rms < meter.level && meter.level < .001);
    for (let i = 0; i < 130; i++) capture.process([[]], [[]]);
    capture.port.onmessage({ data:'finish' });
    const phrases = messages.filter(message => message.type === 'phrase');
    assert.equal(phrases.length, 1);
    assert.ok(readPcmWav(phrases[0].wav).length > SAMPLE_RATE);
    assert.equal(phrases[0].manual, false);
    assert.deepEqual(messages.at(-1), { type: 'finished', emitted: false });

    feedQuietSpeech({ push(frame) { capture.process([[frame]]); } });
    capture.port.onmessage({ data:'finish' });
    assert.equal(messages.at(-2).type, 'phrase');
    assert.equal(messages.at(-2).manual, true);
    assert.deepEqual(messages.at(-1), { type: 'finished', emitted: true });
    capture.port.onmessage({ data:'finish' });
    assert.deepEqual(messages.at(-1), { type: 'finished', emitted: false });
  } finally {
    delete globalThis.registerProcessor;
    delete globalThis.AudioWorkletProcessor;
  }
});

test('a sustained vowel near the start or middle does not suppress softer words that follow', () => {
  for (const prefix of [false, true]) {
    const wavs = [];
    const vad = new SpeechSegmenter(wav => wavs.push(wav), { system:true });
    feed(vad, .25, 0);
    if (prefix) feedQuietSpeech(vad);
    feed(vad, prefix ? .55 : .21, .0025);
    feedQuietSpeech(vad);
    feedQuietSpeech(vad);
    assert.equal(wavs.length, 0, 'a word was cut off before the pause');
    feed(vad, 1, 0);
    assert.equal(wavs.length, 1);
    const samples = readPcmWav(wavs[0]);
    assert.ok(samples.length > SAMPLE_RATE * (prefix ? 3.2 : 2.45));
  }
});
