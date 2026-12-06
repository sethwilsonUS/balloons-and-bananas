import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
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

test('full transcript renders without 100-passage cap, supports find-within-transcript, and uses content-visibility', async ({ page }) => {
  await page.goto('/sessions/010815');

  const lines = page.locator('.transcript-line');
  await expect(lines).toHaveCount(5);
  await expect(page.getByRole('button', { name: /Show \d+ more passages/i })).toHaveCount(0);

  // Every passage shows a visible number and #pN anchor
  for (let n = 1; n <= 5; n += 1) {
    const row = page.locator(`#p${n}`);
    await expect(row).toBeVisible();
    const anchor = row.getByRole('link', { name: `Passage ${n}`, exact: true });
    await expect(anchor).toBeVisible();
    await expect(anchor).toHaveAttribute('href', `?transcript=archived-research#p${n}`);
    await expect(anchor).toContainText(`#${n}`);
  }

  // content-visibility: auto is applied on transcript passages for long-session responsiveness
  const contentVisibility = await page.locator('#p1').evaluate(el => getComputedStyle(el).contentVisibility);
  expect(contentVisibility).toBe('auto');

  // Find-within-transcript filters and restores full transcript cleanly
  const findInput = page.getByLabel('Find within this transcript');
  await findInput.fill('lanterns');
  await expect(lines).toHaveCount(1);
  await expect(page.locator('#p5')).toBeVisible();
  await expect(page.getByText('1 matching passage')).toBeVisible();
  await findInput.fill('');
  await expect(lines).toHaveCount(5);
  await expect(page.getByText('5 transcript passages')).toBeVisible();
});

test('#pN anchors scroll, focus, highlight on load and hashchange, and Copy link to passage announces result and handles clipboard errors', async ({ page, baseURL }) => {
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

  await page.goto('/sessions/010815?from=%2Fsearch%3Fq%3Dlocomotive#p4');

  const passage4 = page.locator('#p4');
  await expect(passage4).toBeVisible();
  await expect(passage4).toHaveClass(/\bis-linked\b/);
  await expect(passage4).toBeFocused();
  await expect(page.locator('.transcript-live-status')).toContainText('Showing transcript passage 4');

  // Verify #p4 is not hidden underneath the sticky nav
  const clearance = await page.evaluate(() => {
    const nav = document.querySelector('.session-sticky-nav')?.getBoundingClientRect();
    const target = document.querySelector('#p4')?.getBoundingClientRect();
    return {
      navBottom: nav?.bottom ?? 0,
      targetTop: target?.top ?? 0,
    };
  });
  expect(clearance.targetTop).toBeGreaterThanOrEqual(clearance.navBottom - 1);

  // Hashchange via clicking another passage anchor moves highlight and focus
  await page.locator('#p2').getByRole('link', { name: 'Passage 2', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#p2');
  const passage2 = page.locator('#p2');
  await expect(passage2).toHaveClass(/\bis-linked\b/);
  await expect(passage2).toBeFocused();
  await expect(passage4).not.toHaveClass(/\bis-linked\b/);

  // Keyboard-activate "Copy link to passage 3" -> copies canonical URL without ?from= and announces via live region
  const copyP3 = page.getByRole('button', { name: 'Copy link to passage 3' });
  await copyP3.focus();
  await expect(copyP3).toBeFocused();
  await page.keyboard.press('Enter');

  const copied = await page.evaluate(() => (window as unknown as { __copiedTexts: string[] }).__copiedTexts);
  expect(copied).toEqual([`${baseURL}/sessions/010815?transcript=archived-research#p3`]);
  await expect(page.locator('.transcript-copy-status')).toHaveText('Copied link to passage 3.');
  await expect(page.getByRole('button', { name: 'Copied link to passage 3' })).toBeVisible();

  // Clipboard error degrades gracefully with manual copy input and live announcement
  await page.evaluate(() => {
    (window as unknown as { __failClipboard: boolean }).__failClipboard = true;
  });
  await page.getByRole('button', { name: 'Copy link to passage 5' }).click();
  await expect(page.locator('.transcript-copy-status')).toContainText('Could not copy automatically');
  const manualInput = page.getByRole('textbox', { name: 'Link to passage 5' });
  await expect(manualInput).toBeVisible();
  await expect(manualInput).toHaveValue(`${baseURL}/sessions/010815?transcript=archived-research#p5`);
  await page.locator('.passage-manual-copy').getByRole('button', { name: 'Close' }).click();
  await expect(manualInput).toHaveCount(0);

  // Out-of-range #p999 announces gracefully without throwing
  await page.evaluate(() => { window.location.hash = '#p999'; });
  await expect(page.locator('.transcript-live-status')).toContainText('Passage 999 is outside this transcript');
});

function trackSignedAudioRequests(page: Page) {
  const requests: string[] = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/assets/') && url.searchParams.has('json')) requests.push(url.pathname);
  });
  return requests;
}

