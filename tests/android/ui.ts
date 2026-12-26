/** Ways around the app's screens. By role and name only: they hold with words on the buttons or with symbols. */
import type { Page } from '@playwright/test';

/** The bar at the bottom, with what More opens. */
export const mainMenu = (page: Page) => page.getByRole('complementary', { name: 'Main menu' });
export const more = (page: Page) => mainMenu(page).getByRole('button', { name: 'More', exact: true });

/** A screen of the app: one in the bar, or one behind More. */
export async function goTo(page: Page, screen: string): Promise<void> {
  // While something is typed into, the bar makes room.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // A count can follow the name: "Tasks 3".
  const item = mainMenu(page).getByRole('button', { name: new RegExp(`^${screen}`) });
  await more(page).or(item).first().waitFor();
  if (!await item.isVisible()) await more(page).click();
  await item.click();
}
