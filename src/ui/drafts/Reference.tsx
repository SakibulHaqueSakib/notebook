import { useCallback, useState } from 'react';
import type { Desk, DraftSource } from '../../shared/types';
import { Button, Dialog, Empty, ErrorLine, Loading, useData } from '../parts';

const loadPapers = (desk: Desk) => desk.getPaperGraph();
const matches = (text: string, query: string) => text.toLocaleLowerCase().includes(query);

export function Reference({ onClose, add }: { onClose: () => void; add: (source: DraftSource) => void }) {
  const [query, setQuery] = useState('');
  const [paperId, setPaperId] = useState('');
  const [highlight, setHighlight] = useState('');
  const { data: graph, failed } = useData(loadPapers);
  const load = useCallback((d: Desk) => paperId ? d.getPaper({ id: paperId }) : Promise.resolve(null), [paperId]);
  const { data: page, failed: paperFailed } = useData(load);
  const paper = page?.paper.id === paperId ? page.paper : undefined;
  const highlights = paper ? page?.imported?.annotations.filter(annotation => annotation.text.trim()) ?? [] : [];
  const picked = highlight ? highlights[Number(highlight) - 1] : undefined;
  const hits = graph?.papers.filter(p => matches([p.title, ...p.authors, p.year].join(' '), query.trim().toLocaleLowerCase()));

  return (
    <Dialog label="Add reference" onClose={onClose}>
      <form onSubmit={e => {
        e.preventDefault();
        if (!paper?.id) return;
        const citation = [paper.authors.join(', '), paper.year, paper.title, paper.citekeys[0] && `@${paper.citekeys[0]}`].filter(Boolean).join(' · ');
        add({ at: { kind: 'paper', id: paper.id, page: picked ? picked.pageLabel || String(picked.page ?? '') || undefined : undefined }, citation, quote: picked?.text });
        onClose();
      }}>
        <div className="modal-header"><h2 className="modal-title">Add reference</h2></div>
        <div className="modal-body draft-reference">
          <input className="input" aria-label="Find a paper" placeholder="Title, author, or year" data-autofocus value={query} onChange={e => {
            setQuery(e.target.value);
            setPaperId('');
            setHighlight('');
          }} />
          {failed || paperFailed ? <ErrorLine>Could not read the papers.</ErrorLine> : !hits ? <Loading /> : !hits.length ? <Empty>No papers found.</Empty> : (
            <select className="select" aria-label="Paper" value={paperId} onChange={e => {
              setPaperId(e.target.value);
              setHighlight('');
            }}>
              <option value="">Choose a paper</option>
              {hits.map(p => <option key={p.id} value={p.id}>{p.title}{p.year ? ' (' + p.year + ')' : ''}</option>)}
            </select>
          )}
          {highlights.length > 0 && (
            <select className="select" aria-label="Highlight" value={highlight} onChange={e => setHighlight(e.target.value)}>
              <option value="">Paper only</option>
              {highlights.map((h, i) => <option key={i} value={i + 1}>Page {h.pageLabel || h.page} · {h.text.slice(0, 120)}</option>)}
            </select>
          )}
          {picked && <blockquote className="draft-source-preview">{picked.text}</blockquote>}
        </div>
        <div className="modal-footer">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!paper}>Add reference</Button>
        </div>
      </form>
    </Dialog>
  );
}
