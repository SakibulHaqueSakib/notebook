/** Only these links ever leave the app. Checked on the raw string, which is what gets opened. */
export function isAllowedLink(url: string): boolean {
  // A host must follow `http://` or `https://` (a name, or an address in [ ]), and no spaces or control characters.
  if (/^https?:\/\/(?:\[[\da-f:.]+\](?::\d+)?|[^/\\?#[\]<>^|%]+)(?:[/?#]|$)/i.test(url)) return !/[\s\p{Cc}]/u.test(url);
  const match = /^zotero:\/\/(?:select\/(?:library|groups\/([1-9]\d*))\/(?:items|collections)\/[A-Z0-9]{8}|open-pdf\/(?:library|groups\/([1-9]\d*))\/items\/[A-Z0-9]{8}\?page=([1-9]\d*)&annotation=[A-Z0-9]{8})$/.exec(url);
  return !!match && match[0] === url && match.slice(1).every(n => n === undefined || Number.isSafeInteger(Number(n)));
}
