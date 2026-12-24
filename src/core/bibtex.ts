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

const ENTRY_TYPES: Record<string, string> = {
  journalArticle: 'article',
  conferencePaper: 'inproceedings',
  bookSection: 'incollection',
  book: 'book',
  report: 'techreport',
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
const MONTH_WORD = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;

const HTML_COMMANDS: Record<string, string> = {
  i: 'textit',
  b: 'textbf',
  sub: 'textsubscript',
  sup: 'textsuperscript',
};

const HTML_TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*)?(\/?)>/g;

const TITLE_STOPS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'for', 'of', 'in', 'on', 'at', 'to', 'by', 'as', 'from', 'with',
  'into', 'onto', 'per', 'via', 'vs',
]);

const TEX_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\textbraceleft{}',
  '}': '\\textbraceright{}',
  '%': '\\%',
  '&': '\\&',
  '$': '\\$',
  '#': '\\#',
  '_': '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

const LATIN_FOLD: Record<string, string> = {
  ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ß: 'ss', æ: 'ae', œ: 'oe',
};

function clean(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function escapeTex(text: string): string {
  return text.replace(/[\\{}%&$#_~^]/g, (ch) => TEX_ESCAPES[ch]!);
}

/** Keep URL/DOI verbatim, except strip line breaks and make braces safe for BibTeX parsers. */
function escapeRaw(value: string): string {
  return value.replace(/[\r\n]+/g, '').trim().replace(/\{/g, '%7B').replace(/\}/g, '%7D');
}

function hasInnerCapital(word: string): boolean {
  return [...word].slice(1).some((ch) => /\p{Lu}/u.test(ch));
}

function isSentenceCase(rawTitle: string): boolean {
  const plain = clean(rawTitle.replace(HTML_TAG, ''));
  const words = plain.match(/[\p{L}\p{N}]+/gu) ?? [];
  let lower = 0;
  let upper = 0;
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    if (!/^\p{L}/u.test(word) || hasInnerCapital(word) || TITLE_STOPS.has(word.toLowerCase())) continue;
    if (/^\p{Lu}/u.test(word)) upper++;
    else if (/^\p{Ll}/u.test(word)) lower++;
  }
  return lower > 0 && upper <= lower * 2;
}

/** Convert Zotero's inline HTML tags to LaTeX commands, drop other tags, and escape text runs. */
function formatRich(raw: string, formatRun: (run: string) => string): string {
  const text = clean(raw);
  if (!text) return '';
  let out = '';
  let last = 0;
  const open: string[] = [];
  HTML_TAG.lastIndex = 0;
  for (let match = HTML_TAG.exec(text); match; match = HTML_TAG.exec(text)) {
    if (match.index > last) out += formatRun(text.slice(last, match.index));
    const closing = match[1] === '/';
    const name = match[2]!.toLowerCase();
    const selfClosing = match[3] === '/';
    const cmd = HTML_COMMANDS[name];
    if (cmd && !selfClosing) {
      if (!closing) {
        open.push(name);
        out += `\\${cmd}{`;
      } else {
        const at = open.lastIndexOf(name);
        if (at >= 0) {
          while (open.length > at) {
            open.pop();
            out += '}';
          }
        }
      }
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out += formatRun(text.slice(last));
  while (open.length > 0) {
    open.pop();
    out += '}';
  }
  return out;
}

function formatText(raw: string): string {
  return formatRich(raw, escapeTex);
}

function formatTitle(raw: string): string {
  const sentenceCase = isSentenceCase(raw);
  let wordIndex = 0;
  return formatRich(raw, (run) =>
    run.replace(/[\p{L}\p{N}]+|[^\p{L}\p{N}]+/gu, (part) => {
      if (!/[\p{L}\p{N}]/u.test(part[0]!)) return escapeTex(part);
      const brace = hasInnerCapital(part) || (sentenceCase && wordIndex > 0 && /^\p{Lu}/u.test(part));
      wordIndex++;
      const escaped = escapeTex(part);
      return brace ? `{${escaped}}` : escaped;
    }),
  );
}

function formatCreators(creators: BibItem['creators'], role: string): string {
  const formatted: string[] = [];
  for (const creator of creators) {
    if (creator.role !== role) continue;
    const first = formatText(creator.first);
    const last = formatText(creator.last);
    if (!first && !last) continue;
    if (!first) formatted.push(`{${last}}`);
    else if (!last) formatted.push(`{${first}}`);
    else formatted.push(`${last}, ${first}`);
  }
  return formatted.join(' and ');
}

function parseDate(raw: string): { year: string | null; month: string | null } {
  const s = clean(raw);
  if (!s) return { year: null, month: null };
  let year: string | null = null;
  let month: string | null = null;

  const iso = /^(\d{4})-(\d{2})(?:-\d{2})?(?:\s|$)/.exec(s);
  if (iso) {
    if (iso[1] !== '0000') year = iso[1]!;
    const m = Number(iso[2]);
    if (m >= 1 && m <= 12) month = MONTHS[m - 1]!;
  }
  const rest = iso ? s.slice(iso[0].length) : s;
  if (!year) {
    const ym = /\b([12]\d{3})\b/.exec(rest) ?? /\b(\d{4})\b/.exec(rest);
    if (ym && ym[1] !== '0000') year = ym[1]!;
  }
  if (!month) {
    const slash = /\b\d{4}[-/](\d{1,2})(?:[-/]\d{1,2})?\b/.exec(rest);
    if (slash) {
      const m = Number(slash[1]);
      if (m >= 1 && m <= 12) month = MONTHS[m - 1]!;
    }
  }
  if (!month) {
    const named = MONTH_WORD.exec(rest);
    if (named) month = named[1]!.slice(0, 3).toLowerCase();
  }
  return { year, month };
}

function plainLetters(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[øłđðþßæœ]/g, (ch) => LATIN_FOLD[ch] ?? ch)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z]/g, '');
}

function makeCitekey(item: BibItem, year: string | null): string {
  const given = (item.citekey ?? '').replace(/[\s,{}()"'#%~\\=@]+/g, '');
  if (given) return given;

  const primary =
    item.creators.find((c) => c.role === 'author' && (clean(c.last) || clean(c.first))) ??
    item.creators.find((c) => c.role === 'editor' && (clean(c.last) || clean(c.first))) ??
    item.creators.find((c) => clean(c.last) || clean(c.first));
  const family = primary ? plainLetters(primary.last || primary.first) : '';

  const titlePlain = (item.fields.title ?? '').replace(HTML_TAG, '').replace(/['’]/g, '');
  const words = (titlePlain.match(/[\p{L}\p{N}]+/gu) ?? []).map(plainLetters).filter(Boolean);
  const word = words.find((w) => w.length >= 4) ?? words[0] ?? '';

  return `${family}${year ?? ''}${word}` || 'ref';
}

function entryType(item: BibItem): string {
  if (item.type === 'thesis') {
    return /master|\bm\.?sc\b/i.test(item.fields.thesisType ?? '') ? 'mastersthesis' : 'phdthesis';
  }
  return ENTRY_TYPES[item.type] ?? 'misc';
}

export function toBibtex(item: BibItem): string {
  const fields = item.fields ?? {};
  const pick = (...names: string[]) => {
    for (const name of names) {
      const value = fields[name];
      if (value && clean(value)) return value;
    }
    return '';
  };

  const bibType = entryType(item);
  const { year, month } = parseDate(fields.date ?? '');
  const key = makeCitekey(item, year);

  const lines: string[] = [];
  const add = (name: string, value: string, braced = true) => {
    if (!value) return;
    lines.push(braced ? `  ${name} = {${value}}` : `  ${name} = ${value}`);
  };

  add('title', formatTitle(fields.title ?? ''));
  add('author', formatCreators(item.creators, 'author'));
  add('editor', formatCreators(item.creators, 'editor'));
  if (year) add('year', year);
  if (month) add('month', month, false);

  if (bibType === 'inproceedings') {
    add('booktitle', formatText(pick('proceedingsTitle', 'conferenceName')));
  } else if (bibType === 'incollection') {
    add('booktitle', formatText(pick('bookTitle')));
  } else {
    const journal = formatText(pick('publicationTitle'));
    if (journal) add('journal', journal);
    else add('booktitle', formatText(pick('proceedingsTitle', 'conferenceName', 'bookTitle')));
  }

  add('volume', formatText(pick('volume')));
  add('number', formatText(bibType === 'techreport' ? pick('reportNumber', 'issue') : pick('issue', 'reportNumber')));

  const rawPages = clean(pick('pages'));
  if (rawPages) add('pages', formatText(rawPages.replace(/\s*[\u2010-\u2015\u2212-]+\s*/g, '--')));

  add('publisher', formatText(bibType === 'misc' ? pick('publisher', 'repository') : pick('publisher')));
  add('address', formatText(pick('place')));
  add('edition', formatText(pick('edition')));
  add('series', formatText(pick('series')));
  add('school', formatText(pick('university')));
  add('institution', formatText(pick('institution')));
  add('type', formatText(bibType === 'techreport' ? pick('reportType', 'thesisType') : pick('thesisType', 'reportType')));

  const doi = escapeRaw(pick('DOI', 'doi'));
  add('doi', doi);
  add('isbn', formatText(pick('ISBN', 'isbn')));
  add('issn', formatText(pick('ISSN', 'issn')));

  const arxiv = /^arXiv:\s*(.+)$/i.exec(clean(pick('archiveID')));
  if (arxiv && arxiv[1]) {
    add('eprint', escapeRaw(arxiv[1]));
    add('archiveprefix', 'arXiv');
  }

  if (!doi) add('url', escapeRaw(pick('url', 'URL')));

  const header = `@${bibType}{${key},`;
  return lines.length ? `${header}\n${lines.join(',\n')}\n}` : `${header}\n}`;
}
