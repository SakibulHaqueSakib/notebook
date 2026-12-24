export const PARTS = ['notes', 'pictures', 'phone'] as const;
export type Part = (typeof PARTS)[number];

export interface Selection {
  sizes: Partial<Record<Part, number>>;
  problem?: string;
}
export interface PhoneSync {
  selected(): Promise<Selection>;
  choose(update: (selection: Selection) => void): Promise<Selection>;
  cancel(): void;
  progress(listener: (text: string) => void): () => void;
}
