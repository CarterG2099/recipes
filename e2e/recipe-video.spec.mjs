// The source video plays on the recipe page in TikTok's or Instagram's own
// player, which loads as soon as the recipe does, so it is ready to play. The
// players are stood in for by a page served at their address, so the test
// also checks the page's CSP lets them load.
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

const lookUpReplies = (page, replies) => {
  const looked = [];
  return page.route('**/functions/v1/tiktok-video', async (route) => {
    looked.push(route.request().postDataJSON());
    const reply = await replies[Math.min(looked.length, replies.length) - 1]();
    return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(reply) });
  }).then(() => looked);
};

test('recipe: a TikTok recipe loads its video player on open, ready to play, without a tap', async ({ page }) => {
  await setUp(page, { recipes: [recipe(TIKTOK)] });
  const asked = await players(page);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  const player = page.locator('iframe.recipe-video-player');
  await expect(player).toHaveAttribute('src', 'https://www.tiktok.com/player/v1/7421234567890123456');
  await expect(player).toHaveAttribute('title', 'Video from TikTok');
  // It really loads, and at once rather than when scrolled to: the page's CSP lets TikTok's player in.
  await expect(player).not.toHaveAttribute('loading', 'lazy');
  await expect(page.frameLocator('iframe.recipe-video-player').locator('#player')).toHaveText('player');
  expect(asked).toEqual(['https://www.tiktok.com/player/v1/7421234567890123456']);
  await expect(page.getByRole('button', { name: /Watch the video/ })).toBeHidden();
  // The Source link stays.
  await expect(page.getByRole('link', { name: 'Source ↗' })).toHaveAttribute('href', TIKTOK);
});

test('recipe: an Instagram recipe loads the post in Instagram\'s player on open', async ({ page }) => {
  await setUp(page, { recipes: [recipe('https://www.instagram.com/p/DSF-X0yk3AN/')] });
  await players(page);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  await expect(page.locator('iframe.recipe-video-player')).toHaveAttribute('src', 'https://www.instagram.com/p/DSF-X0yk3AN/embed/');
  await expect(page.frameLocator('iframe.recipe-video-player').locator('#player')).toHaveText('player');
});

test('recipe: a TikTok short link finds its video on open, then loads the player', async ({ page }) => {
  await setUp(page, { recipes: [recipe('https://www.tiktok.com/t/ZT5XYjpu8/')] });
  const asked = await players(page);
  let answer;
  const answered = new Promise((r) => { answer = r; });
  const looked = await lookUpReplies(page, [async () => { await answered; return { video: TIKTOK }; }]);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  await expect(page.getByRole('button', { name: 'Finding the video…' })).toBeDisabled();
  answer();
  await expect(page.locator('iframe.recipe-video-player')).toHaveAttribute('src', 'https://www.tiktok.com/player/v1/7421234567890123456');
  await expect(page.frameLocator('iframe.recipe-video-player').locator('#player')).toHaveText('player');
  expect(looked).toEqual([{ url: 'https://www.tiktok.com/t/ZT5XYjpu8/' }]);
  expect(asked).toEqual(['https://www.tiktok.com/player/v1/7421234567890123456']);
});

test('recipe: an Instagram share link finds its post on open, then loads Instagram\'s player', async ({ page }) => {
  const SHARE = 'https://www.instagram.com/share/IgfwKSIIL';
  await setUp(page, { recipes: [recipe(SHARE)] });
  const asked = await players(page);
  const looked = await lookUpReplies(page, [async () => ({ video: 'https://www.instagram.com/p/C0jHdjwvpAB/' })]);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  await expect(page.locator('iframe.recipe-video-player')).toHaveAttribute('src', 'https://www.instagram.com/p/C0jHdjwvpAB/embed/');
  await expect(page.locator('iframe.recipe-video-player')).toHaveAttribute('title', 'Video from Instagram');
  await expect(page.frameLocator('iframe.recipe-video-player').locator('#player')).toHaveText('player');
  expect(looked).toEqual([{ url: SHARE }]);
  expect(asked).toEqual(['https://www.instagram.com/p/C0jHdjwvpAB/embed/']);
});

test('recipe: when Instagram does not say which post a share link is, it names Instagram', async ({ page }) => {
  await setUp(page, { recipes: [recipe('https://www.instagram.com/share/IgfwKSIIL')] });
  await players(page);
  await lookUpReplies(page, [async () => ({ video: null })]);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  await expect(page.getByText("Instagram didn't say which video that link is. Use the Source link to watch it.")).toBeVisible();
  await expect(page.getByRole('button', { name: '▶ Watch the video on Instagram' })).toBeVisible();
});

test('recipe: when TikTok does not say which video a short link is, it says so, and the button tries again', async ({ page }) => {
  await setUp(page, { recipes: [recipe('https://www.tiktok.com/t/ZT5XYjpu8/')] });
  await players(page);
  const looked = await lookUpReplies(page, [async () => ({ video: null }), async () => ({ video: TIKTOK })]);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  await expect(page.getByText("TikTok didn't say which video that link is. Use the Source link to watch it.")).toBeVisible();
  await expect(page.locator('iframe.recipe-video-player')).toHaveCount(0);
  await page.getByRole('button', { name: '▶ Watch the video on TikTok' }).click();
  await expect(page.locator('iframe.recipe-video-player')).toHaveAttribute('src', 'https://www.tiktok.com/player/v1/7421234567890123456');
  await expect(page.getByText("TikTok didn't say")).toBeHidden();
  expect(looked).toHaveLength(2);
});

test('recipe: offline, the player waits for a tap instead of loading', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false }));
  await setUp(page, { recipes: [recipe(TIKTOK)] });
  const asked = await players(page);
  await page.goto(`${ORIGIN}/recipe.html?id=71`);
  const watch = page.getByRole('button', { name: '▶ Watch the video on TikTok' });
  await expect(watch).toBeVisible();
  await expect(page.locator('iframe.recipe-video-player')).toHaveCount(0);
  expect(asked).toEqual([]);
  await watch.click();
  await expect(page.locator('iframe.recipe-video-player')).toHaveAttribute('src', 'https://www.tiktok.com/player/v1/7421234567890123456');
});

test('recipe: no video for a website, a TikTok profile, or no source', async ({ page }) => {
  for (const source of ['https://www.tiktok.com/@rae', 'https://sugarspunrun.com/meringue-cookie-recipe/', null]) {
    await setUp(page, { recipes: [recipe(source)] });
    await page.goto(`${ORIGIN}/recipe.html?id=71`);
    await expect(page.locator('h1')).toContainText('Creamy Coconut Lime Chicken');
    await expect(page.getByRole('button', { name: /Watch the video/ })).toBeHidden();
    await expect(page.locator('iframe.recipe-video-player')).toHaveCount(0);
  }
});
