import MarkdownIt from 'markdown-it';
import { mediaPath } from '../shared/media';

const markdown = new MarkdownIt({ html: false });

export function mediaInNote(text: string, notePath: string): string[] {
  const paths = new Set<string>();
  for (const token of markdown.parse(text, {})) {
    for (const child of token.children ?? []) {
      const target = child.attrGet('src') ?? child.attrGet('href');
      const path = typeof target === 'string' && mediaPath(target, notePath);
      if (path) paths.add(path);
    }
  }
  return [...paths];
}
