import type { DraftKind, DraftStatus, LatexEngine } from '../../shared/types';

export const KINDS: [DraftKind, string][] = [['paper', 'Paper'], ['report', 'Report'], ['thesis', 'Thesis'], ['slides', 'Slides'], ['other', 'Other']];
export const STATUSES: [DraftStatus, string][] = [['writing', 'Writing'], ['review', 'In review'], ['submitted', 'Submitted'], ['done', 'Done']];
export const ENGINES: LatexEngine[] = ['pdflatex', 'xelatex', 'lualatex'];

export { sourceLabel as placeWords } from '../../core/drafts';
