import type { Maths } from './maths';

let drawer: typeof import('./katex') | undefined;
let loading: Promise<void> | undefined;

/** A span that shows the maths as typed until it is drawn. `drawn` is told if that happens later. */
export function mathsSpan(maths: Maths, drawn?: () => void): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = maths.display ? 'maths maths-display' : 'maths';
  span.textContent = maths.source;
  if (drawer) drawer.render(span, maths);
  else {
    loading ??= import('./katex').then((module) => void (drawer = module));
    void loading.then(
      () => {
        drawer!.render(span, maths);
        drawn?.();
      },
      () => (loading = undefined),
    );
  }
  return span;
}
