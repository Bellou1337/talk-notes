const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, Menu, screen, session, systemPreferences } = require('electron');
const { answerQuestion, getEngineState } = require('./backend.cjs');
const { getSpeechState, prepareSpeech, transcribeSpeech } = require('./speech.cjs');
const { minimizeWindows, showWindowsPresentation } = require('./window-pair.cjs');

const indexPath = path.join(__dirname, 'index.html');
const indexUrl = pathToFileURL(indexPath).href;
const viewerPath = path.join(__dirname, 'viewer.html');
const viewerUrl = pathToFileURL(viewerPath).href;
const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const [macMajor = 0, macMinor = 0] = isMac ? process.getSystemVersion().split('.').map(Number) : [];
const supportsSystemAudio = isWindows || (isMac && (macMajor > 14 || (macMajor === 14 && macMinor >= 2)));
const audioModes = supportsSystemAudio ? ['mic', 'system'] : ['mic'];
const maxAudioBytes = 1_500_000;
const maxDeckBytes = 100 * 1024 * 1024;
const hotkeys = { visibility: false, listening: false };
const requests = new Map();
let overlay = null;
let deck = null;

function fromOverlay(frame) {
  return frame && frame === overlay?.webContents.mainFrame && frame.url === indexUrl;
}

function fromDeck(frame) {
  return frame && frame === deck?.window.webContents?.mainFrame && frame.url === viewerUrl;
}

function send(channel, payload) {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send(channel, payload);
}

function showOverlay() {
  if (!overlay || overlay.isDestroyed()) overlay = openWindow();
  if (overlay.isMinimized()) overlay.restore();
  overlay.show();
  overlay.focus();
}

function setPinned(window, enabled) {
  window.setAlwaysOnTop(enabled, enabled ? 'floating' : 'normal');
  if (isMac) window.setVisibleOnAllWorkspaces(enabled, { visibleOnFullScreen: enabled });
  return window.isAlwaysOnTop();
}

function placeDeck(presentation) {
  const { notes, window, previousBounds } = presentation;
  const { workArea } = screen.getDisplayMatching(previousBounds);
  const [minNotesWidth] = notes.getMinimumSize();
  const notesWidth = Math.max(minNotesWidth, Math.round(workArea.width / 3));
  const gap = 12;
  const availableWidth = workArea.width - notesWidth - gap;
  const bounds = window.getBounds();
  const content = window.getContentBounds();
  const frameWidth = bounds.width - content.width;
  const frameHeight = bounds.height - content.height;
  const frameLeft = content.x - bounds.x;
  const frameTop = content.y - bounds.y;
  const height = Math.min(Math.floor((availableWidth - frameWidth) * 9 / 16), workArea.height - frameHeight);
  if (height < 1) throw new Error('На этом дисплее не хватает места для двух окон.');
  const width = Math.floor(height * 16 / 9);

  window.setContentBounds({
    x: workArea.x + Math.floor((availableWidth - width - frameWidth) / 2) + frameLeft,
    y: workArea.y + Math.floor((workArea.height - height - frameHeight) / 2) + frameTop,
    width,
    height,
  });
  notes.setBounds({
    x: workArea.x + workArea.width - notesWidth,
    y: workArea.y,
    width: notesWidth,
    height: workArea.height,
  });
}

function closeDeck(notify = true) {
  if (!deck || deck.window.isDestroyed()) return;
  deck.notifyOnClose = notify;
  deck.window.destroy();
}

function failDeck(presentation, message) {
  if (deck !== presentation) return;
  send('overlay:deck-event', { type: 'error', message });
  closeDeck(false);
}

