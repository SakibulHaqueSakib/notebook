/** One line of a note's properties (title, with), saved like the text: nothing typed is lost. */
import { useState } from 'react';
import { Button, ErrorLine } from './bits';
import { flushDraft, resolveDraft, typeDraft, useDraft, type DraftSpec } from './drafts';

export function Field({ label, value, className, placeholder, ...spec }: DraftSpec & { label: string; value: string; className: string; placeholder?: string }) {
  const draft = useDraft(spec, { text: value, version: '' });
  // While the cursor is in it, the field shows what was typed, not the desk's tidied form.
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <>
      <input
        type="text"
        className={className}
        aria-label={label}
        data-draft={spec.draftId}
        placeholder={placeholder}
        value={typed ?? draft.text}
        onFocus={() => setTyped(draft.text)}
        onBlur={() => {
          setTyped(null);
          void flushDraft(spec.draftId);
        }}
        onChange={(e) => {
          setTyped(e.target.value);
          typeDraft(spec.draftId, e.target.value);
        }}
        onKeyDown={(e) => e.key === 'Enter' && void flushDraft(spec.draftId)}
      />
      {draft.problem && <ErrorLine>{draft.problem.message}</ErrorLine>}
      {draft.theirs && (
        <ErrorLine>
          Changed elsewhere to “{draft.theirs.text}”.{' '}
          <Button small onClick={() => resolveDraft(spec.draftId, 'mine')}>
            Keep mine
          </Button>{' '}
          <Button small onClick={() => resolveDraft(spec.draftId, 'theirs')}>
            Use the other
          </Button>
        </ErrorLine>
      )}
    </>
  );
}
