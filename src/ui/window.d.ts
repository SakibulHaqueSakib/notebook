import type { Desk, Shell } from '../shared/types';

declare global {
  interface Window {
    desk?: Desk;
    shell?: Shell;
    /** One step back; false when there is nowhere to go. */
    goBack?: () => boolean;
  }
}
