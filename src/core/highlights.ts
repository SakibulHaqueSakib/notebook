import type { HighlightColor, ZoteroAnnotation, ZoteroRef } from '../shared/types';

const colors: Record<HighlightColor, string> = {
  yellow: '#ffd400', orange: '#f19837', gray: '#aaaaaa', red: '#ff6666',
  green: '#5fb236', blue: '#2ea8e5', purple: '#a28ae5', magenta: '#e56eee',
};

export function highlightColor(hex: string): HighlightColor {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return 'yellow';
  const rgb = (value: string) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
  const source = rgb(hex);
  let best: HighlightColor = 'yellow';
  let distance = Infinity;
  for (const [name, value] of Object.entries(colors)) {
    const score = rgb(value).reduce((sum, channel, i) => sum + (channel - source[i]!) ** 2, 0);
    if (score < distance) {
      best = name as HighlightColor;
      distance = score;
    }
  }
  return best;
}

export function zoteroKey(ref: ZoteroRef): string {
  if (typeof ref.key !== 'string' || ref.key.length !== 8 || !/^[A-Z0-9]{8}$/.test(ref.key) ||
      (ref.groupId !== null && (!Number.isSafeInteger(ref.groupId) || ref.groupId <= 0))) {
    throw new Error('Invalid Zotero key.');
  }
  return ref.groupId === null ? ref.key : `${ref.groupId}/${ref.key}`;
}

export function zoteroLink(ref: ZoteroRef, kind: 'items' | 'collections'): string {
  zoteroKey(ref);
  const library = ref.groupId === null ? 'library' : `groups/${ref.groupId}`;
  return `zotero://select/${library}/${kind}/${ref.key}`;
}

export function annotationLink(attachment: ZoteroRef, key: string, page: number): string {
  zoteroKey(attachment);
  zoteroKey({ groupId: attachment.groupId, key });
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('Invalid Zotero page.');
  const library = attachment.groupId === null ? 'library' : `groups/${attachment.groupId}`;
  return `zotero://open-pdf/${library}/items/${attachment.key}?page=${page}&annotation=${key}`;
}

export function annotationIdentity(annotation: ZoteroAnnotation): string {
  return `${zoteroKey(annotation.attachment)}/${annotation.key}`;
}

export function annotationChanges(previous: ZoteroAnnotation[], next: ZoteroAnnotation[]) {
  const old = new Map(previous.map((annotation) => [annotationIdentity(annotation), annotation]));
  let added = 0;
  let changed = 0;
  for (const annotation of next) {
    const key = annotationIdentity(annotation);
    const before = old.get(key);
    if (!before) added++;
    else if (JSON.stringify(before) !== JSON.stringify(annotation)) changed++;
    old.delete(key);
  }
  return { added, changed, removed: old.size };
}
