import type { Desk, Shell } from '../shared/types';

declare global {
  interface Window {
    desk?: Desk;
    shell?: Shell;
  }
}
