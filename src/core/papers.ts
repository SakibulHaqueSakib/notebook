import type { PaperCard, ZoteroRef } from '../shared/types';
export const zoteroKey = (ref: ZoteroRef) => ref.groupId === null ? ref.key : ref.groupId + '/' + ref.key;
export function parseZoteroKey(key: string): ZoteroRef {
  const group = /^([1-9]\d*)\/([A-Z0-9]{8})$/.exec(key);
  return group?.[0] === key ? { groupId: Number(group[1]), key: group[2]! } : { groupId: null, key };
}
export function zoteroLink(ref: ZoteroRef): string | null {
  if (typeof ref.key !== 'string' || ref.key.length !== 8 || !/^[A-Z0-9]{8}$/.test(ref.key) || (ref.groupId !== null && (!Number.isSafeInteger(ref.groupId) || ref.groupId <= 0))) return null;
  return 'zotero://select/' + (ref.groupId === null ? 'library' : 'groups/' + ref.groupId) + '/items/' + ref.key;
}
const doi = (p: PaperCard) => p.doi.trim().toLowerCase().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/, '');
const title = (p: PaperCard) => p.title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function samePaper(a: PaperCard, b: PaperCard): boolean {
  if (doi(a) && doi(b)) return doi(a) === doi(b);
  return a.year !== null && a.year === b.year && !!title(a) && title(a) === title(b);
}
export function mergePapers(papers: PaperCard[]): PaperCard[] {
  const merged: PaperCard[] = [];
  for (const p of [...papers].sort((a, b) => Number(!!doi(b)) - Number(!!doi(a)))) {
    // Two desk notes stay two cards: merging them would hide one of them.
    const match = merged.find(m => samePaper(m, p) && !(m.id && p.id && m.id !== p.id));
    if (!match) { merged.push({ ...p }); continue; }
    const preferred = p.id && !match.id ? p : match;
    Object.assign(match, { ...preferred, doi: match.doi || p.doi, zoteroKeys: [...new Map([...match.zoteroKeys, ...p.zoteroKeys].map(k => [zoteroKey(k), k])).values()], citekeys: [...new Set([...match.citekeys, ...p.citekeys])], hasNotes: match.hasNotes || p.hasNotes, newNotes: match.newNotes || p.newNotes });
  }
  return merged;
}
