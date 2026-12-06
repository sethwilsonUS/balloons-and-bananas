import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { setTheme, waitForThemeSettled } from './helpers/theme';

async function expectNoSeriousAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const severe = results.violations.filter(
    violation => violation.impact === 'serious' || violation.impact === 'critical',
  );
  const summary = severe
    .map(
      v =>
        `${v.id} (${v.impact}): ${v.help} -> ${v.nodes
          .slice(0, 3)
          .map(node => node.target.join(' '))
          .join('; ')}`,
    )
    .join('\n');
  expect(severe, `Unexpected serious/critical axe violations on ${label}:\n${summary}`).toEqual([]);
}

async function auditAllThemes(page: Page, label: string) {
  await setTheme(page, 'light');
  await expectNoSeriousAxeViolations(page, `${label} (light)`);
  await setTheme(page, 'dark');
  await expectNoSeriousAxeViolations(page, `${label} (dark)`);
  await page.emulateMedia({ colorScheme: 'dark' });
  await setTheme(page, 'system', true);
  await expectNoSeriousAxeViolations(page, `${label} (system dark)`);
  await page.emulateMedia({ colorScheme: 'light' });
  await waitForThemeSettled(page, false);
  await expectNoSeriousAxeViolations(page, `${label} (system light)`);
  await setTheme(page, 'light');
}

function expectPrivateHeaders(response: APIResponse, label: string) {
  const headers = response.headers();
  expect(headers['cache-control'] || '', `${label}: Cache-Control no-store`).toMatch(/\bno-store\b/i);
  expect(headers['cdn-cache-control'] || '', `${label}: CDN-Cache-Control no-store`).toMatch(/\bno-store\b/i);
  expect(headers['vercel-cdn-cache-control'] || '', `${label}: Vercel-CDN-Cache-Control no-store`).toMatch(/\bno-store\b/i);
  expect(headers['x-robots-tag'] || '', `${label}: X-Robots-Tag noindex`).toMatch(/\bnoindex\b/i);
  expect(headers['referrer-policy'], `${label}: Referrer-Policy no-referrer`).toBe('no-referrer');
}

test('default search excludes non-default v1 transcript words until keyboard-operable widened search is toggled, surviving Back/Forward and reload', async ({ page, request, baseURL }) => {
  const ssrRes = await request.get('/search?q=blades&widened=1');
  expect(ssrRes.status()).toBe(200);
  expectPrivateHeaders(ssrRes, '/search?q=blades&widened=1');
  const ssrHtml = await ssrRes.text();
  expect(ssrHtml).toContain('<title>Search results · The Seth Tapes</title>');
  expect(ssrHtml).not.toContain('Paper pinwheel on the balcony');
  expect(ssrHtml).not.toContain('bright pinwheel blades');

  // Default search for a word present ONLY in 020912-pinwheel's v1 transcript returns 0 sessions.
  await page.goto('/search?q=blades');
  const widenedCheckbox = page.getByLabel('Include all transcripts');
  await expect(widenedCheckbox).not.toBeChecked();
  await expect(page.locator('.results-toolbar h2')).toHaveText('0 sessions');
  await expect(page.locator('.search-status')).toHaveText('0 results');

  // Toggle "Include all transcripts" via keyboard Space -> URL updates, live region announces, v1 hit appears.
  await widenedCheckbox.focus();
  await expect(widenedCheckbox).toBeFocused();
  await page.keyboard.press('Space');
  await expect(widenedCheckbox).toBeChecked();
  await expect(page).toHaveURL(/\/search\?q=blades&widened=1$/);
  await expect(page.locator('.results-toolbar h2')).toHaveText('1 session');
  await expect(page.locator('.search-status')).toHaveText('1–1 of 1 session (all transcripts)');

  // Browser Back returns to default scope (0 sessions), Forward returns to widened (1 session).
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?q=blades$/);
  await expect(widenedCheckbox).not.toBeChecked();
  await expect(page.locator('.results-toolbar h2')).toHaveText('0 sessions');

  await page.goForward();
  await expect(page).toHaveURL(/\/search\?q=blades&widened=1$/);
  await expect(widenedCheckbox).toBeChecked();
  await expect(page.locator('.results-toolbar h2')).toHaveText('1 session');

  // Reloading preserves widened state from the URL.
  await page.reload();
  await expect(widenedCheckbox).toBeChecked();
  await expect(page.locator('.results-toolbar h2')).toHaveText('1 session');

  const groupedHits = page.locator('.widened-transcript-hits .widened-transcript-hit');
  await expect(groupedHits).toHaveCount(1);
  await expect(groupedHits.first()).toContainText('Collection AI draft (unreviewed)');
  await expect(groupedHits.first()).toContainText('generation v1 · primary transcript · v1 · Passage 2');
  await expect(groupedHits.first()).toContainText('bright pinwheel blades');

  const v1Link = groupedHits.first().getByRole('link', { name: /Read passage 2 in v1/i });
  const v1Href = await v1Link.getAttribute('href');
  expect(v1Href).toBeTruthy();
  const parsedV1 = new URL(v1Href!, 'http://localhost');
  expect(parsedV1.pathname).toBe('/sessions/020912-pinwheel');
  expect(parsedV1.searchParams.get('transcript')).toBe('v1');
  expect(parsedV1.searchParams.get('from')).toBe('/search?q=blades&widened=1');
  expect(parsedV1.hash).toBe('#p2');

  // Deep-linking opens 020912-pinwheel on v1#p2, and Back to results preserves widened=1.
  await v1Link.click();
  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel\?transcript=v1&from=%2Fsearch%3Fq%3Dblades%26widened%3D1#p2$/);
  await expect(page.locator('#p2')).toHaveClass(/\bis-linked\b/);
  await page.locator('nav[aria-label="In this session"]').getByRole('link', { name: 'Back to results' }).click();
  await expect(page).toHaveURL(/\/search\?q=blades&widened=1$/);
  await expect(widenedCheckbox).toBeChecked();
  await expect(page.locator('.results-toolbar h2')).toHaveText('1 session');

  // API boundary rejects non-boolean widened flags.
  const origin = new URL(baseURL!).origin;
  const badRes = await request.post('/api/search', {
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    data: { query: 'blades', widened: 'true' },
  });
  expect(badRes.status()).toBe(400);
});

