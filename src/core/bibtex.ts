/** A BibTeX entry from the fields of a Zotero item. */
export interface BibItem {
  /** Zotero's name of the type: `journalArticle`, `conferencePaper`, `preprint`, … */
  type: string;
  /** By Zotero's field names: `title`, `date`, `publicationTitle`, `DOI`, `archiveID`, … */
  fields: Record<string, string>;
  /** `first` is empty for an organisation. `role`: `author`, `editor`, … */
  creators: { first: string; last: string; role: string }[];
  citekey: string | null;
}

export function toBibtex(item: BibItem): string {
  return `@misc{${item.citekey ?? ''}}`; // agent 98 writes this
}
