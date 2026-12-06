import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { setTheme, waitForThemeSettled } from './helpers/theme';

const SCREENSHOT_DIR = '/Users/sethwilson/.gemini/antigravity/brain/e4caf0fb-f741-4a40-94a3-7dcbe1d145a5/screenshots';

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

function saveScreenshotPath(filename: string): string {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  return path.join(SCREENSHOT_DIR, filename);
}

test('inside and outside measured age range disclosures, comparison model agreement, base-model caveat, and AI speaker labels render accurately and pass axe', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1. Inside measured age range + comparison + model agreement (010514-kite)
  await page.goto('/sessions/010514-kite');
  await expect(page.getByRole('heading', { level: 1, name: 'Paper kite and cotton twine' })).toBeVisible();

  const disclosure = page.locator('.v2-disclosure-panel');
  await expect(disclosure).toBeVisible();
  await expect(disclosure).toContainText('Collection AI draft · generation v2 · primary transcript');
  await expect(disclosure).toContainText('openai/whisper-large-v3 @ synthetic-rev-001 (fine-tuned model, adapter synthetic-lora-v2)');
  await expect(disclosure).toContainText('Inside measured age range (1;03.27–2;01.03); unreviewed evaluated AI.');
  await expect(disclosure).toContainText('14.2% (95% CI 11.8%–16.9%)');
  await expect(disclosure).toContainText('7.5% (95% CI 6.1%–9.2%)');
  await expect(disclosure).toContainText('96.4% (95% CI 94.8%–97.9%)');
  await expect(disclosure).toContainText('95.8% (95% CI 93.9%–97.4%)');
  await expect(disclosure).toContainText('88.1% (95% CI 85.4%–90.6%)');
  await expect(disclosure).toContainText('Model agreement');
  await expect(disclosure).toContainText('84.0%');
  await expect(disclosure).toContainText('never evidence of accuracy');
  await expect(disclosure).not.toContainText('accuracy not measured at this age');

  // Verify no duplicated "Inside measured age range (1;03.27–2;01.03)" prefix
  const leadText = await disclosure.locator('.v2-disclosure-lead').innerText();
  expect(leadText).toBe('Inside measured age range (1;03.27–2;01.03); unreviewed evaluated AI.');

  // ADR 0004: never claim reviewed, verified, or research-grade on AI transcripts
  const transcriptText = await page.locator('#transcript').innerText();
  expect(transcriptText.toLowerCase()).not.toContain('research-grade');
  expect(transcriptText.toLowerCase()).not.toContain('verified');
  expect(transcriptText.toLowerCase().replaceAll('unreviewed', '')).not.toMatch(/\breviewed\b/);

  // AI speaker labels use structurally distinct dedicated chips (not source inline bold colon spans)
  await expect(page.locator('#p1 .transcript-speaker-ai')).toContainText('Child · AI label');
  await expect(page.locator('#p2 .transcript-speaker-ai')).toContainText('Father · AI label');
  await expect(page.locator('#p3 .transcript-speaker-ai')).toContainText('Unknown speaker');
  await expect(page.locator('#p3 .transcript-speaker-ai')).toContainText('attribution abstention');
  await expect(page.locator('#transcript .transcript-text .speaker')).toHaveCount(0);

  await setTheme(page, 'light');
  await disclosure.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: saveScreenshotPath('v2-inside-age-disclosure-light.png'),
    fullPage: false,
  });

  // Switch to comparison transcript (base model -> ADR 0008 caveat + model agreement)
  await disclosure.getByRole('button', { name: 'Inspect comparison transcript (v2-comparison)' }).click();
  await expect(page).toHaveURL(/transcript=v2-comparison$/);
  await expect(disclosure).toContainText('Collection AI draft · generation v2 · comparison transcript');
  await expect(disclosure).toContainText('openai/whisper-large-v3 @ synthetic-rev-001 (base model)');
  await expect(disclosure).toContainText('cannot emit unintelligible-speech markers (xxx)');
  await expect(disclosure).toContainText('absence of xxx never implies');
  await expect(disclosure).toContainText('Model agreement');
  await expect(disclosure).toContainText('84.0%');
  await auditAllThemes(page, '/sessions/010514-kite (v2 primary + comparison)');

  // 2. Outside measured age range + base-model caveat (020912-pinwheel)
  await page.goto('/sessions/020912-pinwheel');
  const pinwheelDisclosure = page.locator('.v2-disclosure-panel');
  await expect(pinwheelDisclosure).toBeVisible();
  await expect(pinwheelDisclosure).toContainText('accuracy not measured at this age');
  await expect(pinwheelDisclosure).toContainText('1;03.27–2;01.03');
  await expect(pinwheelDisclosure).toContainText('absence of xxx never implies');
  await expect(pinwheelDisclosure).not.toContainText('95% CI');

  // Mobile 390x844 overflow + screenshot check
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(mobileOverflow).toBeLessThanOrEqual(0);
  await pinwheelDisclosure.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: saveScreenshotPath('v2-outside-age-mobile.png'),
    fullPage: false,
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await auditAllThemes(page, '/sessions/020912-pinwheel (outside measured age range)');
});

