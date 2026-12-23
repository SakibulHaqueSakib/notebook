/** The editor is large (CodeMirror), so it is loaded when the first note is opened. */
import { lazy, Suspense, type ComponentProps } from 'react';

const Loaded = lazy(() => import('./Editor').then((module) => ({ default: module.Editor })));

export function Editor(props: ComponentProps<typeof Loaded>) {
  return (
    // Its own fallback, so the rest of the screen stays.
    <Suspense fallback={<div className="editor-box editor-loading" />}>
      <Loaded {...props} />
    </Suspense>
  );
}
