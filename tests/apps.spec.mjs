/*
 * Drives apps/esg-populate.html in a real browser with a made-up gateway and views.
 *
 *   npm install --no-save playwright && npx playwright install chromium     # once
 *   node --test tests/apps.spec.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';

const apps = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps');
const MARKED = `x'"><img src=x onerror="window.ran=1">`;
/* What the appliance's crawl tool answers for a site of two pages, and of one: its own output, captured. */
const CRAWLED = 'Crawled 2 page(s) starting from https://acme.test:\n\n# Home\nhttps://acme.test/\n\nHello\n\n---\n\n# Report\nhttps://acme.test/report\n\nScope 1\n\n---\n\nScope 2';
const CRAWLED_ONE = 'Crawled 1 page(s) starting from https://acme.test:\n\n# Home\nhttps://acme.test/\n\nHello';

/** Opens the page with `crawl` as the gateway's crawl and hands over what it asked for and posted. */
async function populate(crawl, check) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage(), posted = [], errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname, json = (body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      if (path === '/api/v1/apps-runtime/gateway.js') {
        return route.fulfill({ contentType: 'text/javascript', body: `window.asked = []; window.gateway = { fetch: { crawl: async (args) => { asked.push(args); ${crawl} } } };` });
      }
      if (path === '/api/v1/views/EsgCoverage/invoke') return json({ status: 'OK', data: [{ domain: MARKED, documents: 0, chunks: 12 }, { domain: 'plain.test' }] });
      if (path.startsWith('/api/v1/views/')) return json({ status: 'OK', data: [] });
      if (path.startsWith('/api/')) { posted.push([path, route.request().postDataJSON()]); return json({}); }
      return route.fulfill({ path: join(apps, path.slice(1)) });
    });
    await page.goto('http://esg.test/esg-populate.html');
    await page.waitForFunction(() => document.querySelectorAll('#coverage td').length);
    await check({ page, posted, go: async () => {
      await page.locator('#domains').fill('acme.test');
      await page.locator('#delay').fill('0');
      await page.locator('#go').click();
      await page.waitForFunction(() => /document\(s\) ingested, \d+ observation/.test(document.getElementById('log').textContent) && !document.getElementById('go').disabled);
      return page.evaluate(() => window.asked);
    } });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

test('the coverage table shows what it was given as text', () => populate('return "";', async ({ page }) => {
  assert.deepEqual(await page.locator('#coverage td').allTextContents(), [MARKED, '0', '12', 'plain.test', '', '']);
  assert.equal(await page.evaluate(() => window.ran), undefined);
}));

test('a domain is crawled through the gateway and its pages are ingested', () => populate(`return ${JSON.stringify(CRAWLED)};`, async ({ go, posted }) => {
  const [first] = await go();
  assert.equal(first.url, 'https://acme.test');
  assert.deepEqual(Object.keys(first).sort(), ['hint', 'max_pages', 'url']);
  assert.ok(posted.length > 0);
  assert.deepEqual([...new Set(posted.map(([path]) => path))], ['/api/v1/documents/url']);
  assert.deepEqual(posted.map(([, body]) => body.url).sort(), ['https://acme.test/', 'https://acme.test/report'], 'every page crawled, the first one too');
  assert.ok(posted.every(([, body]) => body.fromOrgDomain === 'acme.test'));
}));

test('a site of one page is ingested', () => populate(`return ${JSON.stringify(CRAWLED_ONE)};`, async ({ page, go, posted }) => {
  assert.equal((await go()).length, 1);
  assert.deepEqual(posted.map(([, body]) => body.url), ['https://acme.test/']);
  assert.doesNotMatch(await page.locator('#log').textContent(), /no page carried a url/);
}));

test('a crawl that fails says why', () => populate("throw new Error('tool crawl error: refused');", async ({ page, go }) => {
  assert.equal((await go()).length, 2, 'the domain, then www.');
  assert.match(await page.locator('#log').textContent(), /refused/);
}));