test('widened search groups multi-transcript hits under one session in Details and List, passes 320/390px reflow, and is axe-clean across themes', async ({ page }) => {
  await page.goto('/search?q=porch+railing&widened=1');
  await expect(page.locator('.results-toolbar h2')).toHaveText('1 session');
  await expect(page.locator('.search-status')).toHaveText('1–1 of 1 session (all transcripts)');
  await expect(page.locator('.session-card')).toHaveCount(1);

  const groupedHits = page.locator('.widened-transcript-hits .widened-transcript-hit');
  await expect(groupedHits).toHaveCount(2);
  await expect(groupedHits.nth(0)).toContainText('generation v2 · primary transcript · v2-primary · Passage 1');
  await expect(groupedHits.nth(0)).toContainText('Collection AI draft (unreviewed)');
  await expect(groupedHits.nth(1)).toContainText('generation v1 · primary transcript · v1 · Passage 1');
  await expect(groupedHits.nth(1)).toContainText('Collection AI draft (unreviewed)');

  const linkV2 = groupedHits.nth(0).getByRole('link', { name: /Read passage 1 in v2-primary/i });
  const linkV1 = groupedHits.nth(1).getByRole('link', { name: /Read passage 1 in v1/i });
  expect(new URL((await linkV2.getAttribute('href'))!, 'http://localhost').searchParams.get('transcript')).toBe('v2-primary');
  expect(new URL((await linkV1.getAttribute('href'))!, 'http://localhost').searchParams.get('transcript')).toBe('v1');

  // List view preserves widened=1 and renders grouped hits inside the disclosure.
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page).toHaveURL(/\/search\?q=porch\+railing&view=list&widened=1$/);
  const disclosure = page.locator('details.compact-result-matches');
  await expect(disclosure).toContainText('Matching transcripts');
  await expect(disclosure).toContainText('2 transcripts');
  await disclosure.locator('summary').click();
  await expect(disclosure.locator('.widened-transcript-hit')).toHaveCount(2);

  // Switch back to Details for theme + reflow audits.
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(page).toHaveURL(/\/search\?q=porch\+railing&widened=1$/);

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `Unexpected horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  await auditAllThemes(page, '/search?q=porch+railing&widened=1');
});

test('concordance defaults to defaultTranscript only, expands to non-default transcripts when widened (excluding guides), and passes axe across themes', async ({ page }) => {
  // Default concordance excludes v1-only word "blades".
  await page.goto('/search?q=blades&view=concordance');
  await expect(page.locator('.results-toolbar h2')).toHaveText('0 matching passages');
  await expect(page.locator('table.concordance-table')).toHaveCount(0);

  // Toggling Include all transcripts finds v1#p2 with transcript + origin labels.
  await page.getByLabel('Include all transcripts').click();
  await expect(page).toHaveURL(/\/search\?q=blades&view=concordance&widened=1$/);
  await expect(page.locator('.results-toolbar h2')).toHaveText('1 matching passage');
  await expect(page.locator('.search-status')).toHaveText('1–1 of 1 matching passage (all transcripts)');
  const bladeRow = page.locator('table.concordance-table tbody tr');
  await expect(bladeRow).toHaveCount(1);
  await expect(bladeRow.first().locator('th[scope="row"] a')).toContainText('020912-pinwheel, passage 2');
  await expect(bladeRow.first().locator('th[scope="row"] a')).toContainText('Local AI draft (unreviewed)');
  await expect(bladeRow.first().locator('th[scope="row"] a')).toContainText('generation v1 · primary transcript · v1');

  // "pinwheel" has 3 rows on default v2-primary vs 5 rows across v2-primary + v1 when widened.
  await page.goto('/search?q=pinwheel&view=concordance');
  await expect(page.locator('.results-toolbar h2')).toHaveText('3 matching passages');
  const rows = page.locator('table.concordance-table tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator('th[scope="row"]')).toContainText('v2-primary');

  await page.getByLabel('Include all transcripts').click();
  await expect(page).toHaveURL(/\/search\?q=pinwheel&view=concordance&widened=1$/);
  await expect(page.locator('.results-toolbar h2')).toHaveText('5 matching passages');
  await expect(page.locator('table.concordance-table caption')).toContainText('including all transcripts: 5 passages across 1 session');
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0).locator('th[scope="row"] a')).toContainText('v2-primary');
  await expect(rows.nth(3).locator('th[scope="row"] a')).toContainText('generation v1 · primary transcript · v1');
  await expect(rows.nth(4).locator('th[scope="row"] a')).toContainText('generation v1 · primary transcript · v1');

  // Guide-only word ("balcony") never appears in concordance even when widened.
  await page.goto('/search?q=balcony&view=concordance&widened=1');
  await expect(page.locator('.results-toolbar h2')).toHaveText('0 matching passages');
  await expect(page.locator('table.concordance-table')).toHaveCount(0);

  await page.goto('/search?q=pinwheel&view=concordance&widened=1');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await auditAllThemes(page, '/search?q=pinwheel&view=concordance&widened=1');
});
