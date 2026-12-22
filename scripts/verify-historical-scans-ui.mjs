import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';

// Browser-only fixtures. These identifiers, dates, and distributions are synthetic.
const base = process.env.QR_UI_TEST_URL || 'http://127.0.0.1:3164';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Use a local development server');
const browser = await chromium.launch({ headless: true, ...(process.env.QR_BROWSER_PATH ? { executablePath: process.env.QR_BROWSER_PATH } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));

const now = new Date();
const dateBefore = days => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
const older = dateBefore(45);
const newer = dateBefore(10);
const today = dateBefore(0);
const design = { foreground: '#020202', background: '#ffffff', gradient: 'none', gradientColor: '#286748', gradientRotation: 45, eyeColor: '#020202', dots: 'rounded', corners: 'rounded', eyes: 'square', logo: 'mastra', logoData: '', logoSize: 0.18, frame: 'none', frameColor: '#020202', caption: 'SCAN FOR YOUR FREE BOOK' };
const code = { id: '00000000-0000-4000-8000-000000000001', slug: 'fixture-cover', name: 'Agents in Production', codeKind: 'permanent_book_cover', book: 'Agents in Production', event: '', placement: 'Back of book', scans: 19, historicalScans: 17, legacyPrintedUrl: 'https://example.invalid/printed', destination: 'https://www.mastrabooks.dev/', createdAt: now.toISOString(), updatedAt: now.toISOString(), status: 'active', expiresAt: null, archivedAt: null, design, utm: { enabled: true, source: 'book', medium: 'qr', campaign: '', content: '' } };
const event = { ...code, id: '00000000-0000-4000-8000-000000000002', slug: 'fixture-event', codeKind: 'event', name: 'Example event QR', event: 'Example event', book: 'Both books', placement: 'Book table', scans: 1, historicalScans: 0, legacyPrintedUrl: '' };
const metric = (visits, requests = 0) => ({ requests, convertedVisits: visits, booksRequested: requests, booksShipped: 0, deliveredOrders: 0, needsAttention: 0 });

function cohort(url) {
  const kind = url.searchParams.get('kind');
  const id = url.searchParams.get('codeId');
  return [code, event].filter(item => (!kind || item.codeKind === kind) && (!id || item.id === id) && (!url.searchParams.has('event') || item.event === url.searchParams.get('event')));
}

const counts = (name, scans) => ({ name, scans });
await page.route('**/api/**', async route => {
  const url = new URL(route.request().url());
  const json = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  if (url.pathname === '/api/session') return json({ configured: true, mode: 'private', user: { id: 'fixture', email: 'Fixture' } });
  if (url.pathname === '/api/codes') return json({ codes: [code, event] });
  const selected = cohort(url);
  const days = Number(url.searchParams.get('days'));
  const coverSelected = selected.includes(code);
  if (url.pathname === '/api/analytics') {
    const imported = coverSelected && days >= 11 ? (days >= 46 ? 17 : 5) : 0;
    const eligible = selected.reduce((sum, item) => sum + item.scans - item.historicalScans, 0);
    const rows = selected.map(item => ({
      id: item.id, name: item.name,
      scans: item === code ? 2 + imported : 1,
      eligibleScans: item === code ? 2 : 1,
      historicalScans: item === code ? imported : 0,
    }));
    return json({
      totalScans: eligible + imported, eligibleScans: eligible, historicalScans: imported,
      historicalSources: imported ? [{ source: 'qr_code_generator_pro', name: 'QR Code Generator PRO', scans: imported, countryScans: imported, cityScans: imported, operatingSystemScans: imported, firstSourceDate: imported === 17 ? older : newer, lastSourceDate: newer }] : [],
      activeCodes: selected.length, countries: 1, periodDays: days,
      byDay: [...(imported === 17 ? [{ date: older, scans: 12, historicalScans: 12 }] : []), ...(imported ? [{ date: newer, scans: 5, historicalScans: 5 }] : []), { date: today, scans: eligible, historicalScans: 0 }],
      byCountry: imported ? [counts('Ireland', imported), counts('United States', eligible)] : [counts('United States', eligible)],
      byCity: [...(imported === 17 ? ['Auckland', 'Berlin', 'Dublin', 'Lisbon', 'Madrid', 'Oslo', 'Paris'].map((name, index) => counts(name, index === 0 ? 11 : 1)) : imported ? [counts('Dublin', imported)] : []), counts('Portland', eligible)],
      byDevice: [counts('Mobile', eligible)],
      byOperatingSystem: imported ? [counts('Android', imported - 1), counts('Unknown', 1)] : [],
      byEvent: rows.map((row, index) => ({ ...row, name: selected[index].event || 'No event label' })),
      byBook: rows.map((row, index) => ({ ...row, name: selected[index].book })),
      byCode: rows,
      recent: selected.map((item, index) => ({ id: `native-${index}`, codeName: item.name, codeId: item.id, scannedAt: now.toISOString(), country: 'US', region: '', city: 'Portland', device: 'Mobile', booksAttributionEligible: true })),
    });
  }
  if (url.pathname === '/api/fulfillment') {
    const converted = coverSelected ? 1 : 0;
    return json({ status: 'connected', report: { version: 1, preview: false, updatedAt: now.toISOString(), totals: metric(converted, converted), byCode: coverSelected ? [{ codeId: code.id, event: '', book: code.book, placement: code.placement, ...metric(1, 1) }] : [], byCountry: [], byCity: [], coverage: { trackedRequests: converted, untrackedDeliveryRequests: 0 } } });
  }
  errors.push(`Unexpected API request ${url.pathname}`);
  return route.abort();
});

const nav = name => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const metricValue = key => page.locator(`.kpis [data-metric=${key}] dd`);
const codeRow = () => page.locator('.codes-table tr').filter({ hasText: code.name });
const scanPlaces = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Where scans came from', exact: true }) });
const scanBreakdown = page.getByRole('group', { name: 'Break down scans by' });
const recent = page.locator('details.recent');

try {
  await page.goto(base);
  await expect(codeRow().locator('td[data-label=Scans]')).toHaveText('19');
  await expect(codeRow().getByText('17 imported scans', { exact: true })).toBeVisible();
  await nav('Results').click();
  await expect(metricValue('scans')).toHaveText('8');
  await expect(page.locator('[data-historical-summary]')).toContainText('17 imported scans all time');
  await expect(page.locator('[data-historical-summary]')).toContainText('QR Code Generator PRO');
  await expect(page.locator('[data-historical-summary]')).toContainText('independent breakdowns');
  await page.getByLabel('Analytics period').selectOption('90');
  await expect(metricValue('scans')).toHaveText('20');
  await expect(metricValue('conversion')).toHaveText('33.3%');
  await expect(page.locator('[data-historical-summary]')).not.toContainText('all time');
  await expect(page.locator('.by-table tr').filter({ hasText: code.name }).locator('td[data-label=Scans]')).toContainText('17 imported');
  await page.getByLabel('Filter analytics by code type').selectOption('permanent_book_cover');
  await expect(metricValue('scans')).toHaveText('19');
  await expect(metricValue('conversion')).toHaveText('50%');
  await page.getByLabel('Filter analytics by QR code').selectOption(code.id);
  await expect(page.getByRole('heading', { name: 'Scans per day' })).toBeVisible();
  await page.getByText('Daily counts', { exact: true }).click();
  const daily = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Scans per day' }) }).locator('table');
  await expect(daily.getByRole('columnheader', { name: 'Imported' })).toBeVisible();
  await expect(daily.getByRole('row').filter({ hasText: older }).locator('td').last()).toHaveText('12');
  await expect(scanPlaces.getByText('Ireland', { exact: true })).toBeVisible();
  await scanBreakdown.getByRole('button', { name: 'City', exact: true }).click();
  await scanPlaces.getByText('Show 2 more', { exact: true }).click();
  await expect(scanPlaces.getByText('Paris', { exact: true })).toBeVisible();
  await scanBreakdown.getByRole('button', { name: 'OS', exact: true }).click();
  await expect(scanPlaces.getByText('Android', { exact: true })).toBeVisible();
  await expect(scanPlaces.getByText('Unknown', { exact: true })).toBeVisible();
  await expect(scanPlaces.getByText(/17 of 17 imported scans/)).toBeVisible();
  await scanBreakdown.getByRole('button', { name: 'Device', exact: true }).click();
  await expect(scanPlaces.getByText('Mobile', { exact: true })).toBeVisible();
  await expect(scanPlaces.getByText('Android', { exact: true })).toHaveCount(0);
  await recent.locator('summary').click();
  await expect(recent.getByText(/Individual visits and their CSV export/)).toBeVisible();
  await expect(recent.locator('tbody tr')).toHaveCount(1);
  const downloadPromise = page.waitForEvent('download');
  await recent.getByRole('button', { name: 'Export CSV' }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  let csv = '';
  for await (const chunk of stream) csv += chunk.toString();
  assert.equal(csv.trim().split('\n').length, 2, 'Only genuine Studio visits should be exported');

  for (const width of [1440, 1100, 430, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.evaluate(phone => {
      const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
      const root = document.querySelector('main');
      const text = [...root.querySelectorAll('*')].filter(el => visible(el) && !el.closest('option,svg') && [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()));
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        tiny: text.filter(el => parseFloat(getComputedStyle(el).fontSize) < 12).map(el => el.textContent.trim()),
        smallControls: phone ? [...root.querySelectorAll('select,button,a,summary')].filter(visible).filter(el => !el.disabled && el.getBoundingClientRect().height < 44).map(el => el.getAttribute('aria-label') || el.textContent.trim()) : [],
      };
    }, width <= 760);
    assert.deepEqual(layout, { overflow: false, tiny: [], smallControls: [] }, `Readable historical results at ${width}px`);
  }
  await page.getByLabel('Filter analytics by code type').selectOption('event');
  await expect(metricValue('scans')).toHaveText('1');
  await expect(metricValue('conversion')).toHaveText('0%');
  await expect(page.locator('[data-historical-summary]')).toHaveCount(0);
  await scanBreakdown.getByRole('button', { name: 'OS', exact: true }).click();
  await expect(scanPlaces.getByText('Nothing recorded in this period.')).toBeVisible();
  await page.getByLabel('Filter analytics by code type').selectOption('permanent_book_cover');
  await page.getByLabel('Analytics period').selectOption('7');
  await expect(metricValue('scans')).toHaveText('2');
  await expect(metricValue('conversion')).toHaveText('50%');
  await expect(page.locator('[data-historical-summary]')).toContainText('17 imported scans all time');
  await expect(recent.locator('tbody tr')).toHaveCount(1);
  await nav('Codes').click();
  await expect(codeRow().getByText('17 imported scans')).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'No horizontal overflow on the Codes list at 320px');
  const codeDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const codeDownload = await codeDownloadPromise;
  const codeStream = await codeDownload.createReadStream();
  let codeCsv = '';
  for await (const chunk of codeStream) codeCsv += chunk.toString();
  assert.ok(codeCsv.includes('Imported scans'), 'The export reports imported scans separately');
  assert.match(codeCsv, /"19","17"/);
  assert.deepEqual(errors, []);
  console.log('PASS historical source totals, period and code-kind filtering, independent breakdowns, conversion cohort, genuine recent CSV rows and six responsive widths');
} finally {
  await context.close();
  await browser.close();
}
