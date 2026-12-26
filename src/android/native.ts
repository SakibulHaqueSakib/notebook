/** The other side of android/src/main/java/app/notebook/Bridge.java, which says what each call does. */
export interface Phone {
  stat(path: string): string;
  list(path: string): string;
  read(path: string, from: number, length: number): string;
  hash(path: string): string;
  write(path: string, content: string, how: 'x' | 'w' | 'a'): string;
  keep(path: string, content: string): string;
  sync(path: string): string;
  rename(from: string, to: string): string;
  mkdir(path: string): string;
  remove(path: string): string;
  device(): string;
  version(): string;
  open(url: string): boolean;
  zotero(title: string): boolean;
  remind(list: string): void;
  askNotifications(): void;
  tryReminder(): boolean;
  openedReminder(): string;
  reminderHeld(): string;
  openReminderSettings(notifications: boolean): void;
  chooseDocuments(): void;
  chosenDocuments(): string;
  keepDocuments(uris: string): void;
  document(id: number, op: 'fetch' | 'store' | 'stamp', uri: string, path: string): void;
  cancelRead(id: number): void;
  pick(save: boolean): void;
  came(): string;
  send(whole: boolean): void;
  netBody(id: string, piece: string): boolean;
  net(id: string, method: string, address: string, headers: string): void;
  netStop(id: string): void;
  signIn(address: string): boolean;
  signedIn(): string;
  seal(plain: string): string;
  unseal(closed: string): string;
  look(top: number, bottom: number, dark: boolean): void;
}

/** Large files cross in pieces: a string of the whole would be in memory several times over. */
export const PIECE = 4 * 1024 * 1024;

export const phone = (): Phone => (globalThis as unknown as { phone: Phone }).phone;

/** The result, or an error with the `code` Node would give it. */
export function result(answer: string, call: string, path: string): string {
  if (answer.startsWith('=')) return answer.slice(1);
  const code = answer.slice(1);
  throw Object.assign(new Error(`${code}: ${call} '${path}'`), { code, path });
}
