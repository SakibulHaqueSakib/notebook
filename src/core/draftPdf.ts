/** The PDF of a draft that comes with the desk: one file for each PDF, never changed. All there is to know is in its name. */
export interface SharedPdf { draft: string; at: string; device: string; hash: string }

const SHARED = /^Drafts\/pdf\/([^/]+)\/(\d{4}-\d{2}-\d{2}) (\d{2})(\d{2})(\d{2}) ([^/]{1,30}) ([a-f0-9]{12})\.pdf$/;

export function sharedPdf(rel: string): SharedPdf | null {
  const [, draft, day, h, m, s, device, hash] = SHARED.exec(rel) ?? [];
  const at = `${day}T${h}:${m}:${s}.000Z`;
  return draft && device && hash && !Number.isNaN(Date.parse(at)) ? { draft, at, device, hash } : null;
}
/** `version`: the SHA-256 of the PDF. */
export function sharedPdfPath(draft: string, at: Date, device: string, version: string): string {
  const name = device.normalize('NFC').replace(/[<>:"/\\|?*()\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 30).trim() || 'computer';
  return `Drafts/pdf/${draft}/${at.toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '')} ${name} ${version.slice(0, 12)}.pdf`;
}
