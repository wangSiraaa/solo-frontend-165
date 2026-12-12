// Browser benchmark (Playwright + Chromium).
//
// Checks four acceptance targets:
//  1. Scripts needed before the course name is first displayed <= 30 KB.
//  2. Revisiting the desk ("复访") transfers zero bytes for the same code.
//  3. After 20 open/close cycles of the desk, reclaimed-heap grows < 4 MB.
//  4. Selecting a channel -> seeing the detail stays under 1 s locally.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { chromiumLaunchOptions } from './chromium.mjs';

const PORT = Number(process.env.PORT) || 4180;
const BASE = `http://127.0.0.1:${PORT}`;
const BOOT_BUDGET = 30 * 1024;
const HEAP_BUDGET = 4 * 1024 * 1024;
const LATENCY_BUDGET = 1000;

let pass = 0; let fail = 0;
function ok(cond, label, detail = '') {
  if (cond) { pass++; console.log(`  POK ${label}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

function waitHealth(timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await fetch(`${BASE}/healthz`);
        if (r.ok) return resolve();
      } catch { /* keep waiting */ }
      if (Date.now() - start > timeoutMs) return reject(new Error('server timeout'));
      setTimeout(tick, 150);
    };
    tick();
  });
}

async function collectGarbage(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
}
async function heapUsed(cdp) {
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  return usedSize;
}

async function main() {
  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(d));
  await waitHealth();

  let browser;
  try {
    browser = await chromium.launch(chromiumLaunchOptions());

    // ---------------------------------------------------------- 1) first paint
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.enable');

      let scriptBytes = 0;
      const byReq = new Map();
      cdp.on('Network.responseReceived', (e) => {
        byReq.set(e.requestId, { type: e.type, url: e.response.url, fromCache: e.response.fromDiskCache || e.response.fromMemoryCache });
      });
      cdp.on('Network.loadingFinished', (e) => {
        const meta = byReq.get(e.requestId);
        if (meta && meta.type === 'Script') scriptBytes += e.encodedDataLength;
      });

      await page.goto(`${BASE}/`, { waitUntil: 'load' });
      // Course name is static in the HTML, but wait for the manifest paint too.
      await page.waitForFunction(() => window.__BOOT_PAINTED__ === true, { timeout: 5000 }).catch(() => {});
      const name = await page.textContent('#courseName');
      const inlineBoot = await page.evaluate(() => window.__DESK_BOOT_BYTES__ || 0);
      // Let any in-flight module load settle before summing.
      await page.waitForTimeout(200);
      const firstPaintScripts = scriptBytes + inlineBoot;
      ok(name && name.includes('合成课程'), 'course name visible on first paint', name);
      ok(firstPaintScripts <= BOOT_BUDGET,
        'first-paint scripts <= 30 KB',
        `${firstPaintScripts} bytes (inline ${inlineBoot} + external ${scriptBytes})`);
      console.log(`   first-paint scripts = ${firstPaintScripts} bytes`);

      // Start the desk once so the lazy chunk is fetched and cached.
      await page.click('[data-channel="ch-01"]');
      await page.waitForFunction(() => window.__DESK_READY__ === true, { timeout: 10000 });

      // ------------------------------------------------------ 2) revisit
      // Second navigation: everything re-requested must come from cache and the
      // desk code must transfer zero bytes.
      let revisitDeskBytes = 0;
      const byReq2 = new Map();
      cdp.removeAllListeners('Network.loadingFinished');
      cdp.removeAllListeners('Network.responseReceived');
      cdp.on('Network.responseReceived', (e) => {
        byReq2.set(e.requestId, {
          type: e.type, url: e.response.url,
          fromCache: e.response.fromDiskCache || e.response.fromMemoryCache,
        });
      });
      cdp.on('Network.loadingFinished', (e) => {
        const meta = byReq2.get(e.requestId);
        if (!meta) return;
        const isDeskCode = /(app|desk|core|booking)\.js$/.test(meta.url);
        if (isDeskCode) revisitDeskBytes += e.encodedDataLength;
      });

      await page.reload({ waitUntil: 'load' });
      await page.click('[data-channel="ch-01"]');
      await page.waitForFunction(() => window.__DESK_READY__ === true, { timeout: 10000 });
      await page.waitForTimeout(200);
      ok(revisitDeskBytes === 0,
        'revisit transfers zero bytes for desk code',
        `${revisitDeskBytes} bytes`);

      await ctx.close();
    }

    // ---------------------------------------------------------- 3) memory
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await page.goto(`${BASE}/`, { waitUntil: 'load' });
      await page.click('[data-channel="ch-01"]');
      await page.waitForFunction(() => window.__DESK_READY__ === true, { timeout: 10000 });
      await page.waitForTimeout(150);

      await collectGarbage(cdp);
      const base = await heapUsed(cdp);

      for (let i = 0; i < 20; i++) {
        await page.evaluate(async () => {
          window.__UNMOUNT_DESK__();
          await new Promise((r) => requestAnimationFrame(r));
          await window.__MOUNT_DESK__();
        });
      }
      await page.waitForTimeout(150);
      await collectGarbage(cdp);
      await page.waitForTimeout(50);
      await collectGarbage(cdp);
      const after = await heapUsed(cdp);
      const delta = after - base;
      ok(delta < HEAP_BUDGET,
        '20 open/close cycles keep heap growth < 4 MB',
        `delta ${(delta / 1024 / 1024).toFixed(2)} MB (base ${(base / 1024 / 1024).toFixed(2)} MB)`);
      console.log(`   heap delta over 20 cycles = ${(delta / 1024).toFixed(1)} KB`);

      // ---------------------------------------------------- 4) latency
      // Warm selection latency in both modes.
      for (const mode of ['live', 'baked']) {
        // switch mode if needed
        const cur = await page.evaluate(() => window.__DESK__.getState().mode);
        if (cur !== mode) {
          await page.click('[data-mode]');
          await page.waitForTimeout(400);
        }
        const ms = await page.evaluate(async () => {
          const chips = [...document.querySelectorAll('[data-action="select"]')];
          let worst = 0;
          for (let round = 0; round < 5; round++) {
            for (const chip of chips) {
              const t0 = performance.now();
              chip.click();
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              worst = Math.max(worst, performance.now() - t0);
            }
          }
          return worst;
        });
        ok(ms < LATENCY_BUDGET,
          `channel select -> detail (${mode}) under 1 s`,
          `${ms.toFixed(1)} ms worst`);
      }

      // Cold path: fresh page, time from first chip click until detail painted
      // (includes lazy chunk + course data on a warm HTTP cache).
      const page2 = await ctx.newPage();
      await page2.goto(`${BASE}/`, { waitUntil: 'load' });
      const cold = await page2.evaluate(async () => {
        const chip = document.querySelector('[data-channel="ch-02"]');
        const t0 = performance.now();
        chip.click();
        await new Promise((resolve) => {
          const check = () => {
            const body = document.querySelector('[data-role="detail-body"]');
            if (body) return resolve();
            setTimeout(check, 5);
          };
          check();
        });
        return performance.now() - t0;
      });
      ok(cold < LATENCY_BUDGET, 'cold select -> detail under 1 s', `${cold.toFixed(1)} ms`);
      await page2.close();

      await ctx.close();
    }
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }

  console.log(`\nbench: ${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exit(1); });
