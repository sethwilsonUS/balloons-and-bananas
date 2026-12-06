import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { setTheme, waitForThemeSettled } from './helpers/theme';

async function installClipboardMock(page: Page) {
  await page.addInitScript(() => {
    const win = window as unknown as { __copiedTexts?: string[]; __failClipboard?: boolean };
    win.__copiedTexts = [];
    win.__failClipboard = false;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (win.__failClipboard) {
            throw new Error('Clipboard permission denied');
          }
          win.__copiedTexts?.push(text);
        },
      },
    });
  });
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

function expectPrivateHeaders(response: APIResponse, label: string) {
  const headers = response.headers();
  expect(headers['cache-control'] || '', `${label}: Cache-Control no-store`).toMatch(/\bno-store\b/i);
  expect(headers['cdn-cache-control'] || '', `${label}: CDN-Cache-Control no-store`).toMatch(/\bno-store\b/i);
  expect(headers['vercel-cdn-cache-control'] || '', `${label}: Vercel-CDN-Cache-Control no-store`).toMatch(/\bno-store\b/i);
  expect(headers['x-robots-tag'] || '', `${label}: X-Robots-Tag noindex`).toMatch(/\bnoindex\b/i);
  expect(headers['referrer-policy'], `${label}: Referrer-Policy no-referrer`).toBe('no-referrer');
}

