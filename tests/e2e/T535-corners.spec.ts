import { expect, test, type Page } from '@playwright/test';
import { button, panelTab } from './helpers';

// TASK-535: the map's foot corners (Fit city, the credits) stay clear of the open panels, and a
// phone's Help lists only what a phone can use.

async function box(page: Page, selector: string) {
  return (await page.locator(selector).first().boundingBox())!;
}

// Sindelfingen is the smallest city that carries map credits (an OSM import).
async function open(page: Page, city = 'grid5x5') {
  await page.route('https://**/*', (route) => route.abort());
  await page.goto(`/?city=${city}`);
  await expect(button(page, 'Play')).toBeEnabled();
}

test.describe('a phone held upright', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the credits stand above an open sheet and go back when it closes', async ({ page }) => {
    await open(page, 'sindelfingen');
    const credits = page.locator('.map-corner .attribution');
    await expect(credits).toBeVisible();
    const before = await box(page, '.map-corner .attribution');
    await panelTab(page, 'Show').click();
    const sheet = page.locator('.side-panel');
    await expect(sheet).toBeVisible();
    await expect
      .poll(async () => {
        const top = (await box(page, '.side-panel')).y;
        const { y, height } = await box(page, '.map-corner .attribution');
        return y + height <= top;
      })
      .toBe(true);
    await panelTab(page, 'Show').click();
    await expect(sheet).toBeHidden();
    await expect.poll(async () => (await box(page, '.map-corner .attribution')).y).toBe(before.y);
  });

  test('Help has no keyboard shortcuts or command menu', async ({ page }) => {
    await open(page);
    await button(page, 'Help').click();
    const help = page.getByRole('region', { name: 'Help' });
    await expect(help.getByRole('link', { name: 'How it works' })).toBeVisible();
    await expect(help.getByText('Command menu')).toHaveCount(0);
    await expect(help.getByText('Keyboard shortcuts')).toHaveCount(0);
  });
});

test.describe('a phone held sideways', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true });

  test('the open panel ends above Fit city and the credits', async ({ page }) => {
    await open(page);
    await panelTab(page, 'Show').click();
    await expect(page.locator('.side-panel')).toBeVisible();
    const panel = await box(page, '.side-panel');
    const corner = await box(page, '.map-corner.end');
    expect(panel.y + panel.height).toBeLessThanOrEqual(corner.y);
    await expect(button(page, 'Fit city')).toBeVisible();
  });
});
