const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { minimizeWindows, showWindowsPresentation } = require('./window-pair.cjs');

class FakeWindow extends EventEmitter {
  minimized = false;
  destroyed = false;
  showCount = 0;
  focusCount = 0;
  isMinimized() { return this.minimized; }
  isDestroyed() { return this.destroyed; }
  isFocused() { return this.focusCount > 0; }
  minimize() { this.minimized = true; }
  showInactive() {
    this.showCount++;
    if (this.minimized) {
      this.minimized = false;
      this.emit('restore');
    }
  }
  focus() { this.focusCount++; }
  restore() {
    this.minimized = false;
    this.focus();
    this.emit('restore');
  }
  close() {
    this.destroyed = true;
    this.emit('closed');
  }
}

function open(notes = new FakeWindow()) {
  const presentation = { notes, window: new FakeWindow(), count: 2 };
  showWindowsPresentation(presentation);
  return presentation;
}

for (const selected of ['window', 'notes']) {
  test('кнопка минус сворачивает оба окна, восстановление из ' + selected + ' возвращает второе без фокуса', () => {
    const pair = open();
    minimizeWindows(pair.notes, pair);
    assert.ok(pair.notes.minimized && pair.window.minimized);
    pair[selected].restore();
    assert.ok(!pair.notes.minimized && !pair.window.minimized);
    assert.equal(pair.notes.focusCount + pair.window.focusCount, 1);
  });
}

test('восстановление после системного сворачивания, даже если showInactive не развернул второе окно', () => {
  const { notes, window } = open();
  notes.minimize();
  window.minimize();
  notes.showInactive = () => {};
  window.restore();
  assert.equal(notes.minimized, false);
  assert.equal(window.focusCount, 2);
});

test('заметки остаются скрытыми после Esc или горячей клавиши', () => {
  const pair = open();
  pair.window.minimize();
  pair.window.restore();
  assert.equal(pair.notes.showCount, 0);
  pair.notesHidden = true;
  pair.notes.minimize();
  pair.window.minimize();
  pair.window.restore();
  assert.equal(pair.notes.showCount, 0);
  assert.equal(pair.notes.minimized, true);
});

test('если свернули во время загрузки, показ не всплывает после рендера', () => {
  const pair = { notes:new FakeWindow(), window:new FakeWindow(), count:null };
  minimizeWindows(pair.notes, pair);
  assert.equal(pair.window.minimized, false);
  pair.count = 2;
  showWindowsPresentation(pair);
  assert.equal(pair.window.showCount, 0);
  assert.equal(pair.window.minimized, true);
  pair.notes.restore();
  assert.equal(pair.window.minimized, false);
});

test('без презентации сворачиваются только заметки, после повторного показа обработчики не копятся', () => {
  const notes = new FakeWindow();
  minimizeWindows(notes, null);
  assert.equal(notes.minimized, true);
  notes.restore();
  for (let i=0; i<3; i++) {
    const pair = open(notes);
    assert.equal(notes.listenerCount('restore'), 1);
    pair.window.close();
    assert.equal(notes.listenerCount('restore'), 0);
  }
});