function openDeck(bytes) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 5 || bytes.byteLength > maxDeckBytes) {
    throw new Error('Выберите PDF размером до 100 МБ.');
  }
  if (!Buffer.from(bytes, 0, Math.min(bytes.byteLength, 1024)).includes('%PDF-')) {
    throw new Error('Выбранный файл не похож на PDF.');
  }

  const previousBounds = deck?.previousBounds || overlay.getBounds();
  closeDeck(false);
  const window = new BrowserWindow({
    title: 'Презентация',
    width: 640,
    height: 360,
    useContentSize: true,
    show: false,
    backgroundColor: '#0d0e11',
    webPreferences: {
      session: session.fromPartition('defense-overlay-deck'),
      preload: path.join(__dirname, 'viewer-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });
  const presentation = { window, notes: overlay, bytes, previousBounds, count: null, pendingPage: null, notifyOnClose: true };
  deck = presentation;

  if (isWindows) window.removeMenu();
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('render-process-gone', () => failDeck(presentation, 'Окно презентации перестало отвечать.'));
  window.once('closed', () => {
    clearTimeout(presentation.readyTimeout);
    if (deck !== presentation) return;
    deck = null;
    if (presentation.notes === overlay && !overlay.isDestroyed()) {
      overlay.setBounds(presentation.previousBounds);
      if (presentation.notifyOnClose) send('overlay:deck-event', { type: 'closed' });
    }
  });

  try { placeDeck(presentation); }
  catch (error) {
    closeDeck(false);
    throw error;
  }
  presentation.readyTimeout = setTimeout(() => failDeck(presentation, 'Не удалось подготовить первый слайд за минуту.'), 60_000);
  window.loadFile(viewerPath).catch(() => failDeck(presentation, 'Не удалось открыть окно презентации.'));
}

function setDeckPage(number) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Неверный номер слайда.');
  if (!deck || deck.window.isDestroyed()) return;
  if (deck.count === null) deck.pendingPage = number;
  else if (number <= deck.count) deck.window.webContents.send('deck:page', number);
}

function installDeckIpc() {
  ipcMain.handle('deck:bytes', (event) => {
    if (!fromDeck(event.senderFrame)) throw new Error('Запрос отклонён.');
    return deck.bytes;
  });
  ipcMain.on('deck:event', (event, update) => {
    if (!fromDeck(event.senderFrame) || !update || typeof update !== 'object') return;
    const presentation = deck;
    if (update.type === 'ready' && presentation.count === null && Number.isSafeInteger(update.count) && update.count > 0) {
      presentation.count = update.count;
      clearTimeout(presentation.readyTimeout);
      if (isWindows) showWindowsPresentation(presentation);
      else {
        presentation.window.showInactive();
        if (presentation.notes === overlay && overlay.isVisible()) overlay.focus();
      }
      send('overlay:deck-event', { type: 'ready', count: update.count });
      if (presentation.pendingPage !== null) setDeckPage(Math.min(presentation.pendingPage, presentation.count));
    } else if (update.type === 'error' && typeof update.message === 'string') {
      failDeck(presentation, update.message.trim().slice(0, 360) || 'Не удалось показать PDF.');
    } else if (update.type === 'key' && presentation.count !== null && typeof update.key === 'string' && update.key.length <= 32) {
      send('overlay:deck-event', { type: 'key', key: update.key });
    }
  });
}

function installPermissions(overlaySession) {
  const isOverlayWindow = (contents) => overlay && contents === overlay.webContents && contents.getURL() === indexUrl;
  overlaySession.setPermissionCheckHandler((contents, permission, origin, details) => {
    return Boolean(isOverlayWindow(contents) && permission === 'media' && details.isMainFrame && details.mediaType === 'audio');
  });
  overlaySession.setPermissionRequestHandler(async (contents, permission, callback, details) => {
    const audio = details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio';
    const systemAudio = supportsSystemAudio && permission === 'display-capture';
    const requestAllowed = isOverlayWindow(contents) && details.isMainFrame && ((permission === 'media' && audio) || systemAudio);
    if (requestAllowed && isMac && permission === 'media') {
      try { callback(await systemPreferences.askForMediaAccess('microphone') && isOverlayWindow(contents)); }
      catch { callback(false); }
    } else callback(Boolean(requestAllowed));
  });
  overlaySession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!supportsSystemAudio || !fromOverlay(request.frame) || !request.userGesture || !request.audioRequested) {
      callback(null);
      return;
    }
    let source;
    try {
      [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    } catch {
      callback(null);
      return;
    }
    callback(source && fromOverlay(request.frame) ? { video: source, audio: 'loopback' } : null);
  });
}

