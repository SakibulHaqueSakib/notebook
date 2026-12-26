/** On a phone (`window.phoneReminders`): whether Android holds the app back, and its own screens for that. */
export interface PhoneReminders {
  /** `restricted`: reminders may not come. `optimised`: Android may hold them back to save power. */
  held(): 'restricted' | 'optimised' | null;
  openSettings(screen: 'notifications' | 'app'): void;
}
