import { mkdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { setTheme, waitForThemeSettled } from './helpers/theme';

const SCREENSHOT_DIR = process.env.V2_SCREENSHOT_DIR?.trim() || '';

async function saveOptionalScreenshot(page: Page, testInfo: import('@playwright/test').TestInfo, filename: string) {
  await page.screenshot({ path: testInfo.outputPath(filename), fullPage: false });
  if (SCREENSHOT_DIR) {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename), fullPage: false });
  }
}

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

test('opt-in AI-attributed child speech keeps default linguistics identical, syncs URL, separates counts, shows both warnings, and passes axe across themes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1. Off-by-default invariance: default child scope shows only archived research CHI sessions (010815 & 011103)
  await page.goto('/search?marker=first-person');
  const aiChildCheckbox = page.getByLabel('Include AI-attributed child speech');
  await expect(aiChildCheckbox).not.toBeChecked();
  await expect(page.locator('.results-toolbar h2')).toHaveText('2 sessions');
  await expect(page.locator('.search-status')).toHaveText('1–2 of 2 sessions');
  await expect(page.locator('.ai-child-scope-panel')).toHaveCount(0);
  await expect(page.locator('.session-card h3 a')).toHaveText([
    'Blue locomotive and wooden bridge',
    'Cardboard observatory without audio',
  ]);
  await expect(page.locator('.results-list')).not.toContainText('normalize children');
  await saveOptionalScreenshot(page, testInfo, 't58-linguistics-off-light.png');
  await auditAllThemes(page, '/search?marker=first-person (off-by-default)');

  // 2. Toggle via keyboard Space -> URL updates, live region announces, separate counts & warnings appear
  await aiChildCheckbox.focus();
  await expect(aiChildCheckbox).toBeFocused();
  await page.keyboard.press('Space');
  await expect(aiChildCheckbox).toBeChecked();
  await expect(page).toHaveURL(/\/search\?marker=first-person&aiChild=1$/);

  const scopePanel = page.locator('.ai-child-scope-panel');
  await expect(scopePanel).toBeVisible();
  await expect(scopePanel).toContainText('Source child speech (CHI in archived research): 2 matching passages across 2 sessions');
  await expect(scopePanel).toContainText('AI-attributed child speech (Child · AI label in AI transcripts): 2 matching passages across 2 sessions');
  await expect(scopePanel).toContainText('never summed or merged, and never developmental scores');
  await expect(scopePanel).toContainText('me want');
  await expect(scopePanel).toContainText('I want');
  await expect(scopePanel).toContainText('2;01.03');

  await expect(page.locator('.results-toolbar h2')).toHaveText(
    'Source child speech: 2 sessions · AI-attributed child speech: 2 sessions',
  );
  await expect(page.locator('.search-status')).toContainText('Source child speech: 2 matching passages (2 sessions)');
  await expect(page.locator('.search-status')).toContainText('AI-attributed child speech: 2 matching passages (2 sessions)');
  await expect(page.locator('.session-card h3 a')).toHaveText([
    'Paper kite and cotton twine',
    'Blue locomotive and wooden bridge',
    'Paper pinwheel on the balcony',
    'Cardboard observatory without audio',
  ]);

  // 3. Browser Back / Forward / reload preserve URL and control state
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?marker=first-person$/);
  await expect(aiChildCheckbox).not.toBeChecked();
  await expect(page.locator('.results-toolbar h2')).toHaveText('2 sessions');
  await expect(page.locator('.ai-child-scope-panel')).toHaveCount(0);

  await page.goForward();
  await expect(page).toHaveURL(/\/search\?marker=first-person&aiChild=1$/);
  await expect(aiChildCheckbox).toBeChecked();
  await expect(scopePanel).toBeVisible();

  await page.reload();
  await expect(aiChildCheckbox).toBeChecked();
  await expect(scopePanel).toBeVisible();

  // 4. Every AI-attributed example names its transcript and generation, displays warnings, and links to ?transcript=<id>#p<N> with ?from=
  const kiteCard = page.locator('.session-card').filter({ hasText: 'Paper kite and cotton twine' });
  await expect(kiteCard).toContainText('AI-attributed child speech (Child · AI label)');
  await expect(kiteCard).toContainText('Collection AI draft (unreviewed) · generation v2 · primary transcript · v2-primary');
  await expect(kiteCard).toContainText('Passage 4 · Child · AI label · generation v2 · primary transcript · v2-primary');
  await expect(kiteCard).toContainText('me want');
  await expect(kiteCard).toContainText('2;01.03');

  const pinwheelCard = page.locator('.session-card').filter({ hasText: 'Paper pinwheel on the balcony' });
  await expect(pinwheelCard).toContainText('Passage 1 · Child · AI label · generation v2 · primary transcript · v2-primary');

  await scopePanel.scrollIntoViewIfNeeded();
  await saveOptionalScreenshot(page, testInfo, 't58-linguistics-on-light.png');

  // Deep-link from AI-attributed example to ?transcript=v2-primary&from=...#p4 and return via Back to results
  const kiteExampleLink = kiteCard.getByRole('link', { name: /Read in the transcript: passage 4, Paper kite and cotton twine \(v2-primary\)/i });
  const kiteHref = await kiteExampleLink.getAttribute('href');
  expect(kiteHref).toBeTruthy();
  const parsedKite = new URL(kiteHref!, 'http://localhost');
  expect(parsedKite.pathname).toBe('/sessions/010514-kite');
  expect(parsedKite.searchParams.get('transcript')).toBe('v2-primary');
  expect(parsedKite.searchParams.get('from')).toBe('/search?marker=first-person&aiChild=1');
  expect(parsedKite.hash).toBe('#p4');

  await kiteExampleLink.click();
  await expect(page).toHaveURL(/\/sessions\/010514-kite\?transcript=v2-primary&from=%2Fsearch%3Fmarker%3Dfirst-person%26aiChild%3D1#p4$/);
  await expect(page.locator('#p4')).toHaveClass(/\bis-linked\b/);
  await page.locator('nav[aria-label="In this session"]').getByRole('link', { name: 'Back to results' }).click();
  await expect(page).toHaveURL(/\/search\?marker=first-person&aiChild=1$/);
  await expect(aiChildCheckbox).toBeChecked();
  await expect(scopePanel).toBeVisible();

  // 5. List view preserves aiChild=1, separates counts, and keeps card attribution inside disclosures
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page).toHaveURL(/\/search\?marker=first-person&view=list&aiChild=1$/);
  await expect(scopePanel).toBeVisible();
  const kiteRow = page.locator('.session-list-row').filter({ hasText: 'Paper kite and cotton twine' });
  const kiteDisclosure = kiteRow.locator('details.compact-result-matches');
  await expect(kiteDisclosure).toContainText('Matching passages (AI-attributed child speech)');
  await kiteDisclosure.locator('summary').click();
  await expect(kiteDisclosure).toContainText('generation v2 · primary transcript · v2-primary');
  await expect(kiteDisclosure).toContainText('2;01.03');

  // Switch back to Details for theme + mobile reflow checks
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(page).toHaveURL(/\/search\?marker=first-person&aiChild=1$/);

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `Unexpected horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await setTheme(page, 'dark');
  await saveOptionalScreenshot(page, testInfo, 't58-linguistics-on-dark.png');
  await auditAllThemes(page, '/search?marker=first-person&aiChild=1');
});

test('opt-in AI-attributed child speech excludes non-Child AI speakers, keeps concordance counts separate, rejects invalid API flags, and passes axe', async ({ page, request, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1. Strict exclusion of Unknown speaker, Other speaker, and Father in widened mode
  await page.goto('/search?marker=question&widened=1&aiChild=1');
  await expect(page.locator('.ai-child-scope-panel')).toContainText('Source child speech (CHI in archived research): 1 matching passage across 1 session');
  await expect(page.locator('.ai-child-scope-panel')).toContainText('AI-attributed child speech (Child · AI label in AI transcripts): 0 matching passages across 0 sessions');
  await expect(page.locator('.session-card')).toHaveCount(1);
  await expect(page.locator('.session-card h3 a')).toHaveText(['Blue locomotive and wooden bridge']);

  await page.goto('/search?marker=first-person&widened=1&aiChild=1');
  const carouselCard = page.locator('.session-card').filter({ hasText: 'Tin carousel and painted horses' });
  await expect(carouselCard).toContainText('1 matching passage');
  await expect(carouselCard).toContainText('v2-evaluation');

  // 2. Concordance separates counts and never sums Source child speech + AI-attributed child speech
  await page.goto('/search?q=I&speaker=child&view=concordance');
  await expect(page.locator('.results-toolbar h2')).toHaveText('1 matching passage');
  await expect(page.locator('table.concordance-table tbody tr')).toHaveCount(1);

  await page.locator('details.linguistic-filters > summary').click();
  await page.getByLabel('Include AI-attributed child speech').click();
  await expect(page).toHaveURL(/\/search\?q=I&speaker=child&view=concordance&aiChild=1$/);
  await expect(page.locator('.results-toolbar h2')).toHaveText(
    'Source child speech: 1 matching passage · AI-attributed child speech: 2 matching passages',
  );
  await expect(page.locator('.results-toolbar h2')).not.toContainText('3 matching passages');
  await expect(page.locator('.search-status')).toContainText('Source child speech: 1 matching passage');
  await expect(page.locator('.search-status')).toContainText('AI-attributed child speech: 2 matching passages');
  await expect(page.locator('table.concordance-table caption')).toContainText('Source child speech 1 matching passage across 1 session; AI-attributed child speech 2 matching passages across 2 sessions');
  await expect(page.locator('.ai-child-scope-panel')).toContainText('me want');
  await expect(page.locator('.ai-child-scope-panel')).toContainText('2;01.03');
  await expect(page.locator('.concordance-ai-caution')).toHaveCount(2);
  await expect(page.locator('table.concordance-table tbody tr')).toHaveCount(3);
  await saveOptionalScreenshot(page, testInfo, 't58-concordance-on-light.png');

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await auditAllThemes(page, '/search?q=I&speaker=child&view=concordance&aiChild=1');

  // Markerless Details view disables the opt-in checkbox until a marker is selected
  await page.goto('/search');
  await page.locator('details.linguistic-filters > summary').click();
  await expect(page.getByLabel('Include AI-attributed child speech')).toBeDisabled();
  await page.goto('/search?aiChild=1');
  await expect(page.getByLabel('Include AI-attributed child speech')).not.toBeChecked();
  await expect(page.locator('.search-status')).toHaveText('1–7 of 7 sessions');

  // 3. API boundaries reject non-boolean aiChild flags
  const origin = new URL(baseURL!).origin;
  for (const endpoint of ['/api/search', '/api/concordance']) {
    const badRes = await request.post(endpoint, {
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      data: { query: 'I', speaker: 'child', aiChild: 'true' },
    });
    expect(badRes.status(), `Expected 400 for ${endpoint} with non-boolean aiChild`).toBe(400);
  }
});
