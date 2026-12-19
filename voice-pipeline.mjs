// Recognition continues while the previous question is still with Codex.
export class VoicePipeline {
  constructor({api, context, status, transcript, answer, error, warn}) {
    Object.assign(this, {api, context, status, transcript, answer, error, warn});
    this.audio = [];
    this.pending = [];
    this.last = '';
    this.stopped = false;
  }

  push(bytes, manual = false) {
    if (this.stopped) return;
    if (this.audio.length >= 4) {
      this.audio.shift();
      this.warn('Распознавание не успевает. Пропущена самая старая реплика.');
    }
    this.audio.push({bytes, manual, context:{...this.context()}});
    this.decode();
  }

  update() {
    if (this.stopped) return;
    this.status(this.decoding ? 'Распознаю речь…' : this.answering ?
      (this.pending.length ? 'Следующий вопрос в очереди' : 'Готовлю ответ…') : '');
  }

  async decode() {
    if (this.decoding) return;
    while (!this.stopped && this.audio.length) {
      const phrase = this.inProgress = this.audio.shift();
      this.decoding = crypto.randomUUID();
      this.update();
      try {
        const result = await this.api.transcribe({
          bytes:phrase.bytes, mimeType:'audio/wav', requestId:this.decoding,
        });
        if (this.stopped) return;
        const text = result.text.trim();
        if (!text) {
          this.warn('Звук был, но разобрать речь не получилось.');
          continue;
        }
        const now = Date.now();
        if (!phrase.manual && text === this.last && now - this.lastAt < 3000) continue;
        const nearby = now - this.lastAt < 12000 ? this.last : '';
        this.last = text;
        this.lastContext = phrase.context;
        this.lastAt = now;
        this.transcript(text, phrase.context);
        this.enqueue(text, phrase.manual, nearby, phrase.context);
      } catch (e) {
        if (!this.stopped) this.error(e);
      } finally {
        this.decoding = null; this.inProgress = null;
      }
    }
    this.update();
  }

  force() {
    if (this.stopped) return;
    if (this.audio.length) this.audio.at(-1).manual = true;
    else if (this.decoding) this.inProgress.manual = true;
    else if (this.last) this.enqueue(this.last, true, '', this.lastContext);
    else this.warn('Пока нет распознанной реплики. Проверьте индикатор звука.');
  }

  discard(context) {
    if (this.stopped || !context) return;
    this.pending = this.pending.filter(item => item.context !== context);
    if (this.current?.context === context && !this.current.skip) {
      this.current.skip = true;
      this.api.cancel(this.answering);
    }
    this.update();
  }

  enqueue(text, manual, previous, context) {
    if (manual) {
      this.pending = this.pending.filter(x => x.text !== text);
      if (this.current?.text === text && this.current.manual) return;
      this.pending.unshift({text,manual,previous,context});
      if (this.current?.text === text) {
        this.current.skip = true;
        this.api.cancel(this.answering);
      }
    } else {
      if (this.pending.length >= 3) {
        const first = this.pending.findIndex(item => !item.manual);
        if (first < 0) return this.warn('Очередь заполнена. Повторите последний вопрос.');
        const part = this.pending.splice(first,1)[0];
        const next = this.pending.find(item => !item.manual);
        if (next) next.text = (part.text + ' ' + next.text).slice(-4000);
        else text = (part.text + ' ' + text).slice(-4000);
      }
      this.pending.push({text,manual,previous,context});
    }
    this.respond();
  }

  async respond() {
    if (this.answering) return;
    while (!this.stopped && this.pending.length) {
      const item = this.current = this.pending.shift();
      this.answering = crypto.randomUUID();
      this.update();
      try {
        const result = await this.api.answer({
          requestId:this.answering, mode:item.manual ? 'question' : 'listen',
          text:item.text, previous:item.previous, ...item.context,
        });
        if (this.stopped || item.skip) continue;
        if (result.isQuestion && result.answer) this.answer(result);
        else if (item.text === this.last) this.warn('Вопрос не найден. Нажмите «Ответить», чтобы разобрать эту реплику.');
      } catch (e) {
        if (!this.stopped && !item.skip) this.error(e);
      } finally {
        this.answering = null;
        this.current = null;
      }
    }
    this.update();
  }

  stop() {
    this.stopped = true;
    this.audio.length = this.pending.length = 0;
    for (const id of [this.decoding,this.answering]) if (id) this.api.cancel(id);
  }
}
