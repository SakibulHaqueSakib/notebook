import { describe, expect, it } from 'vitest';
import { toBibtex, type BibItem } from './bibtex';

/** Strict BibTeX entry parser check: balanced braces, valid key, valid field lines. */
function parseEntry(bib: string): { type: string; key: string; fields: [string, string][] } {
  let depth = 0;
  for (const ch of bib) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    expect(depth, `brace depth dipped negative in:\n${bib}`).toBeGreaterThanOrEqual(0);
  }
  expect(depth, `unbalanced braces in:\n${bib}`).toBe(0);

  const lines = bib.split('\n');
  const head = /^@([a-z]+)\{([^\s,{}()"'#%~\\=@]+),$/.exec(lines[0] ?? '');
  expect(head, `invalid header line: ${lines[0]}`).not.toBeNull();
  expect(lines.at(-1)).toBe('}');

  const fields: [string, string][] = [];
  for (let i = 1; i < lines.length - 1; i++) {
    const isLast = i === lines.length - 2;
    const line = lines[i]!;
    expect(line.startsWith('  ')).toBe(true);
    if (!isLast) expect(line.endsWith(',')).toBe(true);
    const body = isLast ? line.slice(2) : line.slice(2, -1);
    const eq = /^([a-z]+) = (.+)$/.exec(body);
    expect(eq, `invalid field line: ${line}`).not.toBeNull();
    const [, name, val] = eq!;
    if (name === 'month') {
      expect(val).toMatch(/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)$/);
    } else {
      expect(val!.startsWith('{') && val!.endsWith('}')).toBe(true);
      let inner = 0;
      for (const ch of val!) {
        if (ch === '{') inner++;
        else if (ch === '}') inner--;
        expect(inner).toBeGreaterThanOrEqual(0);
      }
      expect(inner).toBe(0);
    }
    fields.push([name!, val!]);
  }
  return { type: head![1]!, key: head![2]!, fields };
}

const item = (partial: Partial<BibItem> = {}): BibItem => ({
  type: 'journalArticle',
  fields: {},
  creators: [],
  citekey: null,
  ...partial,
});

describe('toBibtex', () => {
  it('maps Zotero item types including PhD and master theses', () => {
    expect(parseEntry(toBibtex(item({ type: 'journalArticle' }))).type).toBe('article');
    expect(parseEntry(toBibtex(item({ type: 'conferencePaper' }))).type).toBe('inproceedings');
    expect(parseEntry(toBibtex(item({ type: 'bookSection' }))).type).toBe('incollection');
    expect(parseEntry(toBibtex(item({ type: 'book' }))).type).toBe('book');
    expect(parseEntry(toBibtex(item({ type: 'thesis' }))).type).toBe('phdthesis');
    expect(parseEntry(toBibtex(item({ type: 'thesis', fields: { thesisType: 'PhD thesis' } }))).type).toBe('phdthesis');
    expect(parseEntry(toBibtex(item({ type: 'thesis', fields: { thesisType: "Master's thesis" } }))).type).toBe('mastersthesis');
    expect(parseEntry(toBibtex(item({ type: 'thesis', fields: { thesisType: 'M.Sc. Thesis' } }))).type).toBe('mastersthesis');
    expect(parseEntry(toBibtex(item({ type: 'thesis', fields: { thesisType: 'MSc' } }))).type).toBe('mastersthesis');
    expect(parseEntry(toBibtex(item({ type: 'report' }))).type).toBe('techreport');
    expect(parseEntry(toBibtex(item({ type: 'preprint' }))).type).toBe('misc');
    expect(parseEntry(toBibtex(item({ type: 'webpage' }))).type).toBe('misc');
  });

  it('orders fields cleanly with two-space indentation and keeps UTF-8 letters', () => {
    const bib = toBibtex(item({
      type: 'journalArticle',
      citekey: 'marin2023sensing',
      creators: [
        { first: 'Sofía', last: 'Marín', role: 'author' },
        { first: 'Jürgen', last: 'Müller', role: 'author' },
        { first: 'Ada', last: 'Lovelace', role: 'editor' },
        { first: 'Ignored', last: 'Translator', role: 'translator' },
      ],
      fields: {
        title: 'Sensing soil moisture with a Kalman filter and 3D LiDAR',
        date: '2023-06-00 June 2023',
        publicationTitle: 'Journal of Hydrology',
        volume: '14',
        issue: '2',
        pages: '12–34',
        publisher: 'North Press',
        place: 'Zürich',
        edition: '2nd',
        series: 'Field Notes',
        DOI: '10.5555/soil_2023%20#1',
        ISSN: '1234-5678',
        url: 'https://example.org/should-be-omitted-when-doi-exists',
      },
    }));

    expect(bib).toBe([
      '@article{marin2023sensing,',
      '  title = {Sensing soil moisture with a {Kalman} filter and {3D} {LiDAR}},',
      '  author = {Marín, Sofía and Müller, Jürgen},',
      '  editor = {Lovelace, Ada},',
      '  year = {2023},',
      '  month = jun,',
      '  journal = {Journal of Hydrology},',
      '  volume = {14},',
      '  number = {2},',
      '  pages = {12--34},',
      '  publisher = {North Press},',
      '  address = {Zürich},',
      '  edition = {2nd},',
      '  series = {Field Notes},',
      '  doi = {10.5555/soil_2023%20#1},',
      '  issn = {1234-5678}',
      '}',
    ].join('\n'));
    parseEntry(bib);
  });

  it('handles conference, bookSection, thesis, report, and arXiv preprint fields', () => {
    const conf = parseEntry(toBibtex(item({
      type: 'conferencePaper',
      fields: { title: 'Test', conferenceName: 'FieldConf', proceedingsTitle: 'Proc. FieldConf' },
    })));
    expect(conf.fields).toContainEqual(['booktitle', '{Proc. FieldConf}']);

    const confFallback = parseEntry(toBibtex(item({
      type: 'conferencePaper',
      fields: { title: 'Test', conferenceName: 'FieldConf' },
    })));
    expect(confFallback.fields).toContainEqual(['booktitle', '{FieldConf}']);

    const chapter = parseEntry(toBibtex(item({
      type: 'bookSection',
      fields: { title: 'Ch 1', bookTitle: 'Handbook of Sensors', ISBN: '978-0-00-000000-0' },
    })));
    expect(chapter.fields).toContainEqual(['booktitle', '{Handbook of Sensors}']);
    expect(chapter.fields).toContainEqual(['isbn', '{978-0-00-000000-0}']);

    const report = parseEntry(toBibtex(item({
      type: 'report',
      fields: {
        title: 'Calibration Notes',
        reportNumber: 'TR-42',
        institution: 'Field Lab',
        reportType: 'Technical Report',
        url: 'https://example.org/tr_42?a=1&b=2#top',
      },
    })));
    expect(report.type).toBe('techreport');
    expect(report.fields).toContainEqual(['number', '{TR-42}']);
    expect(report.fields).toContainEqual(['institution', '{Field Lab}']);
    expect(report.fields).toContainEqual(['type', '{Technical Report}']);
    expect(report.fields).toContainEqual(['url', '{https://example.org/tr_42?a=1&b=2#top}']);

    const thesis = parseEntry(toBibtex(item({
      type: 'thesis',
      fields: { title: 'Drift in Probes', university: 'North University', thesisType: 'MSc thesis' },
    })));
    expect(thesis.type).toBe('mastersthesis');
    expect(thesis.fields).toContainEqual(['school', '{North University}']);
    expect(thesis.fields).toContainEqual(['type', '{MSc thesis}']);

    const preprint = parseEntry(toBibtex(item({
      type: 'preprint',
      fields: { title: 'Fast YOLOv8', repository: 'arXiv', archiveID: 'arXiv:2401.12345v2' },
    })));
    expect(preprint.type).toBe('misc');
    expect(preprint.fields).toContainEqual(['publisher', '{arXiv}']);
    expect(preprint.fields).toContainEqual(['eprint', '{2401.12345v2}']);
    expect(preprint.fields).toContainEqual(['archiveprefix', '{arXiv}']);
  });

  it('parses Zotero date formats and omits month when absent', () => {
    expect(parseEntry(toBibtex(item({ fields: { date: '2023-06-00 June 2023' } }))).fields).toEqual([
      ['year', '{2023}'],
      ['month', 'jun'],
    ]);
    expect(parseEntry(toBibtex(item({ fields: { date: '2023-06-14 2023-06-14' } }))).fields).toEqual([
      ['year', '{2023}'],
      ['month', 'jun'],
    ]);
    expect(parseEntry(toBibtex(item({ fields: { date: '2023-00-00 2023' } }))).fields).toEqual([
      ['year', '{2023}'],
    ]);
    expect(parseEntry(toBibtex(item({ fields: { date: '0000-00-00 Spring 2021' } }))).fields).toEqual([
      ['year', '{2021}'],
    ]);
    expect(parseEntry(toBibtex(item({ fields: { date: '14 Sep 2019' } }))).fields).toEqual([
      ['year', '{2019}'],
      ['month', 'sep'],
    ]);
  });

  it('normalises page dashes of every kind to double hyphens', () => {
    for (const pages of ['12-34', '12--34', '12---34', '12–34', '12—34', '12−34', '12 - 34']) {
      expect(parseEntry(toBibtex(item({ fields: { pages } }))).fields).toEqual([['pages', '{12--34}']]);
    }
  });

  it('wraps organisations without a first name in extra braces', () => {
    const parsed = parseEntry(toBibtex(item({
      creators: [
        { first: '', last: 'World Meteorological Organization', role: 'author' },
        { first: 'A.', last: 'Okafor', role: 'author' },
      ],
    })));
    expect(parsed.fields).toEqual([['author', '{{World Meteorological Organization} and Okafor, A.}']]);
  });

  it('protects capitals in titles for both sentence-case and Title Case', () => {
    const sentence = parseEntry(toBibtex(item({
      fields: { title: 'Estimating soil moisture using Kalman filters, LiDAR, 3D maps and YOLOv8' },
    })));
    expect(sentence.fields).toEqual([
      ['title', '{Estimating soil moisture using {Kalman} filters, {LiDAR}, {3D} maps and {YOLOv8}}'],
    ]);

    const titleCase = parseEntry(toBibtex(item({
      fields: { title: 'A Survey of Deep Learning for 3D LiDAR and YOLOv8 Detection' },
    })));
    expect(titleCase.fields).toEqual([
      ['title', '{A Survey of Deep Learning for {3D} {LiDAR} and {YOLOv8} Detection}'],
    ]);
  });

  it('converts Zotero inline HTML tags and escapes TeX special characters', () => {
    const parsed = parseEntry(toBibtex(item({
      fields: {
        title: '<i>Escherichia coli</i> and <b>H<sub>2</sub>O</b> x<sup>2</sup> <span class="sc">kept</span>: 50% & $1 #2 _3 ~4 ^5 \\ { }',
        DOI: '10.1000/{odd}_%&#',
      },
    })));
    expect(parsed.fields[0]).toEqual([
      'title',
      '{\\textit{Escherichia coli} and \\textbf{{H}\\textsubscript{2}{O}} x\\textsuperscript{2} kept: 50\\% \\& \\$1 \\#2 \\_3 \\textasciitilde{}4 \\textasciicircum{}5 \\textbackslash{} \\textbraceleft{} \\textbraceright{}}',
    ]);
    expect(parsed.fields[1]).toEqual(['doi', '{10.1000/%7Bodd%7D_%&#}']);
  });

  it('generates fallback citation keys from family name, year, and first long title word', () => {
    expect(parseEntry(toBibtex(item({
      creators: [{ first: 'Sofía', last: 'Marín', role: 'author' }],
      fields: { date: '2023-06-00', title: 'On the Drift of Low-Cost Probes' },
    }))).key).toBe('marin2023drift');

    expect(parseEntry(toBibtex(item({
      creators: [{ first: '', last: 'Sørensen', role: 'author' }],
      fields: { date: '2020', title: 'A 3D LiDAR study' },
    }))).key).toBe('sorensen2020lidar');

    expect(parseEntry(toBibtex(item())).key).toBe('ref');
  });

  it('always produces parseable BibTeX on odd inputs (empty fields, quotes, @, newlines, unbalanced braces)', () => {
    const cases: BibItem[] = [
      item(),
      item({
        citekey: 'bad key, {with} "quotes" @ \n%',
        creators: [
          { first: 'A. "Nick"\n', last: 'O{Neill}@lab', role: 'author' },
          { first: '', last: 'Org } with { braces', role: 'author' },
        ],
        fields: {
          title: 'Unclosed <i>italic and } stray { braces "quotes" @home\nsecond line',
          publicationTitle: '</b>Stray close<i><b>cross</i></b>',
          date: 'not a date',
          volume: '   ',
          pages: '',
          url: 'https://example.org/a{b}c\n?x=1',
        },
      }),
      item({
        citekey: '  ,{}@  ',
        fields: { title: '}{{{{}}}}', DOI: '10.1000/a}b{c\r\nd' },
      }),
    ];

    for (const c of cases) {
      const bib = toBibtex(c);
      parseEntry(bib);
    }
  });
});
