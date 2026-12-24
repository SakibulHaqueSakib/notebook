/** Imported highlights: read only, coloured by the user's legend. */
import { useEffect, useRef, useState } from 'react';
import type { HighlightColor, Legend, PaperRef, ZoteroAnnotation } from '../../shared/types';
import { Button, Empty, notify, onPhone, report, Tag, useApp } from '../parts';
import { EditMeanings } from './Meanings';

export const COLORS: HighlightColor[] = ['yellow', 'orange', 'gray', 'red', 'green', 'blue', 'purple', 'magenta'];
export const swatch = (color: HighlightColor) => ({ background: `var(--hl-${color}-bar)` });

/** Asked for only when it comes near the window: a paper can hold many pictures. */
function Picture({ name, label }: { name: string; label: string }) {
  const { desk } = useApp();
  const holder = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    let alive = true;
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        watch.disconnect();
        void desk.getHighlightPicture(name).then((found) => alive && setUrl(found));
      },
      { rootMargin: '400px' },
    );
    watch.observe(holder.current!);
    return () => {
      alive = false;
      watch.disconnect();
    };
  }, [desk, name]);
  return (
    <div ref={holder} className="hl-picture">
      {url ? <img src={url} alt={label} /> : <span className="section-meta">{url === null ? 'The picture is missing.' : 'Loading picture…'}</span>}
    </div>
  );
}

function Highlight({ a, kind, paperRef }: { a: ZoteroAnnotation; kind: string; paperRef: PaperRef }) {
  const { desk, shell } = useApp();
  const page = a.pageLabel ? `p. ${a.pageLabel}` : 'PDF';
  const isPicture = a.type === 'image' || a.type === 'ink';
  const words = (a.text || a.comment || `Look at the figure on page ${a.pageLabel}`).replace(/\s+/g, ' ').trim();
  return (
    <li className="hl-item" data-color={a.color}>
      <div className="hl-top">
        <span className="hl-kind">
          {kind}
          {isPicture && ' · Picture'}
        </span>
        <span className="hl-actions">
          <Button
            small
            onClick={() =>
              void desk.addTask({ text: words, paper: paperRef }).then((r) => report(r) && notify('Task added.'))
            }
          >
            Make task
          </Button>
          <Button
            small
            onClick={() => void desk.addToExplore(paperRef, words).then((r) => report(r) && notify('Added to explore.'))}
          >
            Add to explore
          </Button>
        </span>
        {onPhone ? <span className="section-meta">{page}</span> : <button
          type="button"
          className="link hl-page-link"
          aria-label={`Open ${page} in Zotero`}
          onClick={() => void shell.openLink(a.link).then(report)}
        >
          {page} ↗
        </button>}
      </div>
      {a.text && <p className="hl-quote">{a.text}</p>}
      {a.picture ? (
        <Picture name={a.picture} label={`Picture from ${page}`} />
      ) : (
        isPicture && <p className="hl-comment">No picture yet. Open the PDF in Zotero, then update notes.</p>
      )}
      {a.comment && <p className="hl-comment">{a.comment}</p>}
      {a.tags.length > 0 && (
        <div className="hl-tags">
          {a.tags.map((tag) => (
            <Tag key={tag}>{tag}</Tag>
          ))}
        </div>
      )}
    </li>
  );
}

export function Highlights({ annotations, legend, paperRef }: { annotations: ZoteroAnnotation[]; legend: Legend; paperRef: PaperRef }) {
  const [only, setOnly] = useState<HighlightColor | null>(null);
  const sorted = [...annotations].sort((a, b) => a.sortIndex.localeCompare(b.sortIndex));
  const shown = only ? sorted.filter((a) => a.color === only) : sorted;
  const chip = (color: HighlightColor | null, text: string) => (
    <button
      key={color ?? 'all'}
      type="button"
      className={only === color ? 'legend-chip is-active' : 'legend-chip'}
      aria-pressed={only === color}
      onClick={() => setOnly(color)}
    >
      {color && <span className="legend-swatch" style={swatch(color)} />}
      <span className="legend-word">{text}</span>
    </button>
  );
  return (
    <>
      <div className="legend-bar">
        <div className="legend-chips" role="group" aria-label="Show by colour">
          {chip(null, `All (${annotations.length})`)}
          {COLORS.map((color) => chip(color, legend[color] || color))}
        </div>
        <EditMeanings legend={legend} />
      </div>
      <ul className="highlight-list">
        {shown.map((a) => (
          <Highlight key={`${a.attachment.key}/${a.key}`} a={a} kind={legend[a.color] || a.color} paperRef={paperRef} />
        ))}
      </ul>
      {!shown.length && <Empty>{only ? 'No highlights in this colour.' : 'No highlights in this paper.'}</Empty>}
    </>
  );
}
