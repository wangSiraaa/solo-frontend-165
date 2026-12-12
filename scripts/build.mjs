// Build: generate the synthetic course twice —
//  * live  (course.json)        daily mode: relations computed on demand,
//  * baked (course.baked.json)  semester mode: relations precomputed & saved.
// Then check the boot payload budget.
import { buildCourse } from './generate-data.mjs';
import { findChannelRelations } from '../public/core.js';
import { writeFile, mkdir, stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA = path.join(ROOT, 'public', 'data');

const BOOT_BUDGET = 30 * 1024; // 30 KB, scripts on first paint

async function main() {
  await mkdir(DATA, { recursive: true });

  const course = buildCourse();

  // Validate the 8 x 64 shape up front.
  const total = course.channels.reduce((n, c) => n + c.sentences.length, 0);
  if (course.channels.length !== 8 || total !== 512) {
    throw new Error(`expected 8x64=512, got ${course.channels.length} channels / ${total} sentences`);
  }

  // Daily mode: no baked relations.
  await writeFile(path.join(DATA, 'course.json'), JSON.stringify(course));

  // Small manifest for the inline boot script: course name + channel list with
  // sentence counts only, so the first paint never needs the big desk chunk.
  const manifest = {
    course: course.course,
    channels: course.channels.map((c) => ({
      id: c.id,
      name: c.name,
      lang: c.lang,
      track: c.track,
      count: c.sentences.length,
    })),
  };
  await writeFile(path.join(DATA, 'manifest.json'), JSON.stringify(manifest));

  // Semester mode: bake relations per channel into the course.
  const baked = {
    ...course,
    baked: true,
    bakedAt: '2026-12-12T00:00:00.000Z',
    channels: course.channels.map((ch) => ({
      ...ch,
      relations: findChannelRelations(ch.sentences),
    })),
  };
  await writeFile(path.join(DATA, 'course.baked.json'), JSON.stringify(baked));

  // First-paint budget: only what is executed before the course name shows.
  // index.html is static (name already in markup) and the inline boot script is
  // the only script that runs before first paint. app.js is lazy-loaded on the
  // first interaction, so it is NOT part of the first-paint budget.
  const html = await stat(path.join(ROOT, 'public', 'index.html'));
  const htmlText = await readFile(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const inlineScripts = [...htmlText.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .reduce((n, m) => n + Buffer.byteLength(m[1]), 0);
  const firstPaintScript = inlineScripts;
  const budgetOk = firstPaintScript <= BOOT_BUDGET;

  console.log('built data/course.json        %d bytes', (await stat(path.join(DATA, 'course.json'))).size);
  console.log('built data/course.baked.json  %d bytes', (await stat(path.join(DATA, 'course.baked.json'))).size);
  console.log('first-paint scripts           %d bytes (budget %d) %s',
    firstPaintScript, BOOT_BUDGET, budgetOk ? 'OK' : 'OVER');
  console.log('index.html                    %d bytes', html.size);

  if (!budgetOk) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
