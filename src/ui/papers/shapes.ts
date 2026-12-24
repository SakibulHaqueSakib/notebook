/** What a dot looks like: one shape for each kind, about two units wide around 0,0. Drawn on the canvas and in the key. */
import type { GraphNode } from '../../core/graph';

export const SHAPES: Record<GraphNode['kind'], string> = {
  work: 'M-.7-1H.7A.3.3 0 0 1 1-.7V.7A.3.3 0 0 1 .7 1H-.7A.3.3 0 0 1-1 .7V-.7A.3.3 0 0 1-.7-1Z',
  paper: 'M-1 0A1 1 0 1 1 1 0 1 1 0 1 1-1 0Z',
  tag: 'M-1-1H1V1H-1Z',
  task: 'M0-1.2 1.2 0 0 1.2-1.2 0Z',
  file: 'M0-1.15 1.15.9H-1.15Z',
  draft: 'M-.8-1.15H.25L.8-.6V1.15H-.8Z',
  meeting: 'M-.42-1.15H.42V-.42H1.15V.42H.42V1.15H-.42V.42H-1.15V-.42H-.42Z',
  thought: 'M-1.2-1H1.2V.55H0L-.7 1.25V.55H-1.2Z',
};
/** The hue of a kind is that of its screen. Files have none. */
export const HUES = { work: 'work', paper: 'papers', task: 'tasks', draft: 'drafts', meeting: 'meetings', thought: 'thoughts', file: 'none', tag: 'none' } as const;
