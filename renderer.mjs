import { savedDeck } from './decks.mjs';
import { sections, materials, forDeck } from './notes.mjs';
import { SAMPLE_RATE } from './speech-segmenter.mjs';

const $ = id => document.getElementById(id);
const api = window.overlay;
document.body.classList.toggle('mac', navigator.platform.startsWith('Mac'));
const storageKey = 'talk-notes-v1';
const newProfile = () => ({ id: crypto.randomUUID(), title: '', script: '', context: '' });
let state, session, manualId, noticeTimer;
let page = 0;
let tab = 'notes';
let pages = [];
let deckCount = 0;
let loadingDeck = false;
let pendingFile;
let fontSize = Number(localStorage.getItem('notes-size')) || 20;
let scrolling = false;
let scrollFrame;
let profiles = [newProfile()];
let active = profiles[0];
let source = 'mic:';
let confirmedSource;
let liveVisible = false;
let startTime = null, accumulated = 0, clockTimer;

function drawTime() {
  const ms = accumulated + (startTime === null ? 0 : performance.now() - startTime);
  const seconds = Math.floor(ms / 1000);
  $('elapsed').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0');
}
function setTimer(running, reset = false) {
  clearInterval(clockTimer);
  if (startTime !== null) accumulated += performance.now() - startTime;
  if (reset) accumulated = 0;
  startTime = running ? performance.now() : null;
  $('clock').setAttribute('aria-pressed', running);
  $('clock').title = running ? 'Приостановить таймер' : 'Запустить таймер';
  drawTime();
  if (running) clockTimer = setInterval(drawTime, 500);
}
$('clock').onclick = () => setTimer(startTime === null);
function hideAnswer() {
  liveVisible = false;
  $('live-answer').hidden = true;
  $('live-question').textContent = '';
  $('live-body').textContent = '';
}
$('dismiss').onclick = hideAnswer;

function notice(text, error = false) {
  clearTimeout(noticeTimer);
  $('notice').classList.toggle('error', error);
  $('notice').textContent = text;
  $('notice').hidden = !text;
  if (text) noticeTimer = setTimeout(() => { $('notice').hidden = true; }, error ? 10000 : 4500);
}

function report(error) {
  const message = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  notice(message.slice(0, 250), true);
}

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ profiles, id: active.id, source }));
    return true;
  } catch {
    notice('Не удалось сохранить данные. Проверьте свободное место или сократите материалы.', true);
  }
}

function showTab(next) {
  tab = next;
  if (tab !== 'notes') pauseReading();
  $('present-bar').hidden = tab !== 'notes';
  $('transport').hidden = tab !== 'notes' || !pages.length;
  $('live-answer').hidden = !liveVisible || tab !== 'notes';
  for (const item of document.querySelectorAll('.tab')) {
    const selected = item.dataset.tab === next;
    item.classList.toggle('selected', selected);
    if (selected) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
    $(item.dataset.tab).hidden = !selected;
  }
  $('page-controls').hidden = tab !== 'notes' || pages.length < 2;
}

function renderPage(index) {
  pauseReading();
  const next = Math.max(0, Math.min(index, pages.length - 1));
  if (deckCount && next !== page) api.deckPage(next + 1).catch(report);
  page = next;
  $('transport').hidden = tab !== 'notes' || !pages.length;
  $('reading-tools').hidden = !pages.length;
  $('clock').hidden = !deckCount;
  $('open-deck').classList.toggle('showing', Boolean(deckCount));
  $('open-deck').textContent = deckCount ? 'Завершить' : active.deck ? 'Начать показ' : 'Открыть PDF';
  $('open-deck').title = active.deck || 'Выбрать PDF';
  $('deck-name').textContent = active.deck || 'Файл не выбран';
  $('remove-deck').hidden = !active.deck;
  const section = pages[page];
  $('notes-empty').hidden = Boolean(section);
  $('notes-view').hidden = !section;
  $('page-controls').hidden = tab !== 'notes' || pages.length < 2;
  if (!section) return;
  $('slide-title').textContent = section.title;
  $('slide-time').textContent = section.time;
  $('slide-number').textContent = (deckCount ? 'Слайд ' : 'Раздел ') + (page + 1) + ' из ' + pages.length;
  $('slide-text').replaceChildren(...section.body.split(/\n\s*\n/).map(line => {
    const block = document.createElement('p');
    block.textContent = line;
    return block;
  }));
  $('previous').disabled = page === 0;
  $('next').disabled = page === pages.length - 1;
  $('page-progress').textContent = (page + 1) + ' / ' + pages.length;
  $('previous').title = pages[page-1]?.title || 'Начало';
  $('next').title = pages[page+1]?.title || 'Конец';
  $('notes').scrollTop = 0;
}