test('locked-test evaluation transcript surfaces as a secondary exhibit beside archived research, never default, and Concordance distinguishes AI labels', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1. Session opens on archived-research by default (never evaluation)
  await page.goto('/sessions/010922');
  await expect(page.getByRole('heading', { level: 1, name: 'Tin carousel and painted horses' })).toBeVisible();

  const switcher = page.locator('#transcript-switcher');
  await expect(switcher.getByRole('button', { name: 'Archived research transcript · source transcript (default, original)' })).toHaveAttribute('aria-pressed', 'true');
  await expect(switcher.getByRole('button', { name: 'Collection AI draft · generation v2 · evaluation transcript (exhibit · never default)' })).toHaveAttribute('aria-pressed', 'false');

  // Archived research uses inline source speaker label, zero v2 disclosure box, and shows exhibit callout
  await expect(page.locator('#p1 .transcript-text .speaker')).toContainText('Child (CHI, target child):');
  await expect(page.locator('.v2-disclosure-panel')).toHaveCount(0);
  const exhibitCallout = page.locator('.v2-exhibit-callout');
  await expect(exhibitCallout).toBeVisible();
  await expect(exhibitCallout).toContainText('Evaluation exhibit available (never default):');

  // Switch via the exhibit callout button to ?transcript=v2-evaluation
  await exhibitCallout.getByRole('button', { name: 'Inspect evaluation exhibit (v2-evaluation)' }).click();
  await expect(page).toHaveURL(/transcript=v2-evaluation/);
  await expect(switcher.getByRole('button', { name: /evaluation transcript/i })).toHaveAttribute('aria-pressed', 'true');

  const evalBanner = page.locator('.v2-evaluation-banner');
  await expect(evalBanner).toBeVisible();
  await expect(evalBanner).toContainText('Evaluation exhibit (locked test set, never default):');

  const evalDisclosure = page.locator('.v2-disclosure-panel');
  await expect(evalDisclosure).toBeVisible();
  await expect(evalDisclosure).toContainText('Collection AI draft · generation v2 · evaluation transcript');
  await expect(evalDisclosure).toContainText('14.2% (95% CI 11.8%–16.9%)');
  await expect(evalDisclosure).toContainText('96.4% (95% CI 94.8%–97.9%)');

  // All 4 AI speaker labels are structurally rendered
  await expect(page.locator('#p1 .transcript-speaker-ai')).toContainText('Child · AI label');
  await expect(page.locator('#p2 .transcript-speaker-ai')).toContainText('Father · AI label');
  await expect(page.locator('#p3 .transcript-speaker-ai')).toContainText('Other speaker · AI label');
  await expect(page.locator('#p4 .transcript-speaker-ai')).toContainText('Unknown speaker');

  await setTheme(page, 'dark');
  await evalBanner.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: saveScreenshotPath('v2-evaluation-exhibit-dark.png'),
    fullPage: false,
  });
  await auditAllThemes(page, '/sessions/010922?transcript=v2-evaluation');

  // 2. Concordance keeps AI speaker labels distinct from source speaker labels
  await page.goto('/search?q=kite&view=concordance&speaker=any');
  await expect(page.locator('.concordance-speaker-cell .speaker-ai-tag').first()).toContainText('AI label');
});

test('/about explains v1 and v2 generations, quality gates, measured age range, comparison transcripts, model agreement, and ADR 0007 cloud staging', async ({ page }) => {
  await page.goto('/about#generations-and-evaluation');
  const section = page.locator('section[aria-labelledby="generations-and-evaluation"]');
  await expect(section).toBeVisible();
  await expect(section).toContainText('generated locally');
  await expect(section).toContainText('Google Colab GPUs');
  await expect(section).toContainText('Google Drive staging copy');
  await expect(section).toContainText('1;03.27–2;01.03');
  await expect(section).toContainText('never evidence of accuracy');
  await expect(section).toContainText('Evaluation exhibits');
});
