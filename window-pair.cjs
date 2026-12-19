function minimizeWindows(notes, presentation) {
  const slides = presentation?.window;
  if (slides && presentation.count !== null && !slides.isDestroyed() && !slides.isMinimized()) {
    slides.minimize();
  }
  notes.minimize();
}

function showWindowsPresentation(presentation) {
  const { notes, window: slides } = presentation;
  let restoring = false;
  function restoreOther(source, other) {
    if (restoring || other.isDestroyed() || !other.isMinimized()) return;
    restoring = true;
    try {
      // Keep keyboard navigation in the window chosen on the taskbar.
      other.showInactive();
      if (other.isMinimized()) {
        other.restore();
        if (other.isFocused()) source.focus();
      }
    } finally {
      restoring = false;
    }
  }

  const restoreSlides = () => restoreOther(notes, slides);
  notes.on('restore', restoreSlides);
  slides.on('restore', () => {
    if (!presentation.notesHidden) restoreOther(slides, notes);
  });
  slides.once('closed', () => notes.off('restore', restoreSlides));

  // The user may have minimized Talk Notes while PDF.js rendered page one.
  if (!presentation.notesHidden && notes.isMinimized()) slides.minimize();
  else slides.showInactive();
}

module.exports = { minimizeWindows, showWindowsPresentation };