function renderProfile() {
  $('profiles').replaceChildren(...profiles.map((p, i) => new Option(p.title.trim() || 'Выступление ' + (i + 1), p.id)));
  $('profiles').value = active.id;
  $('project-caption').textContent = active.title.trim() || 'Talk Notes';
  $('material-size').textContent = (active.script.length + active.context.length).toLocaleString('ru') + ' из 48 000 знаков для Codex';
  $('material-size').classList.toggle('warning', active.script.length + active.context.length > 47998);
  pages = forDeck(sections(active.script, active.title), deckCount);
  renderPage(page);
}

function activate(profile) {
  if (deckCount || loadingDeck) closeDeck();
  stopAll();
  hideAnswer();
  active = profile;
  page = 0;
  $('heard').hidden = true;
  $('heard').textContent = '';
  notice('');
  $('question').value = '';
  $('answer-history').replaceChildren();
  $('answers-empty').hidden = false;
  $('answer-count').hidden = true;
  $('script-text').value = profile.script;
  $('context-text').value = profile.context;
  $('profile-title').value = profile.title;
  renderProfile();
}

$('profiles').onchange = () => {
  activate(profiles.find(p => p.id === $('profiles').value));
  save();
};
$('new-profile').onclick = () => {
  profiles.push(newProfile());
  activate(profiles.at(-1));
  save();
  $('profile-title').focus();
};
$('remove-profile').onclick = () => {
  if (!confirm('Удалить профиль и все его материалы с этого устройства?')) return;
  if (active.deck) savedDeck(active.id, null).catch(report);
  profiles = profiles.filter(p => p !== active);
  if (!profiles.length) profiles.push(newProfile());
  activate(profiles[0]);
  save();
};
for (const [field, key] of [['profile-title','title'],['script-text','script'],['context-text','context']]) {
  $(field).oninput = () => {
    stopAll();
    active[key] = $(field).value;
    if (key === 'script' && !deckCount) page = 0;
    renderProfile();
    return save();
  };
}
for (const key of ['script','context']) {
  $(key + '-file').onchange = async event => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length) return;
    const profile = active;
    try {
      if (files.some(file => !/\.(md|markdown|txt)$/i.test(file.name)) ||
          files.reduce((total,file) => total + file.size, 0) > 1000000) throw new Error('Выберите текстовые файлы .txt или .md общим размером до 1 МБ.');
      const text = (await Promise.all(files.map(file => file.text()))).join('\n\n');
      if (profile !== active || !text.trim()) return;
      if (key === 'script' && active.script.trim() && !confirm('Заменить текущий текст выступления содержимым файла?')) return;
      const field = $(key + '-text');
      field.value = key === 'script' ? text : [active.context,text].filter(Boolean).join('\n\n');
      if (key === 'script' && !active.title.trim()) {
        $('profile-title').value = active.title = files[0].name.replace(/\.[^.]+$/, '').slice(0,80);
      }
      if (!field.oninput()) return;
      notice(key === 'script' ? 'Текст загружен. Разделов для чтения — ' + pages.length : 'Материалы добавлены к профилю.');
    } catch (error) { report(error); }
  };
}

function addAnswer({question, answer}) {
  const card = document.createElement('article');
  card.className = 'answer-card';
  const heading = document.createElement('h2');
  heading.textContent = question;
  const body = document.createElement('p');
  body.textContent = answer;
  card.append(heading, body);
  const history = $('answer-history');
  history.prepend(card);
  if (history.childElementCount > 30) history.lastChild.remove();
  $('answer-count').hidden = false;
  $('answer-count').textContent = history.childElementCount;
  $('answers-empty').hidden = true;
  $('answers').scrollTop = 0;
  if (tab === 'notes') {
    pauseReading();
    liveVisible = true;
    $('live-question').textContent = question;
    $('live-body').textContent = answer;
    $('live-answer').hidden = false;
    $('live-answer').scrollTop = 0;
  } else {
    hideAnswer();
    if (tab === 'settings') notice('Ответ готов. Откройте «Ответы».');
  }
}