function openWindow() {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const width = Math.min(506, workArea.width);
  const height = Math.min(742, workArea.height);
  const overlaySession = session.fromPartition('persist:defense-overlay');
  const window = new BrowserWindow({
    title: 'Talk Notes',
    width,
    height,
    minWidth: Math.min(358, workArea.width),
    minHeight: Math.min(450, workArea.height),
    x: workArea.x + workArea.width - width - Math.min(20, workArea.width - width),
    y: workArea.y + Math.min(26, workArea.height - height),
    backgroundColor: '#09090a',
    ...(isMac ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 15, y: 18 } } : { frame: false }),
    show: false,
    webPreferences: {
      session: overlaySession,
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });

  setPinned(window, true);
  if (isWindows || isMac) window.setContentProtection(true);
  installPermissions(overlaySession);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.on('show', () => send('overlay:visibility', true));
  window.on('restore', () => {
    if (isWindows && deck) deck.notesHidden = false;
    send('overlay:visibility', true);
  });
  for (const event of ['hide', 'minimize']) window.on(event, () => send('overlay:visibility', false));
  window.on('closed', () => {
    overlay = null;
    closeDeck(false);
    for (const controller of requests.values()) controller.abort();
    requests.clear();
  });
  window.loadFile(indexPath).catch((error) => {
    console.error('Не удалось открыть интерфейс оверлея:', error.message);
    app.exit(1);
  });
  return window;
}

function bind(channel, handler) {
  ipcMain.handle(`overlay:${channel}`, (event, ...args) => {
    if (!fromOverlay(event.senderFrame)) throw new Error('Запрос отклонён.');
    return handler(...args);
  });
}

function validRequestId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
}

async function withRequest(id, action) {
  if (!validRequestId(id) || requests.has(id)) throw new Error('Запрос уже выполняется или имеет неверный идентификатор.');
  if (requests.size >= 4) throw new Error('Дождитесь завершения предыдущих запросов.');
  const controller = new AbortController();
  requests.set(id, controller);
  try { return await action(controller.signal); }
  finally { requests.delete(id); }
}

function installIpc() {
  installDeckIpc();
  bind('state', async () => {
    const [engine, speech] = await Promise.all([getEngineState(), getSpeechState()]);
    return {
      ...engine, ...speech, platform: process.platform, audioModes, hotkeys: { ...hotkeys },
      contentProtectionEnabled: Boolean((isWindows || isMac) && overlay?.isContentProtected()),
      pinned: Boolean(overlay?.isAlwaysOnTop()),
    };
  });
  bind('prepare-speech', () => prepareSpeech((progress) => send('overlay:model-progress', progress)));
  bind('answer', (payload) => withRequest(payload?.requestId, (signal) => answerQuestion(payload, signal)));
  bind('transcribe', (payload) => {
    const { bytes, mimeType, requestId } = payload || {};
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 44 || bytes.byteLength > maxAudioBytes || mimeType !== 'audio/wav') {
      throw new Error('Передайте короткий аудиофрагмент в формате WAV.');
    }
    return withRequest(requestId, (signal) => transcribeSpeech({ bytes, mimeType, signal }));
  });
  bind('cancel', (id) => {
    if (validRequestId(id)) requests.get(id)?.abort();
  });
  bind('pin', (enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('Неизвестный режим окна.');
    return setPinned(overlay, enabled);
  });
  bind('minimize', () => {
    if (isWindows) minimizeWindows(overlay, deck);
    else overlay.minimize();
  });
  bind('hide', () => {
    if (hotkeys.visibility) overlay.hide();
    else {
      // Without a global shortcut Esc must leave a taskbar entry to reopen notes.
      if (isWindows && deck) deck.notesHidden = true;
      overlay.minimize();
    }
  });
  bind('close', () => overlay.close());
  bind('open-deck', openDeck);
  bind('deck-page', setDeckPage);
  bind('close-deck', () => closeDeck());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showOverlay);
  app.whenReady().then(() => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: isMac ? 'appMenu' : 'fileMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]));
    installIpc();
    hotkeys.visibility = globalShortcut.register('CommandOrControl+Shift+J', () => {
      if (overlay?.isVisible() && !overlay.isMinimized()) overlay.hide();
      else showOverlay();
    });
    hotkeys.listening = globalShortcut.register('CommandOrControl+Shift+L', () => {
      if (!overlay?.isVisible() || overlay.isMinimized()) return;
      send('overlay:shortcut', 'toggle-listening');
    });
    overlay = openWindow();
    app.on('activate', showOverlay);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => globalShortcut.unregisterAll());
}
