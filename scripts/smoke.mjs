// Browser smoke test: starts a city, terraforms, builds, saves to a slot, reloads and loads it.
// Usage: npm run dev  (in another terminal), then:
//   npx -y -p playwright node scripts/smoke.mjs [http://localhost:5173/]
// (first time: npx playwright install chromium)
import pw from 'playwright';

const { chromium } = pw;

const url = process.argv[2] ?? 'http://localhost:5173/';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const step = async (name, fn) => { process.stdout.write(`• ${name}… `); await fn(); console.log('ok'); };

await step('open menu', async () => { await page.goto(url); await page.waitForSelector('text=New City'); });
await step('new flat city', async () => {
  await page.click('text=New City');
  await page.click('text=Blank flat');
  await page.click('text=Start Terraforming');
  await page.waitForSelector('.topbar', { timeout: 90_000 });
});
await step('terraform', async () => {
  await page.click('button[title="Landscape"]');
  await page.click('.flyout >> text="Raise land"');
  await page.mouse.move(640, 420);
  await page.mouse.down(); await page.waitForTimeout(800); await page.mouse.up();
});
await step('found city and build a road', async () => {
  await page.click('text=/^Found /');
  await page.keyboard.press('Digit0');
  await page.keyboard.press('KeyR');
  await page.mouse.move(400, 520); await page.mouse.down(); await page.mouse.move(800, 520, { steps: 8 }); await page.mouse.up();
  await page.waitForTimeout(300);
});
await step('save to slot 1', async () => {
  await page.click('text=💾 Save');
  await page.click('.slot >> nth=0');
  await page.waitForSelector('text=City saved.');
  await page.click('.window .title .btn');
});
await step('reload and continue', async () => {
  await page.reload();
  await page.click('text=/Continue/');
  await page.waitForSelector('.topbar', { timeout: 90_000 });
});
await page.screenshot({ path: 'smoke.png' });
await browser.close();
if (errors.length) { console.error('Page errors:\n' + errors.join('\n')); process.exit(1); }
console.log('Smoke test passed (screenshot: smoke.png)');
