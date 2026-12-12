// Resolve a Chromium binary for Playwright in this sandbox.
// The bulk Chrome download lands in the Playwright cache; some system NSS/GTK
// libs are missing and there is no root, so we ship/extract them privately and
// expose their path via LD_LIBRARY_PATH for the browser process.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

export function findChromium() {
  const home = process.env.HOME || '';
  const cache = path.join(home, '.cache', 'ms-playwright');
  if (existsSync(cache)) {
    const dirs = readdirSync(cache).filter((d) => d.startsWith('chromium-'));
    for (const d of dirs.sort().reverse()) {
      for (const sub of ['chrome-linux-arm64', 'chrome-linux', 'chrome-linux64']) {
        const exe = path.join(cache, d, sub, 'chrome');
        if (existsSync(exe)) return { exe, libDir: resolveLibDir() };
      }
    }
  }
  return { exe: undefined, libDir: resolveLibDir() };
}

function resolveLibDir() {
  if (process.env.DESK_LIBDIR) return process.env.DESK_LIBDIR;
  // Default to the in-repo sysroot produced by `node scripts/setup-libs.mjs`.
  const local = path.join(process.cwd(), '.sysroot');
  if (existsSync(local)) return local;
  return '';
}

export function chromiumLaunchOptions(extra = {}) {
  const { exe, libDir } = findChromium();
  const env = { ...process.env };
  if (libDir) {
    env.LD_LIBRARY_PATH = [
      `${libDir}/usr/lib/aarch64-linux-gnu`,
      `${libDir}/lib/aarch64-linux-gnu`,
      `${libDir}/usr/lib/x86_64-linux-gnu`,
      `${libDir}/lib/x86_64-linux-gnu`,
      process.env.LD_LIBRARY_PATH || '',
    ].filter(Boolean).join(':');
  }
  return {
    executablePath: exe,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    env,
    ...extra,
  };
}
