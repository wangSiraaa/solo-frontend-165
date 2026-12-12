// Booking-book logic, independent of the course timetable.
//
// The booking book owns room lending state ("教室是否借出") and the immutable
// snapshots of past bookings ("过去预约的字幕目录保留当时顺序和句号").

let counter = 0;

export function bookingId(now = Date.now()) {
  counter = (counter + 1) % 1e6;
  return `bk-${now.toString(36)}-${counter.toString(36)}`;
}

/**
 * Try to book the whole section of `channel` as a demo.
 *
 * - Any conflict pair blocks the booking outright.
 * - If the preferred room is lent out (borrowed) we must NOT evict its
 *   original booking; we keep it and move the new demo to another empty room.
 * - The booked snapshot is a frozen deep copy of the sentence order and
 *   numbers at booking time.
 *
 * @returns {{ok:boolean, reason?:string, booking?:object, room?:object,
 *            fallback?:boolean, keptOriginal?:string[]}}
 */
export function scheduleDemo({
  rooms,
  bookings,
  channel,
  sentences,
  report,
  preferredRoomId,
  now = Date.now(),
  idFactory = bookingId,
}) {
  if (!report || report.conflicts.length > 0) {
    return {
      ok: false,
      reason: 'conflict',
      conflicts: report ? report.conflicts : [],
    };
  }

  const active = (b) => b.status !== 'cancelled';
  const occupied = new Set(
    bookings.filter(active).map((b) => b.roomId)
  );
  const preferred = rooms.find((r) => r.id === preferredRoomId) || null;

  let room = null;
  let fallback = false;
  let keptOriginal = [];

  if (preferred && !preferred.borrowed && !occupied.has(preferred.id)) {
    room = preferred;
  } else {
    if (preferred) {
      // Keep whatever booking already lives in the borrowed room.
      fallback = true;
      keptOriginal = bookings
        .filter((b) => active(b) && b.roomId === preferred.id)
        .map((b) => b.id);
    }
    room =
      rooms.find(
        (r) => r.id !== preferredRoomId && !r.borrowed && !occupied.has(r.id)
      ) || null;
  }

  if (!room) {
    return { ok: false, reason: 'no-room', fallback, keptOriginal };
  }

  const snapshot = Object.freeze(
    sentences.map((s) =>
      Object.freeze({
        id: s.id,
        no: s.no,
        start: s.start,
        end: s.end,
        text: s.text,
        track: s.track,
      })
    )
  );

  const booking = Object.freeze({
    id: idFactory(now),
    channelId: channel.id,
    channelName: channel.name,
    lang: channel.lang,
    roomId: room.id,
    roomName: room.name,
    createdAt: now,
    fallbackFrom: fallback ? preferredRoomId : null,
    snapshot,
  });

  return { ok: true, booking, room, fallback, keptOriginal };
}

// Persist bookings + room lending flags in the browser, with a safe in-memory
// fallback (sandboxed iframes / private mode may forbid storage).
export const STORAGE_KEY = 'subtitle-desk:v1';

export function createBookingStore() {
  let persisted = { rooms: null, bookings: [] };
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') persisted = parsed;
    }
  } catch {
    /* ignore */
  }

  const store = {
    rooms: Array.isArray(persisted.rooms) && persisted.rooms.length
      ? persisted.rooms.map((r) => ({
          id: r.id,
          name: r.name,
          borrowed: !!r.borrowed,
        }))
      : defaultRooms(),
    bookings: Array.isArray(persisted.bookings) ? persisted.bookings : [],
  };

  store.save = () => {
    try {
      globalThis.localStorage?.setItem(
        STORAGE_KEY,
        JSON.stringify({ rooms: store.rooms, bookings: store.bookings })
      );
    } catch {
      /* ignore */
    }
  };

  return store;
}

export function defaultRooms() {
  return [
    { id: 'room-101', name: '教室 101 · 晨光', borrowed: false },
    { id: 'room-102', name: '教室 102 · 海盐', borrowed: false },
    { id: 'room-103', name: '教室 103 · 松针', borrowed: false },
    { id: 'room-104', name: '教室 104 · 灯芯', borrowed: false },
    { id: 'room-105', name: '教室 105 · 石阶', borrowed: false },
    { id: 'room-106', name: '教室 106 · 潮声', borrowed: false },
  ];
}
