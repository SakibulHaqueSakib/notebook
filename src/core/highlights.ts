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

const showsPicture = (a: ZoteroAnnotation) => a.type === 'image' || a.type === 'ink';
const sameFile = (a: ZoteroAnnotation, b: ZoteroAnnotation) => zoteroKey(a.attachment) === zoteroKey(b.attachment);

/**
 * Pictures brought in from old notes have no Zotero key: theirs is made up and starts with 0, which no real key does.
 * Gives each one to the Zotero annotation it shows, and keeps the rest while it may be the only picture of its figure.
 * `corners` is the lower left corner of Zotero's picture annotations, by identity. `next` is filled in place.
 * Returns the whole new list, and which new key took the place of each old entry.
 */
export function carryImportedPictures(previous: ZoteroAnnotation[], next: ZoteroAnnotation[], corners: Record<string, [number, number]>) {
  const before = new Map(previous.map((a) => [annotationIdentity(a), a.picture]));
  for (const a of next) a.picture ??= before.get(annotationIdentity(a)) ?? null;
  // The old names say where the figure is: `...-<page>-x<left>-y<bottom>.png`.
  const waiting = previous.filter((a) => a.key.startsWith('0') && a.picture).map((a) => {
    const name = /-(\d+|undefined)-x(-?\d+)-y(-?\d+)\.\w+$/.exec(a.picture!);
    return { a, page: Number(name?.[1] && name[1] !== 'undefined' ? name[1] : a.pageLabel) || null, corner: name ? [Number(name[2]), Number(name[3])] as const : null };
  });
  const replaced = new Map<string, string>();
  const free = new Set(next.filter((a) => showsPicture(a) && !before.get(annotationIdentity(a))));
  const near = (w: (typeof waiting)[number]) => [...free].filter((a) => sameFile(a, w.a) && (w.page === null || a.page === w.page));
  const give = (w: (typeof waiting)[number], to: ZoteroAnnotation) => {
    to.picture ??= w.a.picture;
    replaced.set(annotationIdentity(w.a), to.key);
    free.delete(to);
  };
  for (const w of waiting) {
    if (!w.corner) continue;
    const found = near(w).find((a) => corners[annotationIdentity(a)]?.every((value, i) => Math.abs(value - w.corner![i]!) <= 1));
    if (found) give(w, found);
  }
  // A name without a position: only when there is exactly one on each side of that page.
  for (const w of waiting) {
    if (w.corner || w.page === null) continue;
    const candidates = near(w);
    const rivals = waiting.filter((o) => !o.corner && o.page === w.page && sameFile(o.a, w.a));
    if (candidates.length === 1 && rivals.length === 1) give(w, candidates[0]!);
  }
  const annotations = [...next];
  for (const { a, page } of waiting) {
    if (replaced.has(annotationIdentity(a))) continue;
    const there = next.filter((x) => showsPicture(x) && sameFile(x, a) && (page === null || x.page === page));
    // Once Zotero shows its own picture for everything on the page, this one would be a double.
    if (page !== null && there.length && there.every((x) => x.picture?.includes(`-${x.key}-`))) continue;
    // Zotero sorts by page, position in the text, height: put it at the end of its page.
    annotations.push(page === null ? a : { ...a, sortIndex: `${String(page - 1).padStart(5, '0')}|999999|99999` });
  }
  return { annotations, replaced };
}
