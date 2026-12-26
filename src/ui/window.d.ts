import type { Desk, Shell } from '../shared/types';

declare global {
  interface Window {
    phoneSync?: import('../shared/phoneSync').PhoneSync;
    phoneReminders?: import('../shared/phoneReminders').PhoneReminders;
    desk?: Desk;
    shell?: Shell;
    /** Where a dropped file is on this computer (desktop app only). */
    pathOf?: (file: File) => string;
    /** One step back; false when there is nowhere to go. */
    goBack?: () => boolean;
    /** On a phone: what another app shared, until it is dealt with. The event `sharedcopy` tells of a new one. */
    sharedCopy?: { file?: string; problem?: string };
    /** On a computer: clicking a system reminder opens its calendar entry, note, or Today. */
    onOpenReminder?: (listener: (target: import('../shared/ipc').ReminderTarget) => void) => () => void;
  }
}
