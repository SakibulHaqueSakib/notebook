/** Papers: the library (tree and lists), or one paper's page. */
import { useApp } from '../parts';
import { Library } from './Library';
import { PaperPage } from './PaperPage';
import './papers.css';

export default function Papers() {
  const { route } = useApp();
  return route.paper ? <PaperPage key={JSON.stringify(route.paper)} paperRef={route.paper} /> : <Library />;
}
