/** Only these links ever leave the app. Checked on the raw string, which is what gets opened. */
export const isAllowedLink = (url: string): boolean => /^(https|zotero):\/\/\S+$/i.test(url);