function requireReady(voice) {
  if (state?.engineReady && (!voice || state.modelReady)) return true;
  showTab('settings');
  $('audio-source').scrollIntoView({block:'start'});
  notice(!state ? 'Проверяем подключение…' : !state.engineReady ? state.engineMessage : state.modelMessage, true);
  return false;
}

$('question-form').onsubmit = async event => {
  event.preventDefault();
  const text = $('question').value.trim();
  if (!text || manualId || !requireReady(false)) return;
  const requestId = manualId = crypto.randomUUID();
  updateListening();
  try {
    const result = await api.answer({ text, mode:'question', requestId, ...materials(active) });
    if (requestId !== manualId) return;
    if (!result.answer) return notice('Переформулируйте вопрос.', true);
    addAnswer(result);
    if ($('question').value.trim() === text) $('question').value = '';
  } catch (error) {
    if (manualId === requestId) report(error);
  } finally {
    if (manualId === requestId) manualId = null;
    updateListening();
  }
};

function updateListening() {
  $('ask').disabled = Boolean(manualId);
  $('ask').textContent = manualId ? 'Думаю…' : 'Ответить';
  $('listen').setAttribute('aria-pressed', Boolean(session));
  $('listen').textContent = session ? 'Стоп' : 'Слушать вопросы';
  $('listen-dot').classList.toggle('active', Boolean(session));
  $('listen-state').textContent = session?.status || (manualId ? 'Готовлю ответ…' : 'Выключено');
  $('finish').hidden = !session?.node;
  $('voice-meter').hidden = !session?.stream;
  if (!session) $('voice-meter').value = 0;
}

function stopAudio() {
  const current = session;
  session = null;
  if (current?.requestId) api.cancel(current.requestId);
  current?.stream?.getTracks().forEach(track => track.stop());
  current?.node?.port.close();
  current?.context?.close().catch(() => {});
  updateListening();
}

function stopAll() {
  $('audio-consent').close();
  confirmedSource = undefined;
  if (manualId) api.cancel(manualId);
  manualId = null;
  stopAudio();
}

async function processQueue(current) {
  if (current.requestId) return;
  while (session === current && current.queue.length) {
    try {
      current.status = 'Распознаю речь…';
      updateListening();
      current.requestId = crypto.randomUUID();
      const { text } = await api.transcribe({
        requestId: current.requestId, bytes: current.queue.shift(), mimeType:'audio/wav',
      });
      if (session !== current) return;
      if (!text || (text === current.last && Date.now() - current.lastTime < 12000)) continue;
      current.last = text;
      current.lastTime = Date.now();
      current.status = 'Проверяю вопрос…';
      $('heard').hidden = false;
      $('heard').textContent = text;
      updateListening();
      current.requestId = crypto.randomUUID();
      const result = await api.answer({ requestId:current.requestId, mode:'listen', text, ...materials(active) });
      if (session !== current) return;
      if (result.isQuestion && result.answer) {
        $('heard').hidden = true;
        addAnswer(result);
      }
    } catch (error) {
      if (session === current) {
        stopAudio();
        report(error);
      }
      return;
    } finally { current.requestId = null; }
  }
  current.status = 'Слушаю вопросы';
  updateListening();
}

