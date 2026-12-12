// Integrity + semantics verification for the subtitle desk.
// Run: node scripts/verify.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findChannelRelations,
  cueKind,
  conflictKey,
  resolveOverlaps,
} from '../public/core.js';
import {
  scheduleDemo,
  defaultRooms,
} from '../public/booking.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA = path.join(ROOT, 'public', 'data');

let pass = 0;
let fail = 0;
function ok(cond, label, extra = '') {
  if (cond) { pass++; }
  else { fail++; console.error(`  FAIL: ${label}${extra ? ' — ' + extra : ''}`); }
}

function naiveConflicts(sentences) {
  // Independent O(n^2) reference that only uses the stated rule.
  const normal = sentences.filter((s) => s.end > s.start);
  const pairs = new Set();
  for (let i = 0; i < normal.length; i++) {
    for (let j = i + 1; j < normal.length; j++) {
      const a = normal[i]; const b = normal[j];
      const shared = Math.min(a.end, b.end) - Math.max(a.start, b.start);
      if (shared > 0) {
        const lo = Math.min(a.no, b.no); const hi = Math.max(a.no, b.no);
        pairs.add(`${lo}:${hi}`);
      }
    }
  }
  return pairs;
}

function shuffle(arr, seed) {
  const a = arr.slice();
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function main() {
  const course = JSON.parse(await readFile(path.join(DATA, 'course.json'), 'utf8'));
  const baked = JSON.parse(await readFile(path.join(DATA, 'course.baked.json'), 'utf8'));

  console.log(`course: ${course.course.name}`);
  ok(course.channels.length === 8, '8 channels');
  const totalSentences = course.channels.reduce((n, c) => n + c.sentences.length, 0);
  ok(totalSentences === 512, '512 sentences total', String(totalSentences));

  let allConflicts = 0;
  let allHints = 0;
  let allTouch = 0;

  for (let ci = 0; ci < course.channels.length; ci++) {
    const ch = course.channels[ci];
    const sentences = ch.sentences;

    // Sentence numbers are unique & distinct ("小语种同名句要按编号区分").
    const nos = sentences.map((s) => s.no);
    ok(new Set(nos).size === nos.length, `${ch.name}: unique numbers`);

    // All times are integers.
    ok(sentences.every((s) => Number.isInteger(s.start) && Number.isInteger(s.end)),
      `${ch.name}: integer ms`);

    // Zero-length cues are classified as hints and excluded from conflicts.
    const hints = sentences.filter((s) => cueKind(s) === 'hint');
    ok(hints.every((h) => h.start === h.end), `${ch.name}: hints are zero-length`);

    const report = findChannelRelations(sentences);
    allConflicts += report.conflicts.length;
    allHints += report.hints.length;
    allTouch += report.touching.length;

    // Cross-check against the naive reference.
    const naive = naiveConflicts(sentences);
    const got = new Set(report.conflicts.map(conflictKey));
    ok(naive.size === got.size && [...naive].every((k) => got.has(k)),
      `${ch.name}: conflict set matches naive reference`,
      `naive=${naive.size} got=${got.size}`);

    // Every reported conflict has a strictly positive shared length.
    ok(report.conflicts.every((c) => c.overlapMs > 0),
      `${ch.name}: conflicts have positive length`);

    // No conflict pair involves a zero-length hint.
    const hintIds = new Set(hints.map((h) => h.id));
    ok(report.conflicts.every((c) => !hintIds.has(c.aId) && !hintIds.has(c.bId)),
      `${ch.name}: hints never participate in conflicts`);

    // Touching pairs have shared length exactly 0 and are not in conflicts.
    ok(report.touching.every((t) => !got.has(`${t.aNo}:${t.bNo}`)),
      `${ch.name}: touching pairs are not conflicts`);

    // At least one containment case must exist somewhere per channel.
    ok(report.conflicts.some((c) => c.contains), `${ch.name}: has a containment conflict`);

    // Order invariance: shuffle input, conflict set identical.
    const shuffled = shuffle(sentences, 7 + ci);
    const report2 = findChannelRelations(shuffled);
    const got2 = new Set(report2.conflicts.map(conflictKey));
    ok(got2.size === got.size && [...got].every((k) => got2.has(k)),
      `${ch.name}: conflict set invariant under input permutation`);

    // Baked report equals live report.
    const bakedCh = baked.channels[ci];
    const bakedKeys = new Set(bakedCh.relations.conflicts.map(conflictKey));
    ok(bakedKeys.size === got.size && [...got].every((k) => bakedKeys.has(k)),
      `${ch.name}: baked relations equal live relations`);

    // Hint list stable under permutation.
    ok(report2.hints.length === report.hints.length,
      `${ch.name}: hint count stable under permutation`);

    // Same-language same-text cues distinguished by number: verify at least
    // one channel repeats a phrase with distinct numbers.
    const textCounts = new Map();
    for (const s of sentences) textCounts.set(s.text, (textCounts.get(s.text) || 0) + 1);
    const dupText = [...textCounts.values()].some((n) => n > 1);
    ok(dupText, `${ch.name}: repeated same-name cues exist (need numbering)`);
  }

  console.log(`  total conflicts=${allConflicts} hints=${allHints} touching=${allTouch}`);
  ok(allConflicts > 0, 'some conflicts found');
  ok(allHints > 0, 'some zero-length hints found');
  ok(allTouch > 0, 'some touching pairs found');

  // ---- Repair semantics: resolving a channel yields zero conflicts while
  //      preserving sentence order and numbers.
  const ch0 = course.channels[0];
  const repaired = resolveOverlaps(ch0.sentences);
  const repRep = findChannelRelations(repaired);
  ok(repRep.conflicts.length === 0, 'repair removes all conflicts');
  ok(repaired.length === ch0.sentences.length, 'repair keeps all sentences');
  ok(repaired.every((s, i) => s.no === ch0.sentences[i].no), 'repair keeps numbering');
  ok(repRep.hints.length === findChannelRelations(ch0.sentences).hints.length,
    'repair keeps hint count');

  // ---- Cross-channel isolation: a sentence on one channel never conflicts
  //      with the same-time sentence on another channel.
  {
    const a = { id: 'a', no: 1, start: 0, end: 1000, text: 'a' };
    const b = { id: 'b', no: 1, start: 0, end: 1000, text: 'b' };
    const ra = findChannelRelations([a]);
    const rb = findChannelRelations([b]);
    ok(ra.conflicts.length === 0 && rb.conflicts.length === 0,
      'same-time sentences on separate channels do not conflict');
  }

  // ---- Explicit boundary matrix (the exact rules the desk must honour).
  {
    const cases = [
      // [label, cueA, cueB, expectConflict, expectTouching]
      ['one-end touch (end === start)', [0, 500], [500, 900], false, true],
      ['touch at start', [500, 900], [0, 500], false, true],
      ['1 ms positive overlap', [0, 501], [500, 900], true, false],
      ['full containment', [0, 2000], [600, 1200], true, false],
      ['identical spans', [0, 1000], [0, 1000], true, false],
      ['gap, no relation', [0, 100], [200, 300], false, false],
      ['negative overlap impossible after sort', [100, 400], [0, 100], false, true],
    ];
    for (const [label, sA, sB, wantC, wantT] of cases) {
      const rep = findChannelRelations([
        { id: 'A', no: 1, start: sA[0], end: sA[1] },
        { id: 'B', no: 2, start: sB[0], end: sB[1] },
      ]);
      ok((rep.conflicts.length > 0) === wantC, `boundary: ${label} -> conflict ${wantC}`);
      ok((rep.touching.length > 0) === wantT, `boundary: ${label} -> touching ${wantT}`);
    }

    // A zero-length cue exactly inside another cue must NOT conflict, and must
    // appear in the hint list. This is the "零长口型提示不参加冲突" rule.
    const zeroInside = findChannelRelations([
      { id: 'A', no: 1, start: 0, end: 1000 },
      { id: 'H', no: 2, start: 500, end: 500 },
    ]);
    ok(zeroInside.conflicts.length === 0, 'zero-length cue inside a span is not a conflict');
    ok(zeroInside.hints.length === 1 && zeroInside.hints[0].no === 2,
      'zero-length cue is listed as a hint');

    // Two zero-length cues at the same instant never conflict.
    const zeroPair = findChannelRelations([
      { id: 'H1', no: 1, start: 700, end: 700 },
      { id: 'H2', no: 2, start: 700, end: 700 },
    ]);
    ok(zeroPair.conflicts.length === 0, 'two zero-length cues never conflict');

    // Canonical numbering: swapping input order keeps the same sentence-number
    // pair ("调换输入先后不会改变成对出现的句号").
    const x = { id: 'X', no: 5, start: 0, end: 1000 };
    const y = { id: 'Y', no: 9, start: 500, end: 1500 };
    const r1 = findChannelRelations([x, y]);
    const r2 = findChannelRelations([y, x]);
    ok(r1.conflicts[0].aNo === 5 && r1.conflicts[0].bNo === 9, 'pair ordered by sentence number');
    ok(conflictKey(r1.conflicts[0]) === conflictKey(r2.conflicts[0]),
      'pair key identical under input swap');

    // Same-text, same-time cues with different numbers stay distinct.
    const sameText = findChannelRelations([
      { id: 'p', no: 3, start: 0, end: 1000, text: '同一句' },
      { id: 'q', no: 4, start: 0, end: 1000, text: '同一句' },
    ]);
    ok(sameText.conflicts.length === 1 &&
       sameText.conflicts[0].aNo === 3 && sameText.conflicts[0].bNo === 4,
      'same-name cues distinguished by number');
  }

  // ---- Booking book semantics.
  verifyBookings(course);

  console.log(`\nverify: ${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
}

function verifyBookings(course) {
  console.log('\nbooking book:');
  const ch = course.channels[0];
  const conflicted = course.channels.find((c) => findChannelRelations(c.sentences).conflicts.length > 0);

  // 1) conflicted channel cannot be booked at all.
  {
    const rooms = defaultRooms();
    const res = scheduleDemo({
      rooms, bookings: [], channel: conflicted,
      sentences: conflicted.sentences,
      report: findChannelRelations(conflicted.sentences),
      preferredRoomId: 'room-101',
    });
    ok(!res.ok && res.reason === 'conflict', 'conflicted channel is refused');
    ok(rooms.length === 6, 'no room mutated on refusal');
  }

  // Build a clean channel by repairing.
  const cleanSentences = resolveOverlaps(ch.sentences);
  const cleanReport = findChannelRelations(cleanSentences);
  ok(cleanReport.conflicts.length === 0, 'clean channel has no conflicts');

  // 2) preferred room is borrowed but has an existing booking -> keep it and
  //    reassign the new demo to another empty room.
  {
    const rooms = defaultRooms();
    rooms.find((r) => r.id === 'room-101').borrowed = true;
    const bookings = [{
      id: 'bk-original', roomId: 'room-101', channelId: 'ch-old',
      status: 'booked', snapshot: [],
    }];
    const res = scheduleDemo({
      rooms, bookings, channel: ch,
      sentences: cleanSentences, report: cleanReport,
      preferredRoomId: 'room-101', now: 1000, idFactory: () => 'bk-new',
    });
    ok(res.ok, 'fallback booking succeeds');
    ok(res.fallback === true, 'fallback flagged');
    ok(res.room.id !== 'room-101', 'new demo moved to another room');
    ok(res.keptOriginal.includes('bk-original'), 'original booking retained');
    ok(bookings.some((b) => b.id === 'bk-original'), 'original still present in book');
  }

  // 3) preferred room free -> placed there.
  {
    const rooms = defaultRooms();
    const res = scheduleDemo({
      rooms, bookings: [], channel: ch,
      sentences: cleanSentences, report: cleanReport,
      preferredRoomId: 'room-103', now: 2000, idFactory: () => 'bk-x',
    });
    ok(res.ok && res.room.id === 'room-103' && !res.fallback, 'free preferred room used');
  }

  // 4) snapshot is frozen, preserves order + numbers.
  {
    const rooms = defaultRooms();
    const res = scheduleDemo({
      rooms, bookings: [], channel: ch,
      sentences: cleanSentences, report: cleanReport,
      preferredRoomId: 'room-101', now: 3000, idFactory: () => 'bk-snap',
    });
    ok(Object.isFrozen(res.booking.snapshot), 'snapshot is frozen');
    ok(res.booking.snapshot.every((s, i) => s.no === cleanSentences[i].no),
      'snapshot preserves order + numbers');
    ok(JSON.stringify(res.booking.snapshot.map((s) => s.no)) ===
       JSON.stringify(cleanSentences.map((s) => s.no)), 'snapshot numbering exact');
  }

  // 5) all rooms borrowed -> refusal, no eviction.
  {
    const rooms = defaultRooms().map((r) => ({ ...r, borrowed: true }));
    const res = scheduleDemo({
      rooms, bookings: [], channel: ch,
      sentences: cleanSentences, report: cleanReport,
      preferredRoomId: 'room-101',
    });
    ok(!res.ok && res.reason === 'no-room', 'all rooms borrowed -> refusal');
  }

  // 6) occupancy prevents double-booking a room.
  {
    const rooms = defaultRooms();
    const bookings = [{ id: 'b1', roomId: 'room-101', status: 'booked', snapshot: [] }];
    const res = scheduleDemo({
      rooms, bookings, channel: ch,
      sentences: cleanSentences, report: cleanReport,
      preferredRoomId: 'room-101', now: 4000, idFactory: () => 'b2',
    });
    ok(res.ok && res.room.id !== 'room-101', 'occupied room skipped');
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
