import type { Desk, Shell } from '../shared/types';

declare global {
  interface Window {
    desk?: Desk;
    shell?: Shell;
    /** One step back; false when there is nowhere to go. */
    goBack?: () => boolean;
    /** On a phone: what another app shared, until it is dealt with. The event `sharedcopy` tells of a new one. */
    sharedCopy?: { file?: string; problem?: string };
  }
}