async function toggleAudio(shortcut = false) {
  if (session) return stopAudio();
  if (!requireReady(true)) return;
  const system = source === 'system';
  if ($('audio-consent').open) return;
  if (confirmedSource !== source) {
    $('consent-source').textContent = system
      ? 'Выбран системный звук. Будут слышны звонок и звуки других приложений.'
      : 'Выбран микрофон. Будет слышно всё, что происходит рядом с ним.';
    $('audio-consent').showModal();
    return;
  }
  if (system && shortcut) return notice('Чтобы начать захват системного звука, нажмите «Слушать вопросы» в окне.');
  const current = session = { queue:[], status:'Подключаю звук…' };
  updateListening();
  try {
    const device = source.slice(4);
    const stream = system
      ? await navigator.mediaDevices.getDisplayMedia({video:true, audio:true})
      : await navigator.mediaDevices.getUserMedia({video:false, audio:{
        ...(device ? {deviceId:{exact:device}} : {}), echoCancellation:!device,
        noiseSuppression:!device, autoGainControl:false,
      }});
    if (session !== current) return stream.getTracks().forEach(track => track.stop());
    current.stream = stream;
    stream.getVideoTracks().forEach(track => track.stop());
    const [track] = stream.getAudioTracks();
    if (!track || track.readyState !== 'live') throw new Error('От источника не поступает звук. Выберите другое устройство.');
    track.onended = () => {
      if (session === current) { stopAudio(); notice('Источник звука отключён.', true); }
    };
    const ctx = current.context = new AudioContext({sampleRate:SAMPLE_RATE});
    if (ctx.sampleRate !== SAMPLE_RATE) throw new Error('Устройство не поддерживает частоту 16 кГц.');
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.mjs', import.meta.url));
    if (session !== current) return;
    const node = current.node = new AudioWorkletNode(ctx, 'phrase-capture');
    node.port.onmessage = ({ data }) => {
      if (session !== current) return;
      if (data.type === 'meter') $('voice-meter').value = Math.min(1, data.level * 3);
      if (data.type === 'phrase') {
        if (current.queue.length >= 2) {
          current.queue.shift();
          notice('Пропустил одну реплику, пока готовился ответ.');
        }
        current.queue.push(data.wav);
        processQueue(current);
      }
    };
    const silent = ctx.createGain();
    silent.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(node).connect(silent).connect(ctx.destination);
    await ctx.resume();
    if (session !== current) return;
    current.status = 'Слушаю вопросы';
    updateListening();
    if (tab !== 'notes' || !pages.length) showTab('answers');
    refreshDevices();
  } catch (error) {
    if (session !== current) return;
    stopAudio();
    if (system) notice('Не удалось получить системный звук. Проверьте разрешения на запись экрана и звука или выберите аудиовход.', true);
    else if (error.name === 'NotAllowedError') notice('Доступ к звуку запрещён. Проверьте разрешения в системе.', true);
    else if (['NotFoundError','OverconstrainedError'].includes(error.name)) notice('Источник недоступен. Выберите другое устройство в настройках.', true);
    else report(error);
  }
}

async function refreshDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const select = $('audio-source');
  select.replaceChildren(new Option('Микрофон по умолчанию','mic:'));
  if (state?.audioModes.includes('system')) select.add(new Option('Системный звук','system'));
  for (const device of devices) {
    if (device.kind !== 'audioinput' || !device.deviceId || device.deviceId === 'default') continue;
    select.add(new Option(device.label || 'Аудиовход ' + select.length,'mic:' + device.deviceId));
  }
  if (![...select.options].some(o => o.value === source)) select.add(new Option('Выбранный вход недоступен',source));
  select.value = source;
  const quick = $('quick-source');
  quick.replaceChildren(...Array.from(select.options, o => new Option(o.value === 'mic:' ? 'Микрофон' : o.text, o.value)));
  quick.value = source;
}
for (const control of [$('audio-source'), $('quick-source')]) {
  control.onchange = () => {
    stopAudio();
    confirmedSource = undefined;
    source = control.value;
    $('audio-source').value = $('quick-source').value = source;
    save();
    control.blur();
  };
}
$('decline-audio').onclick = () => $('audio-consent').close();
$('allow-audio').onclick = () => {
  $('audio-consent').close();
  confirmedSource = source;
  toggleAudio();
};
navigator.mediaDevices.addEventListener('devicechange', refreshDevices);

function modelStatus(result) {
  Object.assign(state, result);
  $('model-state').textContent = result.modelMessage;
  $('prepare').hidden = result.modelReady;
}

