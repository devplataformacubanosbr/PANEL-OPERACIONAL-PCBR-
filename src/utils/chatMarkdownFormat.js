/** Convierte tablas markdown en listas legibles. */
export function flattenChatMarkdown(text) {
  return String(text || '')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed.includes('|')) return line;
      const cells = trimmed.split('|').map((cell) => cell.trim()).filter(Boolean);
      if (cells.length < 2) return line;
      if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) return '';
      return `- ${cells.join(' · ')}`;
    })
    .filter((line, index, lines) => line !== '' || (index > 0 && lines[index - 1] !== ''))
    .join('\n');
}
