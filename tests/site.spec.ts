import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
const baseURL = `http://127.0.0.1:${Number(process.env.TEST_PORT || '4321')}`;
const routes = ['/', '/how-it-works', '/enterprise', '/government', '/technology', '/about', '/request-briefing', '/privacy-policy'];

for (const width of [1440, 768, 390, 320]) {
  test(`all pages render without overflow or browser errors at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    for (const route of routes) {
      const response = await page.goto(route);
      expect(response?.status()).toBe(200);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('h1')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), route).toBeTruthy();
    }
    expect(errors).toEqual([]);
  });
}

for (const route of routes) {
  test(`accessibility: ${route}`, async ({ page }) => {
    await page.goto(route);
    const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(scan.violations).toEqual([]);
  });
}

test('all internal links and fragment targets resolve', async ({ page, request }) => {
  const links = new Set<string>();
  for (const route of routes) {
    await page.goto(route);
    for (const href of await page.locator('a[href]').evaluateAll(nodes => nodes.map(n => n.getAttribute('href')!))) {
      links.add(new URL(href, baseURL + route).href);
    }
  }
  for (const href of links) {
    const url = new URL(href);
    if (url.origin !== baseURL) continue;
    const response = await request.get(url.pathname + url.search);
    expect(response.status(), href).toBe(200);
    if (url.hash) {
      await page.goto(url.pathname + url.search + url.hash);
      await expect(page.locator(`[id="${url.hash.slice(1)}"]`)).toHaveCount(1);
    }
  }
});

test('walkthrough deep links and application policy controls work', async ({ page }) => {
  await page.goto('/how-it-works#distribute');
  await expect(page.locator('#separate')).toBeVisible();
  await expect(page.locator('#fragment')).toBeHidden();
  for (const id of ['fragment', 'encrypt', 'separate', 'reconstruct']) {
    await page.locator(`[data-step="${id}"]`).click();
    await expect(page.locator(`#${id}`)).toBeVisible();
    await expect(page.locator(`[data-step="${id}"]`)).toHaveAttribute('aria-current', 'step');
  }
  await page.getByRole('button', { name: 'Unapproved app', exact: true }).click();
  await expect(page.locator('#access-title')).toHaveText('File access denied');
  await expect(page.locator('#policy-result')).toHaveText('BLOCKED');
  await page.getByRole('button', { name: 'Authorized app', exact: true }).click();
  await expect(page.locator('#access-title')).toHaveText('Controlled file access');
});

test('mobile navigation opens, supports Escape and follows links', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const toggle = page.getByRole('button', { name: 'Open navigation' });
  await toggle.click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
  await toggle.click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Technology', exact: true }).click();
  await expect(page).toHaveURL(/\/technology$/);
  await expect(page.locator('h1')).toContainText('Look inside');
});

test('briefing form validates required fields and reports preview mode', async ({ page }) => {
  await page.goto('/request-briefing');
  const submit = page.getByRole('button', { name: 'Request a briefing' });
  await submit.click();
  await expect(page.getByLabel('Full name')).toBeFocused();
  await page.getByLabel('Full name').fill('Test Evaluator');
  await page.getByLabel('Work email').fill('test@example.com');
  await page.getByLabel('Organization').fill('Local test organization');
  await page.getByLabel('How can we help?').fill('Automated local evaluation request.');
  await submit.click();
  await expect(page.getByRole('status')).toContainText('no request was sent');
  await expect(page.getByRole('status')).toBeFocused();
});

test('briefing phone formats North American numbers on blur and preserves other formats', async ({ page }) => {
  await page.goto('/request-briefing');
  const phone = page.getByLabel('Phone number');
  for (const [input, expected] of [
    ['7035550123', '(703) 555-0123'],
    ['+17035550123', '+1 (703) 555-0123'],
    ['+44 20 7946 0958', '+44 20 7946 0958'],
    ['020 7946 0958', '020 7946 0958'],
    ['7035550123 ext. 42', '7035550123 ext. 42'],
  ]) {
    await phone.fill(input);
    await phone.press('Tab');
    await expect(phone).toHaveValue(expected);
  }
});

test('briefing POST rejects invalid data and cross-origin requests', async ({ request }) => {
  const invalid = await request.post('/request-briefing', {
    form: { email: 'bad', fullName: 'Test' },
    headers: { Accept: 'application/json', Origin: baseURL },
  });
  expect(invalid.status()).toBe(400);
  const foreign = await request.post('/request-briefing', {
    form: { fullName: 'Test' },
    headers: { Origin: 'https://different.example' },
  });
  expect(foreign.status()).toBe(403);
});