async function refresh() {
  $('refresh').disabled = true;
  try {
    state = await api.getAppState();
    $('engine-state').textContent = state.engineMessage;
    modelStatus(state);
    $('pin').setAttribute('aria-pressed',state.pinned);
    const mac = state.platform === 'darwin';
    document.body.classList.toggle('mac',mac);
    $('sharing-help').textContent = (state.contentProtectionEnabled ? 'Защита окна включена. ' : 'Защита окна недоступна. ') +
      (mac ? 'На macOS при захвате всего экрана оверлей может быть виден. ' : '') +
      'Показывайте отдельное окно презентации. Проверьте результат у зрителя до начала встречи.';
    const mod = mac ? '⌘' : 'Ctrl';
    $('shortcut-help').textContent = [
      state.hotkeys.visibility ? mod + ' + Shift + J — скрыть или показать окно.' : 'Сочетание для скрытия занято.',
      state.hotkeys.listening ? mod + ' + Shift + L — включить или остановить микрофон.' : 'Сочетание для микрофона занято.',
    ].join(' ');
    $('audio-help').textContent = state.audioModes.includes('system')
      ? 'Для звонка в наушниках выберите системный звук. Захватывается звук всех приложений.'
      : 'Для звонка в наушниках нужен виртуальный аудиовход со звуком встречи. Обычный микрофон слышит только то, что звучит в комнате.';
    await refreshDevices();
  } catch (error) { report(error); }
  finally { $('refresh').disabled = false; }
}

$('prepare').onclick = async () => {
  $('prepare').disabled = true;
  $('model-progress').hidden = false;
  $('model-progress').value = 0;
  try {
    modelStatus(await api.prepareSpeech());
    notice('Модель готова. Теперь можно слушать вопросы.');
  } catch (error) { report(error); }
  finally {
    $('prepare').disabled = false;
    $('model-progress').hidden = true;
  }
};
api.onModelProgress(({downloaded, total}) => { $('model-progress').value = downloaded * 100 / total; });
api.onVisibility(visible => { if (!visible) { pauseReading(); stopAll(); } });
api.onShortcut(key => { if (key === 'toggle-listening') toggleAudio(true); });
$('refresh').onclick = refresh;
$('finish').onclick = () => session?.node?.port.postMessage('finish');
$('listen').onclick = () => toggleAudio();
$('close').onclick = () => { stopAll(); api.close(); };
$('minimize').onclick = () => { stopAll(); api.minimize(); };
$('pin').onclick = async () => $('pin').setAttribute('aria-pressed', await api.setPinned($('pin').getAttribute('aria-pressed') !== 'true'));
$('previous').onclick = () => renderPage(page - 1);
$('next').onclick = () => renderPage(page + 1);
for (const button of document.querySelectorAll('[data-tab]')) button.onclick = () => showTab(button.dataset.tab);
function setSize(size) {
  fontSize = Math.max(15, Math.min(36, size));
  $('slide-text').style.fontSize = fontSize + 'px';
  $('smaller').disabled = fontSize === 15;
  $('larger').disabled = fontSize === 36;
  localStorage.setItem('notes-size', String(fontSize));
}
function pauseReading() {
  scrolling = false;
  cancelAnimationFrame(scrollFrame);
  $('scroll').textContent = 'Прокрутка';
  $('scroll').setAttribute('aria-pressed', false);
}
function toggleReading() {
  if (scrolling) return pauseReading();
  const panel = $('notes');
  if (panel.scrollHeight <= panel.clientHeight) return notice('Весь текст слайда уже виден.');
  if (panel.scrollTop >= panel.scrollHeight - panel.clientHeight - 1) panel.scrollTop = 0;
  scrolling = true;
  $('scroll').textContent = 'Пауза';
  $('scroll').setAttribute('aria-pressed', true);
  let then = performance.now(), pos = panel.scrollTop;
  const advance = now => {
    if (!scrolling) return;
    pos += Math.min(100, now - then) * Number($('speed').value) / 1000;
    panel.scrollTop = pos;
    then = now;
    if (pos >= panel.scrollHeight - panel.clientHeight) return pauseReading();
    scrollFrame = requestAnimationFrame(advance);
  };
  scrollFrame = requestAnimationFrame(advance);
}
$('notes').addEventListener('wheel', pauseReading, {passive:true});
$('notes').addEventListener('pointerdown', pauseReading);
$('smaller').onclick = () => setSize(fontSize - 2);
$('larger').onclick = () => setSize(fontSize + 2);
$('scroll').onclick = toggleReading;
$('speed').value = localStorage.getItem('reading-speed') || '20';
$('speed').onchange = () => {
  localStorage.setItem('reading-speed',$('speed').value);
  $('speed').blur();
};
setSize(fontSize);

