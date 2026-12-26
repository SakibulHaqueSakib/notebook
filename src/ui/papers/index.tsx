/** Papers: the library (tree and lists) or the graph, or one paper's page. */
import { Icon, Segmented, useApp } from '../parts';
import { GraphScreen } from './Graph';
import { Library } from './Library';
import { PaperPage } from './PaperPage';
import './papers.css';

const SHOW = 'notebook:papers:show';
const SHOWS = [
  ['list', 'List', <Icon key="i" name="list" />],
  ['graph', 'Graph', <Icon key="i" name="graph" />],
] as const;

export default function Papers() {
  const { route, go } = useApp();
  if (route.paper) return <PaperPage key={JSON.stringify(route.paper)} paperRef={route.paper} />;
  // "Show in graph" is also the choice the Back button returns to.
  if (route.graph) localStorage.setItem(SHOW, 'graph');
  const show = localStorage.getItem(SHOW) === 'graph' ? 'graph' : 'list';
  const switcher = (
    <Segmented
      as="tabs"
      iconOnly
      label="View"
      options={SHOWS}
      value={show}
      onChange={(next) => {
        localStorage.setItem(SHOW, next);
        go({ screen: 'papers' });
      }}
    />
  );
  return show === 'graph' ? <GraphScreen switcher={switcher} /> : <Library switcher={switcher} />;
}
