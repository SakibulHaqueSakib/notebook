import { useEffect, useRef, type ReactNode } from 'react';

/** A native modal dialog, open as long as it is rendered. Focus goes back when it closes. */
export function Dialog({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Start in the field marked for it; showModal alone picks the first button.
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal-dialog"
      aria-label={label}
      onCancel={(event) => {
        // React passes on the Escape of a box inside this one: that one closes, not this.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}
