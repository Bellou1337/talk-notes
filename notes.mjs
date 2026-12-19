export function sections(script, title) {
  const pages = [];
  let heading = '';
  let lines = [];
  function flush() {
    const body = lines.join('\n').trim().replace(/\*\*(.+?)\*\*|`([^`\n]+)`/g, (_, bold, code) => bold || code);
    const match = heading.match(/\s+[·|]\s*(\d{1,2}:\d{2}(?::\d{2})?)$/);
    if (body) pages.push({
      title: (match ? heading.slice(0, match.index) : heading) || title || 'Текст выступления',
      time: match?.[1] || '', body,
    });
    lines = [];
  }
  for (const line of script.replace(/\r\n?/g, '\n').split('\n')) {
    const match = line.match(/^#{1,6}\s+(.+)/);
    if (match) {
      flush();
      heading = match[1].trim();
    } else lines.push(line);
  }
  flush();
  if (!pages.length && heading) pages.push({ title: heading, time: '', body: '' });
  return pages;
}

export function materials({ context, script }) {
  const combined = [context.trim(), script.trim()].filter(Boolean).join('\n\n');
  return { context: combined.slice(0, 40000), extraContext: combined.slice(40000, 48000) };
}

export function forDeck(pages, count) {
  if (!count) return pages;
  const titles = pages.map(section => section.title.match(/^(?:слайд\s+|slide\s+)?(\d{1,4})(?:[.):—–-]|\s|$)/i));
  const indices = titles.map(m => m ? Number(m[1]) : 0);
  // A numbered script can have an introduction for the speaker and extra material after the slides.
  const numbers = indices.filter(n => n > 0 && n <= count);
  const numbered = new Set(numbers).size === numbers.length &&
    (numbers.length >= 2 || (numbers.length === 1 && (pages.length === 1 || count === 1)));
  return Array.from({length:count}, (_, index) => {
    const source = numbered ? pages[indices.indexOf(index + 1)] : pages[index];
    return source || {title:'Слайд ' + (index + 1), time:'', body:'К этому слайду нет заметок.'};
  });
}