test('keyboard skip link and reduced motion work', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.goto('/technology#network');
  expect(await page.locator('#network .flow-line').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
});

test('custom 404 provides a route home', async ({ page }) => {
  const response = await page.goto('/missing-page');
  expect(response?.status()).toBe(404);
  await expect(page.locator('h1')).toContainText('off the map');
  await page.getByRole('link', { name: 'Return home' }).click();
  await expect(page).toHaveURL('/');
});

test('capture desktop and mobile pages for visual review', async ({ page }) => {
  await mkdir('docs/screenshots', { recursive: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const route of routes.filter(route => route !== '/request-briefing' && route !== '/privacy-policy')) {
      await page.goto(route);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `docs/screenshots/${route === '/' ? 'home' : route.slice(1)}-${width}.png`, fullPage: true, animations: 'disabled' });
      if (route === '/') await page.screenshot({ path: `docs/screenshots/home-${width === 1440 ? 'desktop' : 'mobile'}-fold.png`, animations: 'disabled' });
      if (route === '/enterprise' && width === 1440) await page.locator('.threat-map').screenshot({ path: 'docs/screenshots/exposure-architecture.png', animations: 'disabled' });
      if (route === '/technology') {
        await page.locator('.network-visual').screenshot({ path: `docs/screenshots/network-paths-${width}.png`, animations: 'disabled' });
        await page.locator('.attacker-diagram').screenshot({ path: `docs/screenshots/attacker-path-${width}.png`, animations: 'disabled' });
      }
    }
  }
});

test('capture briefing page on desktop, tablet and mobile', async ({ page }) => {
  await mkdir('docs/screenshots', { recursive: true });
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/request-briefing');
    await page.evaluate(() => document.fonts.ready);
    const intro = await page.locator('.briefing-intro').boundingBox();
    const form = await page.locator('.form-card').boundingBox();
    expect(intro).not.toBeNull();
    expect(form).not.toBeNull();
    if (width === 1440) expect(form!.x).toBeGreaterThan(intro!.x + intro!.width);
    else expect(form!.y).toBeGreaterThan(intro!.y + intro!.height);
    const quote = (await page.locator('.briefing-quote').boundingBox())!;
    for (const selector of ['.briefing-intro .hero-lead', '.briefing-close']) {
      const paragraph = (await page.locator(selector).boundingBox())!;
      expect(paragraph.x).toBeCloseTo(quote.x);
      expect(paragraph.x + paragraph.width).toBeCloseTo(quote.x + quote.width);
    }
    await page.screenshot({ path: `docs/screenshots/request-briefing-${width}.png`, fullPage: true, animations: 'disabled' });
  }
});

test('briefing form remains usable without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(baseURL + '/request-briefing');
  await page.getByLabel('Full name').fill('NoScript Evaluator');
  await page.getByLabel('Work email').fill('noscript@example.com');
  await page.getByLabel('Organization').fill('Local evaluation');
  await page.getByLabel('Phone number').fill('7035550123');
  await page.getByRole('button', { name: 'Request a briefing' }).click();
  await expect(page.getByRole('status')).toContainText('no request was sent');
  await expect(page.getByLabel('Full name')).toHaveValue('NoScript Evaluator');
  await expect(page.getByLabel('Phone number')).toHaveValue('(703) 555-0123');
  await context.close();
});

test('briefing form explains a server failure and preserves entries', async ({ page }) => {
  await page.goto('/request-briefing');
  await page.route('**/request-briefing', route => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ state: 'error', message: 'We could not confirm that your request was sent. Please try again later.' }),
  }));
  await page.getByLabel('Full name').fill('Failure Evaluator');
  await page.getByLabel('Work email').fill('test@example.com');
  await page.getByLabel('Organization').fill('Local evaluation');
  const submit = page.getByRole('button', { name: 'Request a briefing' });
  await submit.click();
  await expect(page.getByRole('status')).toContainText('could not confirm');
  await expect(submit).toBeEnabled();
  await expect(page.getByLabel('Full name')).toHaveValue('Failure Evaluator');
});

test('technical qualifications remain accessible by keyboard on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/technology#attacker-path');
  const driverDetails = page.getByText('Threat-model boundary: driver replacement and kernel-level attacks', { exact: true });
  await driverDetails.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#attacker-path details')).toHaveAttribute('open', '');
  await expect(page.locator('#attacker-path details p')).toBeVisible();
  const networkDetails = page.getByText('Network architecture details', { exact: true });
  await networkDetails.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#network details p')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(scan.violations).toEqual([]);
});

