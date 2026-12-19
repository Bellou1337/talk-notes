const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

async function run() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'talk-notes-'));
  let app;
  const launch = async () => {
    app = await _electron.launch({
      executablePath: process.env.TALK_NOTES_BINARY || require('electron'),
      args: ['--user-data-dir=' + dir, '--use-fake-device-for-media-stream', ...(process.env.TALK_NOTES_BINARY ? [] : [path.resolve(__dirname, '..')])],
    });
    const panel = await app.firstWindow();
    panel.setDefaultTimeout(7500);
    await panel.waitForLoadState();
    return panel;
  };

  try {
    let notes = await launch();
    const pdf = await app.evaluate(async ({BrowserWindow}) => {
      const blank = new BrowserWindow({ show:false, webPreferences:{sandbox:true} });
      try {
        await blank.loadURL('data:text/html,' + encodeURIComponent('<p>First</p><p style="break-before:page">Second</p>'));
        return (await blank.webContents.printToPDF({landscape:true})).toString('base64');
      } finally { blank.destroy(); }
    });
    await notes.click('.tab[data-tab=settings]');
    await notes.fill('#script-text', '## 1. Введение\nПервый слайд\n## 2. Итоги\nВторой слайд');
    const opened = app.waitForEvent('window',{timeout:7500});
    await notes.setInputFiles('#deck-file', { name:'Example.pdf', mimeType:'application/pdf', buffer:Buffer.from(pdf,'base64') });
    const viewer = await opened;
    await viewer.waitForSelector('canvas[data-page="1"]',{timeout:7500});
    await notes.waitForFunction(() => document.getElementById('slide-number').innerText === 'Слайд 1 из 2');
    await viewer.keyboard.press('ArrowRight');
    await viewer.waitForSelector('canvas[data-page="2"]',{timeout:7500});
    assert.equal(await notes.innerText('#slide-text'), 'Второй слайд');
    await notes.keyboard.press('ArrowLeft');
    await viewer.waitForSelector('canvas[data-page="1"]',{timeout:7500});
    assert.equal(await notes.innerText('#slide-text'), 'Первый слайд');
    await notes.click('#clock');
    assert.equal(await notes.getAttribute('#clock','aria-pressed'),'false');
    await app.evaluate(({ipcMain}) => {
      for (const action of ['state','transcribe','answer']) ipcMain.removeHandler('overlay:' + action);
      ipcMain.handle('overlay:state', () => ({
        engineReady: true, modelReady: true, platform: process.platform, audioModes: ['mic','system'], hotkeys: {},
      }));
      ipcMain.handle('overlay:transcribe', () => ({text:'Какой результат?'}));
      ipcMain.handle('overlay:answer', (_, data) => ({isQuestion:true,question:data.text,answer:'Ответ на ' + data.text}));
    });
    await notes.click('.tab[data-tab=settings]');
    await notes.click('#refresh');
    await notes.waitForFunction(() => !document.getElementById('refresh').disabled);
    await notes.click('.tab[data-tab=notes]');
    await notes.evaluate(() => {
      window.micCalls = 0;
      navigator.mediaDevices.getUserMedia = async () => {
        window.micCalls++;
        return window.testSignal.createMediaStreamDestination().stream;
      };
      navigator.mediaDevices.getDisplayMedia = async () => {
        const ctx = new AudioContext({sampleRate:16000});
        const dest = ctx.createMediaStreamDestination();
        const signal = ctx.createOscillator();
        const gain = ctx.createGain();
        for (let i=0;i<27;i++) gain.gain.setValueAtTime(i%2 ? .002 : .00045,ctx.currentTime+i*.03);
        signal.connect(gain).connect(dest);
        signal.start(ctx.currentTime + 0.1);
        signal.stop(ctx.currentTime + 0.8);
        window.testSignal = ctx;
        return dest.stream;
      };
    });
    await notes.click('#listen');
    await notes.click('#decline-audio');
    assert.equal(await notes.evaluate(() => Boolean(window.testSignal)), false);
    await notes.click('#listen');
    await notes.click('#allow-audio');
    await notes.waitForSelector('#live-answer');
    assert.equal(await notes.innerText('#live-body'),'Ответ на Какой результат?');
    assert.equal(await notes.innerText('#slide-text'), 'Первый слайд');
    assert.equal(await viewer.locator('canvas[data-page="1"]').count(),1);
    assert.equal(await viewer.locator('body').innerText(),'');
    assert.equal(await notes.innerText('#current-input'), 'Системный звук');
    assert.equal(await notes.innerText('#heard'), 'Какой результат?');
    assert.equal(await notes.evaluate(() => window.micCalls),0);
    await notes.click('#correct');
    assert.equal(await notes.inputValue('#question'),'Какой результат?');
    await notes.click('#listen');
    await notes.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => { throw new Error('No loopback'); };
    });
    await notes.click('#listen');
    await notes.waitForFunction(() => document.getElementById('current-input').textContent === 'Микрофон · резерв');
    assert.equal(await notes.evaluate(() => window.micCalls),1);
    await notes.click('#listen');
    await notes.click('.tab[data-tab=answers]');
    await notes.fill('#question','Другой вопрос');
    await notes.click('#ask');
    await notes.waitForFunction(() => document.querySelectorAll('.answer-card').length === 2);
    await notes.click('.tab[data-tab=notes]');
    assert.equal(await notes.isVisible('#live-answer'),false);
    await notes.click('#open-deck');
    await notes.waitForFunction(() => document.querySelector('#open-deck').textContent === 'Начать показ');
    await notes.setInputFiles('#deck-file', {name:'Bad.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.6\ninvalid\n%%EOF')});
    await notes.waitForSelector('#notice.error:not([hidden])');
    await app.close();
    notes = await launch();
    assert.equal(await notes.textContent('#deck-name'),'Example.pdf');
    await notes.click('#open-deck');
    await notes.waitForFunction(() => document.getElementById('slide-number').innerText === 'Слайд 1 из 2');
    await notes.click('.tab[data-tab=settings]');
    await notes.click('#new-profile');
    assert.equal(await notes.inputValue('#script-text'),'');
    assert.equal(await notes.textContent('#deck-name'),'Файл не выбран');
    console.log('Показ PDF, навигация, перезапуск, ошибка замены и изоляция профилей проверены.');
  } finally {
    await app?.close();
    await fs.rm(dir, {recursive:true,force:true,maxRetries:3});
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
