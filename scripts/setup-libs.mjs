// Best-effort local setup of the Chromium system libraries.
//
// In a locked-down sandbox there is no root to `apt-get install`, and the
// Playwright Chromium download can be missing a few NSS/GTK shared objects.
// This script downloads the Debian .deb packages for those libraries and
// extracts them into a private sysroot, then prints the env var to use.
//
// Usage:  node scripts/setup-libs.mjs
//         export DESK_LIBDIR="$PWD/.sysroot"   # then run scripts/bench.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SYSROOT = process.env.DESK_LIBDIR || path.join(ROOT, '.sysroot');
const DEBS = path.join(SYSROOT, '.debs');

const ARCH = process.arch === 'arm64' ? 'arm64' : 'amd64';
const PACKAGES = [
  'libnspr4', 'libnss3', 'libatk1.0-0', 'libatk-bridge2.0-0',
  'libdbus-1-3', 'libcups2', 'libxkbcommon0', 'libasound2', 'libgbm1',
  'libxcomposite1', 'libxdamage1', 'libxfixes3', 'libxrandr2',
  'libatspi2.0-0', 'libxi6', 'libavahi-client3', 'libavahi-common3',
  'libdrm2', 'libwayland-server0',
];

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

async function main() {
  mkdirSync(DEBS, { recursive: true });
  const index = sh('bash', [
    '-lc',
    `curl -sS https://deb.debian.org/debian/dists/bookworm/main/binary-${ARCH}/Packages.gz | zcat`,
  ]);
  const byPackage = new Map();
  let cur = null;
  for (const line of index.split('\n')) {
    if (line.startsWith('Package: ')) cur = line.slice(9).trim();
    else if (line.startsWith('Filename: ') && cur) {
      byPackage.set(cur, line.slice(10).trim());
      cur = null;
    }
  }

  for (const pkg of PACKAGES) {
    const file = byPackage.get(pkg);
    if (!file) { console.warn(`skip ${pkg}: not in index`); continue; }
    const deb = path.join(DEBS, `${pkg}.deb`);
    if (!existsSync(deb)) {
      console.log(`download ${pkg}`);
      sh('curl', ['-sS', `https://deb.debian.org/debian/${file}`, '-o', deb]);
    }
    sh('dpkg-deb', ['-x', deb, SYSROOT]);
  }

  console.log(`\nsysroot ready: ${SYSROOT}`);
  console.log(`export DESK_LIBDIR="${SYSROOT}"`);
  console.log('then: npm run bench');
}

main().catch((err) => { console.error(err.message); process.exit(1); });
