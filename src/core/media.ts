import MarkdownIt from 'markdown-it';
import { isMediaPath, mediaPath } from '../shared/media';
import { linksIn } from './links';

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

/**
 * What must stay for this note: also a file that only a task links to. Told by the end of the path, as the
 * desk is elsewhere on another computer.
 */
export function mediaUsed(text: string, notePath: string): string[] {
  const paths = new Set(mediaInNote(text, notePath));
  for (const line of text.split(/\r?\n/)) {
    for (const link of linksIn(line).links) {
      const path = 'file' in link && /\/(Media\/[^/]+)$/.exec(link.file)?.[1];
      if (path && isMediaPath(path)) paths.add(path);
    }
  }
  return [...paths];
}
