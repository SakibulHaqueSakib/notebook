/** KaTeX and its fonts, all from this app. Loaded only when a note holds maths. */
import katex from 'katex';
import 'katex/dist/katex.min.css';
import type { Maths } from './maths';

/** Draws over the typed text. What cannot be drawn keeps it. */
export function render(into: HTMLElement, { tex, display }: Maths): void {
  if (tex.length > 5000) return;
  try {
    into.innerHTML = katex.renderToString(tex, {
      displayMode: display,
      // A mistake throws, so the text stays as typed.
      throwOnError: true,
      // No links, pictures or HTML from a note; sizes and macro loops have a limit.
      trust: false,
      maxSize: 20,
      maxExpand: 500,
      strict: 'ignore',
    });
  } catch {
    // As typed.
  }
}
