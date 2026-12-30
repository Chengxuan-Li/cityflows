import { expect, test, type Page } from '@playwright/test';
import { toolbarAction } from './helpers';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function pickCenterNode(page: Page) {
  const map = page.getByLabel('City map');
  const bounds = (await map.boundingBox())!;
  await map.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  // The details keep their open parts across a reopen (TASK-531): open Signal phases only if closed.
  const green = page.getByLabel('Phase 1 green (s)');
  await expect(page.getByText('Signal phases', { exact: true })).toBeVisible();
  if (!(await green.isVisible())) await page.getByText('Signal phases', { exact: true }).click();
  await expect(green).toBeVisible();
}

test('an edited network survives save and reopen (Gate 1 item 7) @smoke', async ({ page }) => {
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await pickCenterNode(page);
  const phase = page.getByLabel('Phase 1 green (s)');
  await expect(phase).toHaveValue('25');
  await phase.fill('5');
  await phase.press('Enter');
  await button(page, 'Apply signal program').click();
  await expect(page.getByText(/^Edit applied ·/)).toBeVisible();
  await expect(page.getByText('Cycle 96 s', { exact: false })).toBeVisible();

  const downloading = page.waitForEvent('download');
  await button(page, 'Save').click();
  const download = await downloading;

  await (await toolbarAction(page, 'New')).click();
  await page
    .getByRole('dialog', { name: 'New city' })
    .getByRole('button', { name: '5 × 5 grid', exact: true })
    .click();
  // TASK-464: the edited city is replaced only after the question.
  await page
    .getByRole('alertdialog', { name: 'Replace 5 × 5 grid?' })
    .getByRole('button', { name: 'Replace' })
    .click();
  await expect(button(page, 'Play')).toBeEnabled();
  await pickCenterNode(page);
  await expect(phase).toHaveValue('25');

  // Play is enabled for the city before too, and the selection is cleared once the opened one is there.
  const before = await page.evaluateHandle(() => window.cityflows!.city!());
  await page.getByLabel('Open project').setInputFiles((await download.path())!);
  await page.waitForFunction((city) => window.cityflows!.city!() !== city, before);
  await expect(button(page, 'Play')).toBeEnabled();
  await pickCenterNode(page);
  await expect(phase).toHaveValue('5');
  await expect(page.getByText('Cycle 96 s', { exact: false })).toBeVisible();
  await expect(button(page, 'Undo')).toBeDisabled();
});