test('Vercel HTTPS origin supports preview submissions and rejects foreign origins', async ({ request }) => {
  // Build with VERCEL_URL=cyber-reliant-validation.vercel.app to exercise
  // Vercel's automatic hostname configuration without a cloud deployment.
  const host = process.env.VERCEL_URL || 'localhost';
  const headers = { Accept: 'application/json', Origin: `https://${host}`, Host: host, 'X-Forwarded-Host': host, 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '192.0.2.10' };
  const form = { fullName: 'Sample Evaluator', email: 'sample@example.com', organization: 'Evaluation' };
  const response = await request.post('/request-briefing', { headers, form });
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['content-type']).toContain('application/json');
  expect(await response.json()).toMatchObject({ state: 'preview' });
  const foreign = await request.post('/request-briefing', { headers: { ...headers, Origin: 'https://foreign.example' }, form });
  expect(foreign.status()).toBe(403);
});

test('commercial evidence and deployment boundaries are visible and navigable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('.commercial-pillars article')).toHaveCount(3);
  await expect(page.locator('.proof-grid')).toContainText('CSfC history');
  await expect(page.locator('.proof-grid')).toContainText('Of protected Top Secret data');
  await expect(page.locator('.research-callout a')).toHaveAttribute('href', 'https://www.fdd.org/analysis/2022/12/16/protecting-and-securing-data-from-the-quantum-threat/');
  await expect(page.locator('.research-boundary')).toContainText('Research relates to the evaluated AIA approach');
  await page.locator('.commercial-pillars').getByRole('link', { name: 'Explore deployment' }).click();
  const disclosure = page.getByText('Deployment fit and hardware boundaries', { exact: true });
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#deployment details')).toHaveAttribute('open', '');
  await expect(page.locator('#deployment details p')).toContainText('HSM-based key architecture');
  const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(scan.violations).toEqual([]);
  await page.locator('.commercial-pillars').getByRole('link', { name: 'Explore quantum security' }).click();
  await expect(page).toHaveURL(/\/technology#quantum$/);
  await expect(page.locator('#quantum')).toContainText('within the assumptions of its model');
});


test('partner presentation excludes internal notes and discourages indexing on every page', async ({ page }) => {
  for (const route of [...routes, '/missing-page']) {
    await page.goto(route);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
    // textContent also checks collapsed disclosures and hidden mobile navigation.
    expect(await page.locator('body').textContent()).not.toMatch(/provisional|founder[- ]supplied|await(?:ing)? verification|prototype|internal draft|supporting records|before public launch|not been independently verified/i);
  }
});

test('briefing navigation and privacy links are consistent across the site', async ({ page, request }) => {
  for (const path of [...routes, '/missing-page']) {
    await page.goto(path);
    await expect(page.locator('.nav-cta')).toHaveText(/Request a briefing/);
    await expect(page.locator('.nav-cta')).toHaveAttribute('href', '/request-briefing');
    await expect(page.locator('footer').getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy-policy');
    expect(await page.locator('body').textContent()).not.toMatch(/request a demo/i);
  }
  const legacy = await request.get('/request-demo?interest=Government', { maxRedirects: 0 });
  expect(legacy.status()).toBe(301);
  expect(legacy.headers().location).toBe('/request-briefing');
  await page.goto('/request-briefing');
  await expect(page.locator('.form-card h2')).toHaveText('Request a briefing');
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Read the original research' })).toHaveAttribute('href', /fdd\.org/);
});

test('FDD model conclusion is consistent and homepage pillar links align', async ({ page }) => {
  let statement = '';
  for (const route of ['/', '/technology']) {
    await page.goto(route);
    await expect(page.locator('.research-callout')).toHaveCount(1);
    const callout = page.locator('.research-callout');
    await expect(callout.locator('h3')).toContainText('when the required information is unavailable');
    await expect(callout.locator('.research-attribution')).toContainText('Research conclusion, summarized');
    await expect(callout.locator('.research-boundary')).toContainText('should not be interpreted as certification');
    const current = await callout.innerText();
    if (statement) expect(current).toBe(statement);
    statement = current;
  }
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    const positions = await page.locator('.home-pillars .text-link').evaluateAll(links => links.map(link => link.getBoundingClientRect().bottom));
    expect(positions).toHaveLength(3);
    expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(1);
  }
});