test('#t= links only scroll to and highlight the nearest timestamped passage, never touching the player or fetching signed audio', async ({ page }) => {
  const signedAudioRequests = trackSignedAudioRequests(page);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  const audioEl = page.locator('.audio-panel audio');
  const seekSlider = page.getByRole('slider', { name: 'Playback position' });
  const liveStatus = page.locator('.transcript-live-status');
  const expectPlayerUntouched = async () => {
    await expect(seekSlider).toHaveAttribute('aria-valuetext', '0 seconds of 36 seconds');
    expect(await audioEl.evaluate(el => (el as HTMLAudioElement).paused)).toBe(true);
    expect(await audioEl.evaluate(el => (el as HTMLAudioElement).currentTime)).toBe(0);
    expect(await audioEl.evaluate(el => el.getAttribute('src'))).toBeNull();
    expect(signedAudioRequests).toEqual([]);
  };

  // #t=0:12 jumps to passage 3 (9..15s) with the same highlight/focus as #p3.
  await page.goto('/sessions/010815#t=0:12');
  const passage3 = page.locator('#p3');
  await expect(passage3).toHaveClass(/\bis-linked\b/);
  await expect(passage3).toBeFocused();
  await expect(liveStatus).toHaveText('Showing passage 3, the transcript passage nearest 12 seconds. Timestamps are approximate.');
  await expect(page.locator('.transcript-line.is-current, .transcript-line[aria-current]')).toHaveCount(0);
  await expectPlayerUntouched();

  // Hashchange to plain seconds #t=16 moves the highlight to passage 4 (15..22s) and still leaves the player alone.
  await page.evaluate(() => { window.location.hash = '#t=16'; });
  const passage4 = page.locator('#p4');
  await expect(passage4).toHaveClass(/\bis-linked\b/);
  await expect(passage4).toBeFocused();
  await expect(passage3).not.toHaveClass(/\bis-linked\b/);
  await expect(liveStatus).toHaveText('Showing passage 4, the transcript passage nearest 16 seconds. Timestamps are approximate.');
  await expectPlayerUntouched();

  // Values past the last timestamp (#t=754, #t=1:02:03) degrade to the nearest timestamped passage.
  for (const hash of ['#t=754', '#t=1:02:03']) {
    await page.goto(`/sessions/010815${hash}`);
    await expect(passage4).toHaveClass(/\bis-linked\b/);
    await expect(passage4).toBeFocused();
    await expect(liveStatus).toContainText('Showing passage 4, the transcript passage nearest');
    await expectPlayerUntouched();
  }

  // Invalid values load the page normally with nothing selected (fresh load, not a same-page hashchange).
  await page.goto('about:blank');
  await page.goto('/sessions/010815#t=abc');
  await expect(page.getByRole('heading', { level: 2, name: 'Transcript' })).toBeVisible();
  await expect(page.locator('.transcript-line.is-linked')).toHaveCount(0);
  await expect(liveStatus).toHaveText('');
  await expectPlayerUntouched();

  // Transcript-only session without timestamps or audio: shows the transcript from the start without errors.
  await page.goto('/sessions/011103#t=12:34');
  await expect(liveStatus).toHaveText('This transcript has no timestamps, so 12 minutes 34 seconds cannot be matched to a passage. Showing the transcript from the beginning.');
  await expect(page.locator('#p1')).toBeFocused();
  await expect(page.locator('.transcript-line.is-linked')).toHaveCount(0);
  expect(signedAudioRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('transcript timestamps are plain text, nothing in the transcript seeks or plays, and playback never highlights or scrolls the transcript', async ({ page }) => {
  const signedAudioRequests = trackSignedAudioRequests(page);
  await page.goto('/sessions/010815');
  const audioEl = page.locator('.audio-panel audio');
  const transcript = page.locator('#transcript');

  // Timestamps remain visible as non-interactive text; seek/play/follow controls are gone.
  await expect(page.locator('#p1 .transcript-timestamp')).toHaveText('0:00');
  await expect(page.locator('#p3 .transcript-timestamp')).toHaveText('0:09');
  await expect(page.locator('#p5 .transcript-timestamp')).toHaveCount(0);
  await expect(page.locator('.transcript-cue button, .transcript-cue .cue-button')).toHaveCount(0);
  await expect(page.locator('.transcript-cue a')).toHaveCount(5);
  await expect(transcript.getByRole('button', { name: /^Play|Pause audio|Current passage/ })).toHaveCount(0);
  await expect(transcript.getByRole('checkbox', { name: 'Follow playback' })).toHaveCount(0);
  await expect(page.locator('.transcript-playback-tools')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Listen from/ })).toHaveCount(0);

  // Clicking a timestamp and a moment's "Read in the transcript" never touches the player.
  await page.locator('#p3 .transcript-timestamp').click();
  await page.getByRole('button', { name: /Read in the transcript: Crossing the cardboard bridge/ }).click();
  await expect(page.locator('#p1')).toBeFocused();
  expect(await audioEl.evaluate(el => (el as HTMLAudioElement).paused)).toBe(true);
  expect(signedAudioRequests).toEqual([]);

  // Play from the player's own controls: the transcript does not move or highlight while audio
  // advances across the passage 1 -> 2 boundary (4s).
  await page.getByRole('button', { name: 'Play recording' }).click();
  await expect.poll(() => audioEl.evaluate(el => (el as HTMLAudioElement).paused)).toBe(false);
  expect(await audioEl.evaluate(el => (el as HTMLAudioElement).currentTime)).toBeLessThan(4);
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await expect.poll(() => audioEl.evaluate(el => (el as HTMLAudioElement).currentTime), { timeout: 10_000 }).toBeGreaterThan(4.5);
  await expect(page.locator('.transcript-line.is-current, .transcript-line[aria-current]')).toHaveCount(0);
  await expect(page.locator('.transcript-line.is-linked')).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(() => audioEl.evaluate(el => (el as HTMLAudioElement).paused)).toBe(true);

  await page.goto('/sessions/010815#t=0:12');
  await expect(page.locator('#p3')).toBeFocused();
  await auditAllThemes(page, 'session page after #t= jump');
});

test('previous and next session links step through canonical age order with session IDs and labelled ages', async ({ page }) => {
  // Canonical fixture order: 010514-kite (1;05.14 inferred) -> 010815 (1;08.15) -> 010922 (1;09.22) -> 020110-tb (2;01.10) -> 020604-local (2;06.04 inferred) -> 020912-pinwheel (2;09.12 inferred) -> 011103 (unaged)
  await page.goto('/sessions/010514-kite');
  const nav0 = page.getByRole('navigation', { name: 'Adjacent sessions in age order' });
  await expect(nav0.locator('.session-step-prev')).toHaveCount(0);
  await expect(nav0.locator('.session-step-next')).toHaveAttribute('href', '/sessions/010815');

  await page.goto('/sessions/010815');
  const nav1 = page.getByRole('navigation', { name: 'Adjacent sessions in age order' });
  await expect(nav1.locator('.session-step-prev')).toHaveAttribute('href', '/sessions/010514-kite');
  const next1 = nav1.locator('.session-step-next');
  await expect(next1).toHaveAttribute('href', '/sessions/010922');
  await expect(next1).toContainText('010922');
  await expect(next1).toContainText('1 year, 9 months, 22 days (1;09.22)');

  await next1.click();
  await expect(page).toHaveURL(/\/sessions\/010922$/);
  await expect(page.locator('.session-step-next')).toHaveAttribute('href', '/sessions/020110-tb');
  await page.locator('.session-step-next').click();
  await expect(page).toHaveURL(/\/sessions\/020110-tb$/);
  const nav2 = page.getByRole('navigation', { name: 'Adjacent sessions in age order' });
  const prev2 = nav2.locator('.session-step-prev');
  const next2 = nav2.locator('.session-step-next');
  await expect(prev2).toHaveAttribute('href', '/sessions/010922');
  await expect(prev2).toContainText('010922');
  await expect(prev2).toContainText('1 year, 9 months, 22 days (1;09.22)');
  await expect(next2).toHaveAttribute('href', '/sessions/020604-local');
  await expect(next2).toContainText('020604-local');
  await expect(next2).toContainText('2 years, 6 months, 4 days');
  await expect(next2).toContainText('2;06.04');
  await expect(next2.locator('em')).toHaveText('inferred from filename');

  // Sticky nav also includes Previous / Next links with session ID and labelled age.
  const stickyNav = page.getByRole('navigation', { name: 'In this session' });
  await expect(stickyNav.getByRole('link', { name: /Previous session: 010922, 1 year, 9 months, 22 days \(1;09\.22\)/ })).toHaveAttribute('href', '/sessions/010922');
  await expect(stickyNav.getByRole('link', { name: /Next session: 020604-local, 2 years, 6 months, 4 days \(2;06\.04, inferred from filename\)/ })).toHaveAttribute('href', '/sessions/020604-local');

  // Verify zero nested links anywhere on the page
  expect(await page.evaluate(() => document.querySelectorAll('a a, button a, a button').length)).toBe(0);

  await next2.click();
  await expect(page).toHaveURL(/\/sessions\/020604-local$/);
  const nav3 = page.getByRole('navigation', { name: 'Adjacent sessions in age order' });
  await expect(nav3.locator('.session-step-prev')).toHaveAttribute('href', '/sessions/020110-tb');
  const next3 = nav3.locator('.session-step-next');
  await expect(next3).toHaveAttribute('href', '/sessions/020912-pinwheel');
  await expect(next3).toContainText('020912-pinwheel');

  await next3.click();
  await expect(page).toHaveURL(/\/sessions\/020912-pinwheel$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Paper pinwheel on the balcony' })).toBeVisible();
  await expect(page.locator('#transcript')).toContainText('silver ribbon flutter beside the pinwheel');
  const nav4 = page.getByRole('navigation', { name: 'Adjacent sessions in age order' });
  await expect(nav4.locator('.session-step-prev')).toHaveAttribute('href', '/sessions/020604-local');
  const next4 = nav4.locator('.session-step-next');
  await expect(next4).toHaveAttribute('href', '/sessions/011103');
  await expect(next4).toContainText('011103');
  await expect(next4).toContainText('age not recorded');

  await next4.click();
  await expect(page).toHaveURL(/\/sessions\/011103$/);
  const nav5 = page.getByRole('navigation', { name: 'Adjacent sessions in age order' });
  const prev5 = nav5.locator('.session-step-prev');
  await expect(prev5).toHaveAttribute('href', '/sessions/020912-pinwheel');
  await expect(prev5).toContainText('020912-pinwheel');
  await expect(prev5.locator('em')).toHaveText('inferred from filename');
  await expect(nav5.locator('.session-step-next')).toHaveCount(0);
});

test('sticky In this session nav keeps targets uncovered, resolves safe Back to results URLs, respects reduced motion, reflows at 320px, and passes axe across themes', async ({ page, request, baseURL }) => {
  // Direct visit defaults Back to results to /sessions
  await page.goto('/sessions/010815');
  const stickyNav = page.getByRole('navigation', { name: 'In this session' });
  await expect(stickyNav).toBeVisible();

  const navLinks = stickyNav.locator('a');
  await expect(navLinks).toHaveCount(6);
  await expect(stickyNav.getByRole('link', { name: 'Guide' })).toHaveAttribute('href', '#guide');
  await expect(stickyNav.getByRole('link', { name: 'Moments' })).toHaveAttribute('href', '#moments');
  await expect(stickyNav.getByRole('link', { name: 'Transcript' })).toHaveAttribute('href', '#transcript');
  await expect(stickyNav.getByRole('link', { name: /Previous session: 010514-kite, 1 year, 5 months, 14 days \(1;05\.14, inferred from filename\)/ })).toHaveAttribute('href', '/sessions/010514-kite');
  await expect(stickyNav.getByRole('link', { name: /Next session: 010922, 1 year, 9 months, 22 days \(1;09\.22\)/ })).toHaveAttribute('href', '/sessions/010922');
  await expect(stickyNav.getByRole('link', { name: 'Back to results' })).toHaveAttribute('href', '/sessions');

  // Clicking sticky nav jump links lands below the sticky nav bar without occlusion
  for (const [label, selector] of [
    ['Transcript', '#transcript'],
    ['Moments', '#moments'],
    ['Guide', '#guide'],
  ] as const) {
    await stickyNav.getByRole('link', { name: label }).click();
    const geometry = await page.evaluate(sel => {
      const nav = document.querySelector('.session-sticky-nav')!.getBoundingClientRect();
      const target = document.querySelector(sel)!.getBoundingClientRect();
      return { navTop: nav.top, navBottom: nav.bottom, targetTop: target.top };
    }, selector);
    expect(geometry.targetTop, `${label} (${selector}) should not be covered by sticky nav`).toBeGreaterThanOrEqual(
      geometry.navBottom - 1,
    );
  }

  // Same-origin referring search URL via ?from= and via HTTP Referer header
  await page.goto('/sessions/010815?from=%2Fsearch%3Fq%3Dlocomotive%26sort%3Drelevance');
  await expect(page.getByRole('navigation', { name: 'In this session' }).getByRole('link', { name: 'Back to results' }))
    .toHaveAttribute('href', '/search?q=locomotive&sort=relevance');

  // External ?from= is rejected and falls back to /sessions
  await page.goto('/sessions/010815?from=https%3A%2F%2Fevil.example%2Fsearch%3Fq%3Dbad');
  await expect(page.getByRole('navigation', { name: 'In this session' }).getByRole('link', { name: 'Back to results' }))
    .toHaveAttribute('href', '/sessions');

  // Same-origin HTTP Referer header resolves cleanly in SSR HTML
  const refRes = await request.get('/sessions/010815', {
    headers: { Referer: `${baseURL}/search?q=bridge` },
  });
  expect(refRes.status()).toBe(200);
  expect(await refRes.text()).toContain('href="/search?q=bridge"');

  // Canonical casing redirect preserves a validated ?from= return destination and drops invalid ones
  const canonicalFromRes = await request.get('/sessions/020110-TB?from=%2Fsearch%3Fq%3Dbridge', {
    maxRedirects: 0,
  });
  expect([307, 308]).toContain(canonicalFromRes.status());
  expect(canonicalFromRes.headers()['location']).toMatch(/\/sessions\/020110-tb\?from=%2Fsearch%3Fq%3Dbridge$/);

  const canonicalBadFromRes = await request.get('/sessions/020110-TB?from=https%3A%2F%2Fevil.example%2Fsearch', {
    maxRedirects: 0,
  });
  expect([307, 308]).toContain(canonicalBadFromRes.status());
  expect(canonicalBadFromRes.headers()['location']).toMatch(/\/sessions\/020110-tb$/);

  // No query or archive text stored in localStorage / sessionStorage
  const storageDump = await page.evaluate(() => ({
    local: Object.entries(window.localStorage),
    session: Object.entries(window.sessionStorage),
  }));
  const serializedStorage = JSON.stringify(storageDump).toLowerCase();
  expect(serializedStorage).not.toContain('locomotive');
  expect(serializedStorage).not.toContain('wooden bridge');
  expect(storageDump.session).toEqual([]);

  // Respects prefers-reduced-motion
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const stepTransition = await page.locator('.session-step-next').evaluate(el => getComputedStyle(el).transitionDuration);
  const copyTransition = await page.locator('.passage-copy-button').first().evaluate(el => getComputedStyle(el).transitionDuration);
  expect(stepTransition).toBe('0s');
  expect(copyTransition).toBe('0s');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // 320px narrow mobile reflow has zero horizontal overflow
  await page.setViewportSize({ width: 320, height: 800 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });

  // Zero serious/critical axe violations across all themes
  await auditAllThemes(page, '/sessions/010815 reading features');
});
