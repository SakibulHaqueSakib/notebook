import './parts/look';
import { lazy, StrictMode, Suspense } from 'react';
import { APP_NAME } from '../shared/app';
import { App } from './App';
import { connect } from './bridge';
import { createRoot } from 'react-dom/client';
import './style.css';

const PdfWindow = lazy(() => import('./drafts/PdfWindow'));

const params = new URLSearchParams(location.search);
const pdfDraft = params.get('view') === 'pdf' ? params.get('draft') : null;
const pdfKept = params.get('kept');
const pdfFile = params.get('file');

if (!pdfDraft) document.title = APP_NAME;
const root = createRoot(document.getElementById('root')!);

void connect().then(({ desk, shell }) =>
  root.render(
    <StrictMode>
      {pdfDraft ? (
        <Suspense>
          <PdfWindow desk={desk} shell={shell} draftId={pdfDraft} kept={pdfKept} file={pdfFile} />
        </Suspense>
      ) : (
        <App desk={desk} shell={shell} />
      )}
    </StrictMode>,
  ),
);
