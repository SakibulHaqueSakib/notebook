import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { APP_NAME } from '../shared/app';
import { App } from './App';
import { connect } from './bridge';
import './style.css';

document.title = APP_NAME;
const root = createRoot(document.getElementById('root')!);

void connect().then(({ desk, shell }) =>
  root.render(
    <StrictMode>
      <App desk={desk} shell={shell} />
    </StrictMode>,
  ),
);
