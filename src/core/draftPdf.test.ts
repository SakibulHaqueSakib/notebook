import { expect, test } from 'vitest';
import { sharedPdf, sharedPdfPath } from './draftPdf';

test('a shared PDF is known by its name alone', () => {
  const rel = sharedPdfPath('d-1', new Date('2030-01-02T03:04:05.678Z'), 'Lab: "PC" (2)', 'ab'.repeat(32));
  expect(rel).toBe('Drafts/pdf/d-1/2030-01-02 030405 Lab PC 2 abababababab.pdf');
  expect(sharedPdf(rel)).toEqual({ draft: 'd-1', at: '2030-01-02T03:04:05.000Z', device: 'Lab PC 2', hash: 'abababababab' });
  expect(sharedPdf(sharedPdfPath('d', new Date(0), '???', '0'.repeat(64)))?.device).toBe('computer');
  for (const other of ['Drafts/pdf/d-1/notes.pdf', 'Drafts/pdf/2030-01-02 030405 PC abababababab.pdf', 'Drafts/pdf/d-1/2030-13-02 030405 PC abababababab.pdf', 'x/' + rel, rel + '.pdf'])
    expect(sharedPdf(other), other).toBeNull();
});
