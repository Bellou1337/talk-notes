const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const { _electron } = require('playwright-core');

async function run() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'talk-notes-restore-'));
  const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  let app;
  try {
    let entry = root;
    if (process.platform !== 'win32') {
      // Exercise the Windows event handlers with real host windows, without changing production files.
      console.log('Testing Windows handlers on ' + process.platform + '. Native Windows taskbar is not emulated.');
      entry = path.join(dir,'source');
      await fs.mkdir(entry);
      for (const file of await fs.readdir(root)) {
        if (file === 'main.cjs') {
          const main = await fs.readFile(path.join(root,file),'utf8');
          assert.match(main, /const isWindows = process.platform === 'win32';/);
          await fs.writeFile(path.join(entry,file),main.replace("const isWindows = process.platform === 'win32';","const isWindows = true;"));
        } else if (file === 'pdf' || file === 'node_modules') {
          await fs.symlink(path.join(root,file),path.join(entry,file),'dir');
        } else if (/\.(cjs|mjs|css|html)$|^package\.json$/.test(file)) {
          await fs.copyFile(path.join(root,file),path.join(entry,file));
        }
      }
    }
    app = await _electron.launch({
      executablePath:require('electron'),
      args:['--user-data-dir='+path.join(dir,'profile'),'--use-fake-device-for-media-stream',entry],
    });
    const panel = await app.firstWindow();
    panel.setDefaultTimeout(7500);
    await panel.waitForLoadState();
    const pdf = await app.evaluate(async ({BrowserWindow}) => {
      const blank = new BrowserWindow({ show:false, webPreferences:{sandbox:true} });
      try {
        await blank.loadURL('data:text/html,' + encodeURIComponent('<p>First</p><p style="break-before:page">Second</p>'));
        return (await blank.webContents.printToPDF({landscape:true})).toString('base64');
      } finally { blank.destroy(); }
    });
    const state = () => app.evaluate(({BrowserWindow}) => Object.fromEntries(BrowserWindow.getAllWindows().map(w=>[
      w.webContents.getURL().endsWith('viewer.html')?'slides':'notes',
      w.isMinimized()?'minimized':w.isVisible()?'visible':'hidden',
    ])));
    async function expectWindows(expected) {
      for (let n=0;n<75;n++) {
        const actual=await state();
        if(Object.keys(expected).length===Object.keys(actual).length &&
            Object.entries(expected).every(([key,v])=>actual[key]===v)) return;
        await delay(100);
      }
      assert.deepEqual(await state(), expected);
    }
    const minimize = () => panel.evaluate(() => document.getElementById('minimize').click());
    const restore = target => app.evaluate(({BrowserWindow},target) => {
      const win = BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith(target==='notes'?'index.html':'viewer.html'));
      win.restore();
    },target);
    await expectWindows({notes:'visible'});
    await minimize();
    await expectWindows({notes:'minimized'});
    await restore('notes');
    await expectWindows({notes:'visible'});
    await panel.click('.tab[data-tab=settings]');
    await panel.fill('#script-text', '## 1. Введение\nПервый слайд\n## 2. Итоги\n'+'Второй слайд. '.repeat(400));
    const opened = app.waitForEvent('window',{timeout:7500});
    await panel.setInputFiles('#deck-file',{name:'Slides.pdf',mimeType:'application/pdf',buffer:Buffer.from(pdf,'base64')});
    const viewer = await opened;
    await viewer.waitForSelector('canvas[data-page="1"]',{timeout:7500});
    await panel.waitForFunction(()=>document.querySelector('#slide-number').innerText==='Слайд 1 из 2');
    await viewer.keyboard.press('ArrowRight');
    await viewer.waitForSelector('canvas[data-page="2"]',{timeout:7500});
    const offset=await panel.evaluate(()=>{const notes=document.querySelector('#notes');notes.scrollTop=185;return notes.scrollTop;});
    assert.ok(offset>0);
    for(const target of ['slides','notes']) {
      await minimize();
      await expectWindows({notes:'minimized', slides:'minimized'});
      await restore(target);
      await expectWindows({notes:'visible', slides:'visible'});
      assert.equal(await panel.innerText('#slide-number'),'Слайд 2 из 2');
      assert.equal(await panel.evaluate(()=>document.querySelector('#notes').scrollTop),offset);
      assert.equal(await viewer.locator('canvas[data-page="2"]').count(),1);
    }
    await panel.click('#open-deck');
    await expectWindows({notes:'visible'});
    console.log('Restored the app alone and the pair from each window. Page 2 and notes scroll offset retained.');
  } finally {
    await app?.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
