// Pure temporal-relation logic for the subtitle proofreading desk.
// Shared by the browser desk, the build-time baker and the Node verifier.
//
// Rules (see README):
//  * Times are integer milliseconds.
//  * Only cues on the SAME channel can conflict.
//  * A conflict requires a POSITIVE-length shared interval. Cues that merely
//    touch at one endpoint (end === other.start) do NOT overlap.
//  * One cue fully containing another is still a positive-length overlap.
//  * Zero-length cues (start === end, "口型提示") are listed separately and
//    never take part in conflict detection.
//  * Pair output is canonical (ordered by sentence number, then id) so that
//    permuting the input order cannot change the reported sentence numbers.

export function cueKind(cue) {
  const s = cue.start;
  const e = cue.end;
  if (!Number.isInteger(s) || !Number.isInteger(e)) return 'invalid';
  if (e < s) return 'invalid';
  if (e === s) return 'hint'; // zero-length lip-sync hint
  return 'normal';
}

// Signed shared length. Positive => real overlap.
export function commonMs(a, b) {
  return Math.min(a.end, b.end) - Math.max(a.start, b.start);
}

function orderPair(a, b) {
  const aFirst =
    a.no < b.no || (a.no === b.no && String(a.id) <= String(b.id));
  return aFirst ? [a, b] : [b, a];
}

/**
 * Compute every temporal relation for one channel.
 * @param {Array<{id:string,no:number,start:number,end:number,text?:string,track?:string}>} sentences
 * @returns {{conflicts:Array,touching:Array,hints:Array,invalid:Array,counts:Object}}
 */
export function findChannelRelations(sentences) {
  const hints = [];
  const invalid = [];
  const normal = [];

  for (const cue of sentences) {
    const kind = cueKind(cue);
    if (kind === 'hint') {
      hints.push({
        id: cue.id,
        no: cue.no,
        start: cue.start,
        end: cue.end,
        text: cue.text,
        track: cue.track,
      });
    } else if (kind === 'invalid') {
      invalid.push({ id: cue.id, no: cue.no, start: cue.start, end: cue.end });
    } else {
      normal.push(cue);
    }
  }

  const conflicts = [];
  const touching = [];

  for (let i = 0; i < normal.length; i++) {
    for (let j = i + 1; j < normal.length; j++) {
      const a = normal[i];
      const b = normal[j];
      const shared = commonMs(a, b);
      if (shared > 0) {
        const [x, y] = orderPair(a, b);
        conflicts.push({
          aNo: x.no,
          bNo: y.no,
          aId: x.id,
          bId: y.id,
          overlapMs: shared,
          start: Math.max(a.start, b.start),
          end: Math.min(a.end, b.end),
          contains:
            (a.start <= b.start && a.end >= b.end) ||
            (b.start <= a.start && b.end >= a.end),
        });
      } else if (
        shared === 0 &&
        (a.end === b.start || b.end === a.start)
      ) {
        const [x, y] = orderPair(a, b);
        touching.push({
          aNo: x.no,
          bNo: y.no,
          at: a.end === b.start ? a.end : b.end,
        });
      }
    }
  }

  const byPair = (p, q) => p.aNo - q.aNo || p.bNo - q.bNo;
  conflicts.sort(byPair);
  touching.sort(byPair);
  hints.sort((p, q) => p.no - q.no);
  invalid.sort((p, q) => p.no - q.no);

  return {
    conflicts,
    touching,
    hints,
    invalid,
    counts: {
      conflicts: conflicts.length,
      touching: touching.length,
      hints: hints.length,
      invalid: invalid.length,
    },
  };
}

// Stable identifier for an unordered conflict pair, independent of input
// order and of which cue happened to be visited first.
export function conflictKey(c) {
  return `${c.aNo}:${c.bNo}`;
}

export function hintKey(h) {
  return `hint@${h.no}`;
}

// Deterministic repair: keep every normal cue, push later cues so they may
// touch but never positively overlap. Hints are left untouched.
export function resolveOverlaps(sentences) {
  const out = sentences.map((s) => ({ ...s }));
  const normals = out
    .filter((s) => cueKind(s) === 'normal')
    .sort((p, q) => p.start - q.start || p.no - q.no);
  let cursor = -Infinity;
  for (const cue of normals) {
    if (cue.start < cursor) cue.start = cursor;
    if (cue.end < cue.start + 1) cue.end = cue.start + 1;
    cursor = cue.end;
  }
  return out;
}
