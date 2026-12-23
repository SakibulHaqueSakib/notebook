/** What the eight highlight colours mean to the user: edited in Settings and next to a paper's highlights. */
import { useState } from 'react';
import type { HighlightColor, Legend, Result } from '../../shared/types';
import { Button, Dialog, Field, useApp } from '../parts';
import { COLORS, swatch } from './Highlights';
import './papers.css';

/** One save at a time: each writes all eight, so two at once would lose one. */
let saving: Promise<unknown> = Promise.resolve();

function Meaning({ color, value }: { color: HighlightColor; value: string }) {
  const { desk } = useApp();
  return (
    <div className="legend-editor-row">
      <span className="legend-editor-swatch" style={swatch(color)} />
      <span className="legend-editor-name">{color}</span>
      <Field
        className="input"
        label={`Meaning of ${color}`}
        placeholder={color}
        value={value}
        draftId={`legend:${color}`}
        title={`Meaning of ${color}`}
        route={{ screen: 'settings' }}
        load={async () => ({ text: (await desk.getSettings()).legend[color], version: '' })}
        save={({ text }) => {
          const next = saving.then(async (): Promise<Result<{ text: string; version: string }>> => {
            const legend: Legend = { ...(await desk.getSettings()).legend, [color]: text.trim() };
            const result = await desk.updateSettings({ legend });
            return result.ok ? { ok: true, value: { text: result.value.legend[color], version: '' } } : result;
          });
          saving = next.catch(() => undefined);
          return next;
        }}
      />
    </div>
  );
}

export function Meanings({ legend }: { legend: Legend }) {
  return (
    <>
      <p className="meanings-hint">Zotero only stores colours. What they mean is up to you.</p>
      <div className="legend-editor-grid">
        {COLORS.map((color) => (
          <Meaning key={color} color={color} value={legend[color]} />
        ))}
      </div>
    </>
  );
}

export function EditMeanings({ legend }: { legend: Legend }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button small variant="ghost" onClick={() => setOpen(true)}>
        Edit meanings
      </Button>
      {open && (
        <Dialog label="Highlight meanings" onClose={() => setOpen(false)}>
          <div className="modal-header">
            <h2 className="modal-title">Highlight meanings</h2>
            <Button small onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
          <div className="modal-body">
            <Meanings legend={legend} />
          </div>
        </Dialog>
      )}
    </>
  );
}
