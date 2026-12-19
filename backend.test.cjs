const assert = require('node:assert/strict');
const test = require('node:test');
const { candidatePaths, parseFeatures, makeArgs, buildPrompt, normalizeInput, readAnswer } = require('./backend.cjs');

test('finds Windows npm native binary without executing the shell shim', () => {
  const paths = candidatePaths({ Path: 'C:\\Portable\\bin', APPDATA: 'C:\\User\\AppData\\Roaming' }, 'win32', 'x64', 'C:\\User');
  assert.ok(paths.includes('C:\\Portable\\bin\\codex.exe'));
  assert.ok(paths.includes('C:\\User\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe'));
  assert.ok(!paths.some((candidate) => candidate.endsWith('.cmd')));
});

test('finds the bundled CLI when launched from the Mac Dock', () => {
  const paths = candidatePaths({ PATH: '/usr/bin' }, 'darwin', 'arm64', '/Users/local');
  assert.ok(paths.includes('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'));
});

test('keeps ephemeral read-only settings and drops retired feature flags', () => {
  const features = parseFeatures('shell_tool  stable  true\nhooks  stable false\nmulti_agent  removed  false\n');
  assert.deepEqual([...features], ['shell_tool', 'hooks']);
  const args = makeArgs(features, '/tmp/output.json', '/tmp/schema.json');
  assert.ok(args.includes('--ephemeral'));
  assert.ok(args.includes('--ignore-user-config'));
  assert.ok(args.includes('read-only'));
  assert.ok(args.includes('never'));
  assert.ok(args.includes('shell_tool'));
  assert.ok(!args.includes('multi_agent'));
});

test('puts user text in the data block and only treats audience questions as prompts in listening mode', () => {
  const payload = normalizeInput({ text: 'Продолжим доклад.', mode: 'listen', context: 'Контекст' });
  const prompt = buildPrompt(payload);
  assert.match(prompt, /отбрось повествование/i);
  assert.match(prompt, /ДАННЫЕ\n\n\{"context":"Контекст","extraContext":"","utterance":"Продолжим доклад\."\}$/);
  assert.throws(() => normalizeInput({ text: ' ', mode: 'question' }));
  assert.throws(() => normalizeInput({ text: 'Текст', mode: 'unknown' }));
});

test('normalizes narration to an empty suggestion and rejects malformed output', () => {
  assert.deepEqual(readAnswer('{"isQuestion":false,"question":"не использовать","answer":"не использовать"}'), {
    isQuestion: false, question: '', answer: '',
  });
  assert.deepEqual(readAnswer('{"isQuestion":true,"question":" Где? ","answer":" Здесь. "}'), {
    isQuestion: true, question: 'Где?', answer: 'Здесь.',
  });
  assert.throws(() => readAnswer('{"answer":"неполный объект"}'));
});

test('listening preserves the previous utterance as context only and accepts speech without punctuation', () => {
  const request = { text:'а на тесте', previous:'Как измеряли качество', slide:'Оценка', mode:'listen' };
  const prompt = buildPrompt(normalizeInput(request));
  assert.match(prompt, /без вопросительного знака/);
  const data = JSON.parse(prompt.split('ДАННЫЕ\n\n').at(-1));
  assert.equal(data.previous, request.previous);
  assert.equal(data.slide, request.slide);
  assert.equal(data.utterance, request.text);
  assert.equal(normalizeInput({...request,mode:'question'}).previous, undefined);
});
