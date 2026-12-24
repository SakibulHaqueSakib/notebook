import { z } from 'zod';

const id = z.string().min(1);
const line = z.int().positive();
const data = z.string();
export const pdfCopy = z.string().regex(/^[a-f0-9]{64}$/);

export const editPlace = z.union([
  z.strictObject({ kind: z.literal('file').optional(), file: id, line: line.nullable(), kept: id.optional(), offset: z.int().nonnegative().optional() }),
  z.strictObject({
    kind: z.literal('pdf'), page: line, file: id.optional(), kept: id.optional(), copy: pdfCopy.optional(),
    heading: data.optional(), annotation: pdfCopy.optional(), author: data.optional(), color: z.string().regex(/^#[a-f0-9]{6}$/).optional(),
    offset: z.int().nonnegative().optional(), first: data.optional(), following: z.array(data).optional(),
  }),
  z.strictObject({ kind: z.literal('paper'), id, page: id.optional() }),
]);

export const sourceWords = { quote: data.optional(), comment: data.optional(), citation: data.optional() };
export const draftSource = z.strictObject({ at: editPlace, ...sourceWords });
export const draftCapture = draftSource.extend({ edit: id.refine(text => !/[\r\n]/.test(text)).optional(), notes: z.boolean().optional() });
