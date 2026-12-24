/** Fetch a PDF from the desk and show it. */
import { lazy, Suspense, useEffect, useState } from 'react';
import { Empty, onPhone, report, useApp } from '../parts';

// pdf.js is large: loaded with the first PDF.
const PdfView = lazy(async () => ({ default: (await import('./PdfView')).PdfView }));

/** `version` changes when the file does; the old pages stay until the new ones are there. */
export function Pdf({
  id,
  kept,
  file,
  version,
  standalone = false,
}: {
  id: string;
  kept: string | null;
  file: string | null;
  version: string;
  standalone?: boolean;
}) {
  const { desk, shell } = useApp();
  const name = `${id}:${kept ?? ''}:${file ?? ''}`;
  const [loaded, setLoaded] = useState<{ name: string; data: Uint8Array | null }>();

  useEffect(() => {
    let alive = true;
    void desk.getDraftPdf(id, kept, file).then((data) => alive && setLoaded({ name, data }));
    return () => {
      alive = false;
    };
  }, [desk, id, kept, file, version, name]);

  if (loaded?.name !== name) return <Empty>Opening…</Empty>;
  if (!loaded.data) return <Empty>This PDF could not be read.</Empty>;
  return (
    <Suspense fallback={<Empty>Opening…</Empty>}>
      <PdfView
        key={name}
        data={loaded.data}
        name={name}
        standalone={standalone}
        onNewWindow={!standalone && !onPhone ? () => void shell.openDraftPdfWindow(id, kept, file).then(report) : undefined}
      />
    </Suspense>
  );
}
