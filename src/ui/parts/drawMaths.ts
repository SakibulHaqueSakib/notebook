import type { Maths } from './maths';
import { onPhone } from './phone';

let drawer: typeof import('./katex') | undefined;
let loading: Promise<void> | undefined;

/**
 * On a phone: a formula in a sentence that is wider than the screen gets a line of its own, and is
 * pushed sideways there. The others keep their place in the words.
 */
const fit = onPhone && new ResizeObserver((seen) => {
  for (const { target } of seen) {
    const holder = target.parentElement?.closest('.maths')?.parentElement;
    if (holder && target.getBoundingClientRect().width > holder.clientWidth) target.closest('.maths')!.classList.add('maths-wide');
  }
});
function draw(span: HTMLSpanElement, maths: Maths): void {
  drawer!.render(span, maths);
  if (fit && !maths.display) for (const part of span.querySelectorAll('.base')) fit.observe(part);
}

/** A span that shows the maths as typed until it is drawn. `drawn` is told if that happens later. */
export function mathsSpan(maths: Maths, drawn?: () => void): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = maths.display ? 'maths maths-display' : 'maths';
  span.textContent = maths.source;
  if (drawer) draw(span, maths);
  else {
    loading ??= import('./katex').then((module) => void (drawer = module));
    void loading.then(
      () => {
        draw(span, maths);
        drawn?.();
      },
      () => (loading = undefined),
    );
  }
  return span;
}
