import { test, expect } from '@playwright/test';
import { api, mockApp } from '../helpers/nfc-app.js';

test('Home and book details show a confirmed section without background research', async ({ page }) => {
  const edition = 'fixture-edition';
  await mockApp(page, { bookOverrides: { current_edition_id: edition } });
  const requests = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  let chapter = {
    id: 'book-1', overall_status: 'Currently Reading', display_edition_id: edition, current_edition_id: edition,
    current_page: 273, chapter_map_status: 'not_found', current_chapter_title: 'The Clockmaker Confesses',
    current_chapter_number: '3', chapter_encounter_verified: false
  };
  await page.route(`${api}/rest/v1/v_library_chapters?*`, route => route.fulfill({ json: [chapter] }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'NFC Test Book' })).toBeVisible();
  await expect(page.getByText('Page 273 of 364', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('The Clockmaker Confesses')).toHaveCount(0);
  await expect(page.getByText('Completed Chapter 3')).toHaveCount(0);

  chapter = { ...chapter, chapter_encounter_verified: true, current_chapter_title: 'Chapter 3' };
  await page.reload();
  await expect(page.getByText('Completed Chapter 3')).toBeVisible();
  await page.getByRole('button', { name: 'Open book' }).click();
  await expect(page.getByText('Completed Chapter 3')).toBeVisible();

  chapter = { ...chapter, current_edition_id: 'other-edition' };
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'NFC Test Book' })).toBeVisible();
  await expect(page.getByText('Completed Chapter 3')).toHaveCount(0);
  expect(requests.filter(path => /\/functions\/v1\/chapter-map|narrative|edition_chapters/.test(path))).toEqual([]);
});