function setLoading(value) {
  if (!value) pendingFile = undefined;
  loadingDeck = value;
  for (const id of ['open-deck','change-deck','remove-deck']) $(id).disabled = value;
}
function closeDeck() {
  api.closeDeck().catch(report);
  deckCount = 0;
  setLoading(false);
  page = 0;
  renderProfile();
}
async function startDeck(file) {
  if (loadingDeck) return;
  if (deckCount) return closeDeck();
  if (!file && !active.deck) return $('deck-file').click();
  const profile = active;
  setLoading(true);
  try {
    if (file && (file.size > 100 * 1024 * 1024 || !file.name.toLowerCase().endsWith('.pdf'))) throw new Error('Выберите PDF размером до 100 МБ.');
    const bytes = file ? await file.arrayBuffer() : await savedDeck(profile.id);
    if (!bytes) throw new Error('Выберите PDF заново в настройках.');
    if (active !== profile || !loadingDeck) return;
    if (file) {
      if (!new TextDecoder().decode(bytes.slice(0,1024)).includes('%PDF-')) throw new Error('Файл не похож на PDF.');
      pendingFile = {profile, bytes, name:file.name};
    }
    showTab('notes');
    await api.openDeck(bytes);
  } catch (error) {
    setLoading(false);
    report(error);
  }
}
$('open-deck').onclick = () => startDeck();
$('change-deck').onclick = () => {
  if (deckCount) return notice('Сначала завершите текущий показ.');
  $('deck-file').click();
};
$('deck-file').onchange = () => {
  const file = $('deck-file').files[0];
  $('deck-file').value = '';
  if (file) startDeck(file);
};
$('remove-deck').onclick = async () => {
  if (deckCount) closeDeck();
  const profile = active;
  try {
    await savedDeck(profile.id,null);
    delete profile.deck;
    save();
    renderProfile();
  } catch (error) { report(error); }
};
function navigate(key) {
  if (key === 'ArrowRight' || key === 'PageDown') renderPage(page + 1);
  else if (key === 'ArrowLeft' || key === 'PageUp') renderPage(page - 1);
  else if (key === 'Home') renderPage(0);
  else if (key === 'End') renderPage(pages.length - 1);
  else if (key === ' ') toggleReading();
  else if (key === 'ArrowDown' || key === 'ArrowUp') {
    pauseReading();
    $('notes').scrollBy({top:key === 'ArrowDown' ? 100 : -100,behavior:'smooth'});
  } else return false;
  return true;
}
api.onDeckEvent(event => {
  if (event.type === 'key') {
    if ($('audio-consent').open) return;
    if (tab !== 'notes') showTab('notes');
    navigate(event.key);
  } else if (event.type === 'ready') {
    if (!loadingDeck) return;
    if (pendingFile) {
      const {profile,bytes,name} = pendingFile;
      savedDeck(profile.id, bytes).then(() => {
        if (!profiles.includes(profile)) return;
        profile.deck = name;
        save();
        if (profile === active) {
          $('deck-name').textContent = name;
          $('remove-deck').hidden = false;
          $('open-deck').title = name;
          if (!deckCount) $('open-deck').textContent = 'Начать показ';
        }
      }).catch(() => notice('Показ запущен, но сохранить PDF на устройстве не удалось.', true));
    }
    setLoading(false);
    deckCount = event.count;
    setTimer(true,true);
    page = 0;
    renderProfile();
    if (innerHeight >= 580) notice('Для зрителей выберите окно «Презентация».');
  } else if (event.type === 'closed' || event.type === 'error') {
    setLoading(false);
    deckCount = 0;
    setTimer(false,true);
    page = 0;
    renderProfile();
    notice(event.type === 'error' ? event.message : '', event.type === 'error');
  }
});
document.addEventListener('keydown', event => {
  if ($('audio-consent').open) return;
  if (event.key === 'Escape' && liveVisible && tab === 'notes') return hideAnswer();
  if (event.key === 'Escape') {
    stopAll();
    return api.hide();
  }
  if (tab !== 'notes' || event.altKey || event.metaKey || event.ctrlKey || event.target.tagName === 'SELECT') return;
  if (event.key === ' ' && !pages.length) return;
  if (navigate(event.key)) event.preventDefault();
});

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (saved?.profiles?.length) {
    profiles = saved.profiles;
    active = profiles.find(p => p.id === saved.id) || profiles[0];
    source = saved.source || source;
  }
} catch { notice('Не удалось прочитать сохранённые профили.', true); }
activate(active);
refresh();
