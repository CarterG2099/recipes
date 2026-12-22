// The source video plays on the recipe page in TikTok's or Instagram's own
// player, only once asked for. The players are stood in for by a page served
// at their address, so the test also checks the page's CSP lets them load.
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED } from './fakes.mjs';

const TIKTOK = 'https://www.tiktok.com/@rae/video/7421234567890123456';
const recipe = (source_url) => ({ ...SAVED, id: 71, title: 'Creamy Coconut Lime Chicken', source_url });

async function players(page) {
  const asked = [];
  for (const host of ['https://www.tiktok.com', 'https://www.instagram.com']) {
    await page.route(`${host}/**`, (route) => {
      asked.push(route.request().url());
      return route.fulfill({ contentType: 'text/html', body: '<html><body><p id="player">player</p></body></html>' });
    });
  }
  return asked;
}

test('recipe: a TikTok recipe plays its video in the page, loaded only when tapped', async ({ page }) => {
  await setUp(page, { recipes: [recipe(TIKTOK)] });
  const asked = await players(page);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  const watch = page.getByRole('button', { name: '▶ Watch the video on TikTok' });
  await expect(watch).toBeVisible();
  await expect(page.locator('.recipe-video-player')).toHaveCount(0);
  expect(asked).toEqual([]);

  await watch.click();
  const player = page.locator('iframe.recipe-video-player');
  await expect(player).toHaveAttribute('src', 'https://www.tiktok.com/player/v1/7421234567890123456');
  await expect(player).toHaveAttribute('title', 'Video from TikTok');
  // It really loads: the page's CSP lets TikTok's player in.
  await expect(page.frameLocator('iframe.recipe-video-player').locator('#player')).toHaveText('player');
  await expect(watch).toBeHidden();
  // The Source link stays.
  await expect(page.getByRole('link', { name: 'Source ↗' })).toHaveAttribute('href', TIKTOK);
});

test('recipe: an Instagram recipe plays the post in Instagram\'s player', async ({ page }) => {
  await setUp(page, { recipes: [recipe('https://www.instagram.com/p/DSF-X0yk3AN/')] });
  await players(page);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  await page.getByRole('button', { name: '▶ Watch the video on Instagram' }).click();
  await expect(page.locator('iframe.recipe-video-player')).toHaveAttribute('src', 'https://www.instagram.com/p/DSF-X0yk3AN/embed/');
  await expect(page.frameLocator('iframe.recipe-video-player').locator('#player')).toHaveText('player');
});

test('recipe: no video button for a TikTok short link, a website, or no source', async ({ page }) => {
  for (const source of ['https://www.tiktok.com/t/ZT5XYjpu8/', 'https://sugarspunrun.com/meringue-cookie-recipe/', null]) {
    await setUp(page, { recipes: [recipe(source)] });
    await page.goto(`${ORIGIN}/recipe.html?id=71`);
    await expect(page.locator('h1')).toContainText('Creamy Coconut Lime Chicken');
    await expect(page.getByRole('button', { name: /Watch the video/ })).toBeHidden();
  }
});
