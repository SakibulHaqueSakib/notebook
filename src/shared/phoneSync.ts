/** Choosing the three files of phone sync on the phone, for the screens (src/android/phoneSync.ts does it). */
/** `BoxPart` of src/node/box.ts. */
export const PARTS = ['notes', 'pictures', 'phone'] as const;

export interface Selection {
  /** The files that are chosen and can still be used, with their size. */
  sizes: Partial<Record<(typeof PARTS)[number], number>>;
  problem?: string;
}
export interface PhoneSync {
  selected(): Promise<Selection>;
  /** Files are being looked at, or wait for it since Android stopped the app: `choose` goes on with them. */
  waiting(): boolean;
  /** Opens Android's file window. `update`: after each file that was looked at. */
  choose(update: (selection: Selection) => void): Promise<Selection>;
  cancel(): void;
  progress(listener: (text: string) => void): () => void;
}
