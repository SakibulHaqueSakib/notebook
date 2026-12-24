/** LaTeX and Docling, which the user can have installed: how they stand, and the words for it. For the first run, Settings and drafts. */
import { useEffect, useRef, useState } from 'react';
import type { DoclingStatus, LatexStatus, Result } from '../../shared/types';
import { useApp } from './context';
import { MOD, notify, report } from './data';

/** `run` goes on, and its end is told, also when the screen it was started from is gone. */
function useJob() {
  const [asked, setAsked] = useState(false);
  const busy = useRef(false);
  const run = async (job: () => Promise<Result>, done: string) => {
    if (busy.current) return;
    busy.current = true;
    setAsked(true);
    try {
      if (report(await job())) notify(done);
    } finally {
      busy.current = false;
      setAsked(false);
    }
  };
  return [asked, run] as const;
}

export function useLatex() {
  const { desk } = useApp();
  const [status, setStatus] = useState<LatexStatus | null>(null);
  const [asked, run] = useJob();
  const working = asked || !!status?.installing;
  useEffect(() => {
    let alive = true;
    const refresh = () => void desk.latexStatus().then((now) => alive && setStatus(now));
    refresh();
    const stop = desk.subscribe(refresh);
    const timer = working ? setInterval(refresh, 1000) : undefined;
    // The user may have installed one meanwhile.
    window.addEventListener('focus', refresh);
    return () => {
      alive = false;
      stop();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [desk, working]);
  return {
    status,
    working,
    install: () => run(() => desk.installLatex(), 'LaTeX is installed. You can make PDFs now.'),
    add: (part: string) => run(() => desk.installLatexPart(part), part === 'synctex' ? 'synctex is installed. Make the PDF again to use it.' : `${part} is installed. Press Make PDF again.`),
    cancel: () => void desk.cancelLatex().then(report),
    remove: () => run(() => desk.removeLatex(), 'LaTeX was removed.'),
  };
}

export function useDocling() {
  const { desk } = useApp();
  const [status, setStatus] = useState<DoclingStatus | null>(null);
  const [asked, run] = useJob();
  const active = asked || !!status?.installing || !!status?.working;
  useEffect(() => {
    let alive = true;
    const refresh = () => void desk.doclingStatus().then((now) => alive && setStatus(now));
    refresh();
    const stop = desk.subscribe(refresh);
    const timer = active ? setInterval(refresh, 1000) : undefined;
    window.addEventListener('focus', refresh);
    return () => {
      alive = false;
      stop();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [desk, active]);
  return {
    status,
    installing: asked || !!status?.installing,
    install: () => run(() => desk.installDocling(), 'Docling is installed. AI agents can read full papers now.'),
    cancel: () => void desk.cancelDocling().then(report),
    remove: () => run(() => desk.removeDocling(), 'Docling was removed.'),
  };
}

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
export const latexSize = (s: LatexStatus) => `Downloads ${mb(s.download)}, uses about ${mb(s.disk)}, takes about a minute.`;
export const DOCLING_SIZE = 'Downloads about 4 GB, uses about 8 GB, takes several minutes.';

/** What is there, and what that means. Which one was found is always said. */
export function latexWords(s: LatexStatus): string {
  const lacks = s.missing.filter((part) => part !== 'synctex');
  const found = s.own ? 'TinyTeX is installed' : `Found in ${s.folder}`;
  if (s.ready) {
    if (s.missing.length) return `${found}, but without synctex, so ${MOD}click in a PDF cannot find its LaTeX.`;
    if (s.own) return `${found}.`;
    return s.installed ? `Already installed, in ${s.folder}. Notebook’s own TinyTeX is also installed.` : `Already installed, in ${s.folder}.`;
  }
  const how = s.canInstall ? '' : ' It cannot be installed automatically on this computer.' + (navigator.platform.startsWith('Linux') ? ' Install latexmk, texlive-latex-extra and texlive-binaries with your system’s package manager.' : ' Install it yourself, and it is found here.');
  return (s.folder ? `${found}, but without ${lacks.join(' and ')}, so it cannot make PDFs.` : 'Not installed.') + how;
}
