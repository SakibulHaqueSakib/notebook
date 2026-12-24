import type { Desk, Shell } from '../shared/types';

declare global {
  interface Window {
    phoneSync?: import('../shared/phoneSync').PhoneSync;
    desk?: Desk;
    shell?: Shell;
    /** Where a dropped file is on this computer (desktop app only). */
    pathOf?: (file: File) => string;
    /** One step back; false when there is nowhere to go. */
    goBack?: () => boolean;
    /** On a phone: what another app shared, until it is dealt with. The event `sharedcopy` tells of a new one. */
    sharedCopy?: { file?: string; problem?: string };
  }
}
