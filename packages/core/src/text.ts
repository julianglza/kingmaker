import { createHash } from 'node:crypto';

export function contentHash(text: string): string {
  return createHash('sha256').update(text.normalize('NFKC').trim()).digest('hex');
}

/**
 * Split long text into chunks of at most `maxChars`, breaking on paragraph boundaries where
 * possible and on sentence or word boundaries for paragraphs that are themselves too long.
 */
export function chunkText(text: string, maxChars = 6000): string[] {
  const chunks: string[] = [];
  let current = '';
  const push = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    const p = paragraph.trim();
    if (!p) continue;
    if (p.length > maxChars) {
      push();
      let rest = p;
      while (rest.length > maxChars) {
        const window = rest.slice(0, maxChars);
        const cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('\n'), window.lastIndexOf(' '));
        const at = cut > maxChars * 0.5 ? cut + 1 : maxChars;
        chunks.push(rest.slice(0, at).trim());
        rest = rest.slice(at);
      }
      current = rest;
      continue;
    }
    if (current.length + p.length + 2 > maxChars) push();
    current = current ? `${current}\n\n${p}` : p;
  }
  push();
  return chunks;
}