test('single-transcript sessions render no switcher while multi-transcript session opens on defaultTranscript and switches cleanly via keyboard with Back/Forward, citations, copy, find, and axe', async ({ page, request, baseURL }) => {
  await installClipboardMock(page);

  // 1. Single-transcript sessions show no switcher
  for (const singleSlug of ['010815', '020110-tb', '020604-local', '011103']) {
    await page.goto(`/sessions/${singleSlug}`);
    await expect(page.locator('#transcript-switcher')).toHaveCount(0);
  }

  // 2. Multi-transcript session 020912-pinwheel defaults to v2-primary on SSR and browser load
  const defaultSsr = await request.get('/sessions/020912-pinwheel');
  expect(defaultSsr.status()).toBe(200);
  expectPrivateHeaders(defaultSsr, '/sessions/020912-pinwheel');
  const defaultHtml = await defaultSsr.text();
  expect(defaultHtml).toContain('Watch the silver ribbon flutter beside the pinwheel!');
  expect(defaultHtml).toContain('020912-v2.txt');

  // Explicit ?transcript=v1 SSR renders v1 directly with private headers
  const v1Ssr = await request.get('/sessions/020912-pinwheel?transcript=v1');
  expect(v1Ssr.status()).toBe(200);
  expectPrivateHeaders(v1Ssr, '/sessions/020912-pinwheel?transcript=v1');
  const v1Html = await v1Ssr.text();
  expect(v1Html).toContain('A gentle breeze turns the bright pinwheel blades.');
  expect(v1Html).toContain('020912-v1.json');

  // Verify SSR DOM directly in a browser context with JavaScript disabled (default and ?transcript=v1)
  const noJsContext = await page.context().browser()!.newContext({ javaScriptEnabled: false });
  try {
    const noJsPage = await noJsContext.newPage();
    await noJsPage.goto(new URL('/sessions/020912-pinwheel', baseURL).toString());
    const noJsSwitcher = noJsPage.locator('#transcript-switcher');
    await expect(noJsSwitcher).toBeVisible();
    await expect(noJsSwitcher.getByRole('button', { name: /generation v2.*\(default\)/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(noJsSwitcher.getByRole('button', { name: /generation v1.*\(original\)/ })).toHaveAttribute('aria-pressed', 'false');
    await expect(noJsPage.locator('.transcript-line')).toHaveCount(3);
    await expect(noJsPage.locator('#p3')).toContainText('Watch the silver ribbon flutter beside the pinwheel!');
    await expect(noJsPage.locator('.catalog-record')).toContainText('Generation v2 · primary transcript · default');
    await expect(noJsPage.locator('.source-section .technical-notes')).toContainText('020912-v2.txt');

    await noJsPage.goto(new URL('/sessions/020912-pinwheel?transcript=v1', baseURL).toString());
    await expect(noJsSwitcher.getByRole('button', { name: /generation v1.*\(original\)/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(noJsSwitcher.getByRole('button', { name: /generation v2.*\(default\)/ })).toHaveAttribute('aria-pressed', 'false');
    await expect(noJsPage.locator('.transcript-line')).toHaveCount(2);
    await expect(noJsPage.locator('#p2')).toContainText('A gentle breeze turns the bright pinwheel blades.');
    await expect(noJsPage.locator('.catalog-record')).toContainText('Generation v1 · primary transcript · original');
    await expect(noJsPage.locator('.source-section .technical-notes')).toContainText('020912-v1.json');
  } finally {
    await noJsContext.close();
  }

  // Canonical slug redirect preserves both validated ?transcript= and ?from=
  const canonicalRes = await request.get('/sessions/020912-PINWHEEL?transcript=v1&from=%2Fsearch%3Fq%3Dpinwheel', {
    maxRedirects: 0,
  });
  expect([307, 308]).toContain(canonicalRes.status());
  expectPrivateHeaders(canonicalRes, 'canonical slug redirect with transcript');
  expect(canonicalRes.headers()['location']).toMatch(
    /\/sessions\/020912-pinwheel\?transcript=v1&from=%2Fsearch%3Fq%3Dpinwheel$/,
  );

  // Unknown ?transcript= returns HTTP 404 with private headers
  const badTxRes = await request.get('/sessions/020912-pinwheel?transcript=nonexistent-transcript');
  expect(badTxRes.status()).toBe(404);
  expectPrivateHeaders(badTxRes, 'unknown ?transcript=');

  // 3. Open 020912-pinwheel with ?from= so Back-to-results and browser Back are both exercised
  await page.goto('/sessions/020912-pinwheel?from=%2Fsearch%3Fq%3Dpinwheel');
  const switcher = page.locator('#transcript-switcher');
  await expect(switcher).toBeVisible();

  const v2Btn = switcher.getByRole('button', { name: /Collection AI draft · generation v2 · primary transcript \(default\)/ });
  const v1Btn = switcher.getByRole('button', { name: /Collection AI draft · generation v1 · primary transcript \(original\)/ });
  await expect(v2Btn).toHaveAttribute('aria-pressed', 'true');
  await expect(v1Btn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.transcript-line')).toHaveCount(3);
  await expect(page.locator('#transcript .transcript-provenance-badges')).toContainText('Local AI draft');
  await expect(page.locator('#transcript .transcript-provenance-badges')).toContainText('Generation v2 · primary transcript');
  await expect(page.locator('#transcript .transcript-provenance-badges').getByRole('link', { name: 'Unreviewed machine transcription' })).toBeVisible();

  // Native passage anchor href preserves validated ?from= while Copy link emits clean canonical URL
  const passage3Anchor = page.locator('#p3').getByRole('link', { name: 'Passage 3', exact: true });
  await expect(passage3Anchor).toHaveAttribute(
    'href',
    '?transcript=v2-primary&from=%2Fsearch%3Fq%3Dpinwheel#p3',
  );

  // Clicking a passage anchor on v2-primary qualifies the URL cleanly and preserves ?from=
  await passage3Anchor.click();
  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel\?from=%2Fsearch%3Fq%3Dpinwheel&transcript=v2-primary#p3$|\/sessions\/020912-pinwheel\?transcript=v2-primary&from=%2Fsearch%3Fq%3Dpinwheel#p3$/);
  await expect(page.locator('#p3')).toHaveClass(/\bis-linked\b/);

  // 4. Switch via keyboard (focus + Enter) to v1: updates URL, live announcement, provenance, sources, find, copy, and Cite this
  await v1Btn.focus();
  await expect(v1Btn).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel\?(?=.*transcript=v1)(?=.*from=%2Fsearch%3Fq%3Dpinwheel)/);
  expect(new URL(page.url()).hash).toBe('');
  await expect(v1Btn).toHaveAttribute('aria-pressed', 'true');
  await expect(v2Btn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.transcript-switch-status')).toHaveText(
    'Showing Collection AI draft, generation v1, primary transcript (original). 2 passages.',
  );
  await expect(page.locator('.transcript-line')).toHaveCount(2);
  await expect(page.locator('#p2')).toContainText('A gentle breeze turns the bright pinwheel blades.');
  await expect(page.locator('#transcript .transcript-provenance-badges')).toContainText('Generation v1 · primary transcript');
  await expect(page.locator('dl.catalog-record')).toContainText('Generation v1 · primary transcript · original · 2 transcripts');
  await expect(page.locator('.source-downloads')).toContainText('020912-v1.json');

  // Back to results still preserves ?from= after switching transcripts
  await expect(page.locator('nav[aria-label="In this session"]').getByRole('link', { name: 'Back to results' }))
    .toHaveAttribute('href', '/search?q=pinwheel');

  // Find within transcript operates on v1 ("gentle" matches 1 on v1, "brisk" matches 0 on v1)
  const findInput = page.getByLabel('Find within this transcript');
  await findInput.fill('gentle');
  await expect(page.locator('.transcript-line')).toHaveCount(1);
  await expect(page.locator('#p2')).toBeVisible();
  await findInput.fill('');
  await expect(page.locator('.transcript-line')).toHaveCount(2);

  // Copy link to passage 2 on v1 copies ?transcript=v1#p2
  await page.locator('#p2').getByRole('button', { name: 'Copy link to passage 2' }).click();
  await expect(page.locator('.transcript-copy-status')).toHaveText(
    'Copied link to passage 2 (collection AI draft (generation v1, primary)).',
  );
  expect(await page.evaluate(() => (window as unknown as { __copiedTexts: string[] }).__copiedTexts)).toEqual([
    `${baseURL}/sessions/020912-pinwheel?transcript=v1#p2`,
  ]);

  // Cite passage 2 on v1 includes v1 transcript in heading, Chicago, APA, and BibTeX
  const p2Cite = page.locator('#p2').getByRole('button', { name: 'Cite passage 2' });
  await p2Cite.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { level: 2, name: 'Cite session 020912-pinwheel, collection AI draft (generation v1, primary), passage 2' })).toBeVisible();
  const v1Chicago = await dialog.getByRole('tabpanel', { name: 'Chicago' }).locator('.cite-preview-text').innerText();
  expect(v1Chicago).toContain('Session 020912-pinwheel, collection AI draft (generation v1, primary), passage 2');
  expect(v1Chicago).toContain(`${baseURL}/sessions/020912-pinwheel?transcript=v1#p2`);
  await dialog.getByRole('tab', { name: 'BibTeX' }).click();
  const v1Bibtex = await dialog.getByRole('tabpanel', { name: 'BibTeX' }).locator('.cite-preview-code').innerText();
  expect(v1Bibtex).toContain('@misc{sethtapes_020912-pinwheel_v1_p2,');
  await page.keyboard.press('Escape');

  // 5. Browser Back restores v2-primary#p3 cleanly (preserving the live announcement), and Forward returns to v1
  await page.goBack();
  await expect(page).toHaveURL(/transcript=v2-primary.*#p3$/);
  await expect(v2Btn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transcript-switch-status')).toHaveText(
    'Showing Collection AI draft, generation v2, primary transcript (default). 3 passages.',
  );
  await expect(page.locator('.transcript-line')).toHaveCount(3);
  await expect(page.locator('#p3')).toHaveClass(/\bis-linked\b/);
  await expect(page.locator('.source-downloads')).toContainText('020912-v2.txt');

  await page.goForward();
  await expect(page).toHaveURL(/transcript=v1/);
  await expect(v1Btn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transcript-switch-status')).toHaveText(
    'Showing Collection AI draft, generation v1, primary transcript (original). 2 passages.',
  );
  await expect(page.locator('.transcript-line')).toHaveCount(2);

  // Print mode hides switcher and prints the currently selected transcript's citation
  await page.emulateMedia({ media: 'print' });
  await expect(switcher).toBeHidden();
  await expect(page.locator('.print-citation-section')).toContainText('generation v1, primary');
  await expect(page.locator('.print-citation-section')).toContainText(`${baseURL}/sessions/020912-pinwheel?transcript=v1`);
  await page.emulateMedia({ media: 'screen' });

  // 6. 320px and 390px reflow have zero horizontal overflow, and axe passes across all themes
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `Overflow at ${width}px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await auditAllThemes(page, '/sessions/020912-pinwheel with transcript switcher');
});

test('unqualified #pN, #t=, #access=, and legacy ?entry=&passage= links resolve against originalTranscript when defaultTranscript differs', async ({ page, request, baseURL }) => {
  // 1. Unqualified #p2 resolves against v1 (original), NOT v2-primary (default)
  await page.goto('/sessions/020912-pinwheel#p2');
  const switcher = page.locator('#transcript-switcher');
  await expect(switcher.getByRole('button', { name: /generation v1.*\(original\)/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transcript-line')).toHaveCount(2);
  await expect(page.locator('#p2')).toHaveClass(/\bis-linked\b/);
  await expect(page.locator('#p2')).toBeFocused();
  await expect(page.locator('#p2')).toContainText('A gentle breeze turns the bright pinwheel blades.');

  // Navigating to in-page section anchors from a pinned hash preserves the resolved transcript (v1)
  const momentsNavLink = page.locator('.session-sticky-nav').getByRole('link', { name: 'Moments' });
  await expect(momentsNavLink).toHaveAttribute('href', '/sessions/020912-pinwheel?transcript=v1#moments');
  await expect(page.locator('.catalog-record').getByRole('link', { name: 'Switch transcript' })).toHaveAttribute(
    'href',
    '/sessions/020912-pinwheel?transcript=v1#transcript-switcher',
  );
  await momentsNavLink.click();
  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel\?transcript=v1#moments$/);
  await expect(switcher.getByRole('button', { name: /generation v1.*\(original\)/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transcript-line')).toHaveCount(2);
  await page.goBack();
  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel#p2$/);
  await expect(switcher.getByRole('button', { name: /generation v1.*\(original\)/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#p2')).toHaveClass(/\bis-linked\b/);

  // 2. Unqualified #p3 resolves against v1 (2 passages), so #p3 is outside v1 (never silently landing on v2 passage 3!)
  await page.goto('about:blank');
  await page.goto('/sessions/020912-pinwheel#p3');
  await expect(switcher.getByRole('button', { name: /generation v1.*\(original\)/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transcript-line')).toHaveCount(2);
  await expect(page.locator('.transcript-live-status')).toContainText('Passage 3 is outside this transcript');

  // 3. Unqualified #t=0:06 resolves against v1 (original)
  await page.goto('about:blank');
  await page.goto('/sessions/020912-pinwheel#t=0:06');
  await expect(switcher.getByRole('button', { name: /generation v1.*\(original\)/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transcript-line')).toHaveCount(2);
  await expect(page.locator('#p2')).toHaveClass(/\bis-linked\b/);
  await expect(page.locator('#p2')).toContainText('A gentle breeze turns the bright pinwheel blades.');
  await expect(page.locator('.transcript-live-status')).toHaveText(
    'Showing passage 2, the transcript passage nearest 6 seconds. Timestamps are approximate.',
  );

  // 4. Compound obsolete #access=...&p2 strips #access= and pins to v1 #p2
  await page.goto('about:blank');
  await page.goto('/sessions/020912-pinwheel#access=obsolete-key&p2');
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#p2');
  await expect(switcher.getByRole('button', { name: /generation v1.*\(original\)/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#p2')).toHaveClass(/\bis-linked\b/);

  // 5. Unqualified section hash #transcript stays on defaultTranscript (v2-primary)
  await page.goto('about:blank');
  await page.goto('/sessions/020912-pinwheel#transcript');
  await expect(switcher.getByRole('button', { name: /generation v2.*\(default\)/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transcript-line')).toHaveCount(3);

  // 6. Legacy /?entry=fixture-020912-pinwheel&passage=2 permanently redirects to ?transcript=v1#p2
  const legacyPassageRes = await request.get('/?entry=fixture-020912-pinwheel&passage=2', { maxRedirects: 0 });
  expect(legacyPassageRes.status()).toBe(308);
  expectPrivateHeaders(legacyPassageRes, 'legacy multi-transcript passage redirect');
  const loc = new URL(legacyPassageRes.headers()['location']!, baseURL);
  expect(`${loc.pathname}${loc.search}${loc.hash}`).toBe('/sessions/020912-pinwheel?transcript=v1#p2');

  await page.goto('/?entry=fixture-020912-pinwheel&passage=2');
  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel\?transcript=v1#p2$/);
  await expect(page.locator('#p2')).toHaveClass(/\bis-linked\b/);
  await expect(page.locator('#p2')).toContainText('A gentle breeze turns the bright pinwheel blades.');

  // 7. Legacy /?entry=fixture-020912-pinwheel (without passage) lands on default v2-primary
  await page.goto('/?entry=fixture-020912-pinwheel');
  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel$/);
  await expect(switcher.getByRole('button', { name: /generation v2.*\(default\)/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transcript-line')).toHaveCount(3);

  // 8. Moment jump on v2-primary followed by switching to v1 does not apply stale focus/scroll to v1
  await page.locator('.moment-actions').first().getByRole('button', { name: /Read in the transcript/i }).click();
  await expect(page.locator('.transcript-live-status')).toContainText('Showing the transcript');
  await switcher.getByRole('button', { name: /generation v1.*\(original\)/ }).click();
  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel\?transcript=v1$/);
  await expect(page.locator('.transcript-line')).toHaveCount(2);
  await expect(page.locator('.transcript-line.is-linked')).toHaveCount(0);
  const focusedInLines = await page.evaluate(() => Boolean(document.activeElement?.closest('.transcript-lines')));
  expect(focusedInLines).toBe(false);
});
