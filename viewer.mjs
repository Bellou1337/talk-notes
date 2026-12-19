import { getDocument, GlobalWorkerOptions } from './pdf/pdf.min.mjs';

const file = name => new URL('./pdf/' + name, import.meta.url).href;
GlobalWorkerOptions.workerSrc = file('pdf.worker.min.mjs');
const api = window.deck;
let pdf, current = 1, generation = 0, announced = false;
let renderTask, resize;
async function draw(number) {
  const token = ++generation;
  renderTask?.cancel();
  current = number;
  try {
    const page = await pdf.getPage(number);
    if (token !== generation) return;
    const rect = page.getViewport({ scale: 1 });
    const ratio = Math.min(innerWidth / rect.width, innerHeight / rect.height) * devicePixelRatio;
    const scale = Math.min(Math.max(0.1, ratio), 4096 / Math.max(rect.width, rect.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.dataset.page = String(number);
    renderTask = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport });
    await renderTask.promise;
    if (token !== generation) return;
    document.body.replaceChildren(canvas);
    if (!announced) {
      announced = true;
      api.send({ type:'ready', count:pdf.numPages });
    }
  } catch (error) {
    if (token === generation) {
      console.error(error);
      api.send({ type:'error', message:'Не удалось отобразить слайд PDF.' });
    }
  }
}

api.onPage(number => {
  if (pdf && number >= 1 && number <= pdf.numPages && current !== number) draw(number);
});
window.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key)) {
    event.preventDefault();
    api.send({type:'key',key:event.key});
  }
});
window.addEventListener('resize', () => {
  clearTimeout(resize);
  resize = setTimeout(() => { if (pdf && announced) draw(current); }, 140);
});
try {
  const bytes = await api.bytes();
  const task = getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported:false, enableXfa:false,
    standardFontDataUrl:file('standard_fonts/'), cMapUrl:file('cmaps/'), cMapPacked:true,
    wasmUrl:file('wasm/'), iccUrl:file('iccs/'),
  });
  task.onPassword = () => api.send({type:'error',message:'Для показа выберите PDF без пароля.'});
  pdf = await task.promise;
  await draw(1);
} catch (error) {
  console.error(error);
  api.send({type:'error',message:'Не удалось открыть PDF. Проверьте файл.'});
}
