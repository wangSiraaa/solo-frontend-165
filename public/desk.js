// The lazy desk UI. No framework; delegated events; no detached listeners.
import {
  findChannelRelations,
  cueKind,
  resolveOverlaps,
} from './core.js';
import {
  scheduleDemo,
  createBookingStore,
} from './booking.js';

const TAB_LABELS = {
  desk: '校订桌',
  relations: '全部关系',
  bookings: '预约簿',
};

const state = {
  view: 'desk',
  course: null,
  mode: 'live', // 'live' (daily) | 'baked' (semester)
  selected: null,
  reports: new Map(),
  overrides: new Map(),
  store: null,
  room: 'room-101',
};

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style') node.setAttribute('style', v);
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(typeof c === 'string' || typeof c === 'number'
      ? document.createTextNode(String(c))
      : c);
  }
  return node;
}

function fmt(ms) {
  if (Math.abs(ms) < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  return `${s}.${String(Math.abs(ms % 1000)).padStart(3, '0')}s`;
}

function ensureCourse() {
  if (state.course) return Promise.resolve(state.course);
  if (!state.coursePromise) {
    const file = state.mode === 'baked' ? './data/course.baked.json' : './data/course.json';
    state.coursePromise = fetch(file, { cache: 'no-cache' })
      .then((res) => {
        if (!res.ok) throw new Error(`课程数据加载失败 (${res.status})`);
        return res.json();
      })
      .then((data) => { state.course = data; return data; });
  }
  return state.coursePromise;
}

function channelById(id) {
  return state.course?.channels.find((c) => c.id === id) || null;
}

function sentencesFor(channel) {
  return state.overrides.get(channel.id) || channel.sentences;
}

// Baked relations (semester) ride along with the course; live mode recomputes
// on demand (daily). Both are verified to agree by scripts/verify.mjs.
function reportFor(channel) {
  if (state.overrides.has(channel.id)) {
    return findChannelRelations(sentencesFor(channel));
  }
  if (state.mode === 'baked' && channel.relations) return channel.relations;
  if (!state.reports.has(channel.id)) {
    state.reports.set(channel.id, findChannelRelations(channel.sentences));
  }
  return state.reports.get(channel.id);
}

let toastTimer = 0;
function toast(message, tone = 'ok') {
  const node = $('#toast');
  node.textContent = message;
  node.className = `toast${tone === 'bad' ? ' bad' : ''}`;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 4200);
}

export async function initDesk(options = {}) {
  state.store = createBookingStore();

  // Bind listeners exactly once per mount; return a disposer so the repeated
  // "open then close the desk" cycle can detach everything and be collected.
  const view = $('#view');
  const boundClick = (e) => onViewClick(e);
  const boundChange = (e) => onViewChange(e);
  view.addEventListener('click', boundClick);
  view.addEventListener('change', boundChange);

  const dispose = () => {
    view.removeEventListener('click', boundClick);
    view.removeEventListener('change', boundChange);
    state.course = null;
    state.coursePromise = null;
    state.reports.clear();
    state.overrides.clear();
    state.store = null;
    state.selected = null;
    view.replaceChildren();
    $('#tabs').replaceChildren();
    $('#foot').textContent = '';
  };

  try {
    await ensureCourse();
  } catch (err) {
    view.replaceChildren(el('p', { class: 'empty', text: String(err.message || err) }));
    return { getState: () => state, dispose };
  }

  state.selected = options.pendingChannel && channelById(options.pendingChannel)
    ? options.pendingChannel
    : (state.course.channels[0]?.id || null);
  if (options.pendingView && TAB_LABELS[options.pendingView]) {
    state.view = options.pendingView;
  }

  renderTabs();
  render();
  const c = state.course.course;
  $('#foot').textContent =
    `${c.name} · ${c.term} · ${state.course.channels.length} 条声道 · ` +
    `${state.course.channels.reduce((n, ch) => n + ch.sentences.length, 0)} 句`;

  // Surface a startup time for the "选声道 → 显示" 1s budget (measured by bench).
  window.__DESK_INIT_MS__ = performance.now();
  return { getState: () => state, dispose };
}

function renderTabs() {
  const tabs = $('#tabs');
  tabs.replaceChildren(
    ...Object.entries(TAB_LABELS).map(([key, label]) =>
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(state.view === key),
        dataset: { tab: key },
        text: label,
        onclick: () => {
          state.view = key;
          renderTabs();
          render();
        },
      })
    ),
    el('button', {
      type: 'button',
      dataset: { mode: state.mode },
      title: '课件一学期换一次时可预存结果；每天都改配音时则现算',
      text: state.mode === 'baked'
        ? '学期模式 · 已装结果（切换为现算）'
        : '日更模式 · 现算核对（切换为预存结果）',
      onclick: () => switchMode(),
    })
  );
}

async function switchMode() {
  state.mode = state.mode === 'baked' ? 'live' : 'baked';
  state.course = null;
  state.coursePromise = null;
  state.reports.clear();
  state.overrides.clear();
  const keep = state.selected;
  try {
    await ensureCourse();
  } catch (err) {
    toast(`切换失败：${err.message || err}`, 'bad');
    return;
  }
  state.selected = keep && channelById(keep) ? keep : state.course.channels[0]?.id;
  renderTabs();
  render();
}

function render() {
  if (!state.course) return;
  if (state.view === 'desk') renderDesk();
  else if (state.view === 'relations') renderRelations();
  else renderBookings();
}

// ---------------------------------------------------------------- 校订桌

function renderDesk() {
  const view = $('#view');
  const channels = state.course.channels;
  const chips = channels.map((ch) => {
    const rep = reportFor(ch);
    return el('button', {
      type: 'button',
      class: `chip${rep.conflicts.length ? ' bad' : ''}`,
      'aria-pressed': String(state.selected === ch.id),
      dataset: { action: 'select', channel: ch.id },
      title: `${ch.lang} · ${ch.track}`,
    },
      el('span', { text: ch.name }),
      el('small', {
        text: `${ch.lang} · ${ch.sentences.length} 句 · ` +
          `${rep.conflicts.length} 冲突 / ${rep.hints.length} 口型`,
      })
    );
  });

  view.replaceChildren(
    el('section', { class: 'panel' },
      el('div', { class: 'row' },
        el('strong', { text: '选择声道' }),
        el('span', { class: 'muted', text: '点选某声道，核对同声道的时间关系' })
      ),
      el('div', { class: 'chips' }, chips)
    ),
    el('div', { dataset: { role: 'detail' } }, channelDetail())
  );
}

function lanePacking(sentences) {
  const normal = sentences
    .filter((s) => cueKind(s) === 'normal')
    .sort((a, b) => a.start - b.start || a.end - b.end || a.no - b.no);
  const tracks = [];
  for (const cue of normal) {
    let track = tracks.find((t) => t.end <= cue.start);
    if (!track) { track = { end: -Infinity, cues: [] }; tracks.push(track); }
    track.cues.push(cue);
    track.end = cue.end;
  }
  return tracks;
}

function timeline(channel, report) {
  const sentences = sentencesFor(channel);
  if (!sentences.length) return el('p', { class: 'empty', text: '该声道暂无句子。' });
  const lo = Math.min(...sentences.map((s) => Math.min(s.start, s.end)));
  const hi = Math.max(...sentences.map((s) => Math.max(s.start, s.end)), lo + 1);
  const span = Math.max(1, hi - lo);
  const pct = (ms) => ((ms - lo) / span) * 100;

  const conflictIds = new Set();
  for (const c of report.conflicts) { conflictIds.add(c.aId); conflictIds.add(c.bId); }

  const lanes = lanePacking(sentences).map((t) =>
    el('div', { class: 'lane' },
      ...t.cues.map((cue) => {
        const left = pct(cue.start);
        const width = pct(cue.end) - left;
        return el('span', {
          class: `c${conflictIds.has(cue.id) ? ' conflict' : ''}`,
          style: `left:${left}%;width:${Math.max(width, 0.2)}%`,
          title: `#${cue.no} ${cue.start}→${cue.end}ms ${cue.text || ''}`,
        });
      })
    )
  );

  const hintLane = report.hints.length
    ? el('div', { class: 'lane hints' },
        ...report.hints.map((h) =>
          el('span', {
            class: 'h',
            style: `left:${pct(h.start)}%`,
            title: `口型 #${h.no} @ ${h.start}ms`,
          })
        )
      )
    : null;

  return el('div', { class: 'lanes' },
    ...lanes,
    hintLane,
    el('div', { class: 'legend' },
      el('span', {}, el('i', { class: 'dot', style: 'background:#3a7bd5' }), '句子'),
      el('span', {}, el('i', { class: 'dot', style: 'background:#ff6b7a' }), '参与冲突'),
      el('span', {}, el('i', { class: 'dot', style: 'background:#ffb454' }), '零长口型'),
      el('span', { class: 'muted', text: `窗口 ${fmt(lo)} – ${fmt(hi)}` })
    )
  );
}

function conflictTable(report, sentences) {
  if (!report.conflicts.length) {
    return el('p', { class: 'empty', text: '该声道没有正长度共用的句子。' });
  }
  const byNo = new Map(sentences.map((s) => [s.no, s]));
  return el('table', {},
    el('thead', {}, el('tr', {},
      el('th', { text: '句号对' }), el('th', { text: '共用区间' }),
      el('th', { text: '长度' }), el('th', { text: '包含' }), el('th', { text: '文本' })
    )),
    el('tbody', {},
      ...report.conflicts.map((c) => {
        const a = byNo.get(c.aNo); const b = byNo.get(c.bNo);
        return el('tr', {},
          el('td', { text: `#${c.aNo} ↔ #${c.bNo}` }),
          el('td', { text: `${c.start} – ${c.end} ms` }),
          el('td', { text: `${c.overlapMs} ms` }),
          el('td', {}, el('span', { class: `pill ${c.contains ? 'warn' : ''}`, text: c.contains ? '包含' : '—' })),
          el('td', { class: 'muted', text: `${a?.text || ''} ／ ${b?.text || ''}` })
        );
      })
    )
  );
}

function hintTable(report, sentences) {
  if (!report.hints.length) {
    return el('p', { class: 'empty', text: '该声道没有零长口型提示。' });
  }
  const byNo = new Map(sentences.map((s) => [s.no, s]));
  return el('table', {},
    el('thead', {}, el('tr', {},
      el('th', { text: '句号' }), el('th', { text: '时刻' }), el('th', { text: '文本' })
    )),
    el('tbody', {},
      ...report.hints.map((h) =>
        el('tr', {},
          el('td', { text: `#${h.no}` }),
          el('td', { text: `${h.start} ms（零长）` }),
          el('td', { class: 'muted', text: h.text || byNo.get(h.no)?.text || '' })
        )
      )
    )
  );
}

function touchingTable(report) {
  if (!report.touching.length) {
    return el('p', { class: 'empty', text: '没有仅在一端相接的相邻句。' });
  }
  return el('table', {},
    el('thead', {}, el('tr', {},
      el('th', { text: '句号对' }), el('th', { text: '相接时刻' }), el('th', { text: '判定' })
    )),
    el('tbody', {},
      ...report.touching.map((t) =>
        el('tr', {},
          el('td', { text: `#${t.aNo} ↔ #${t.bNo}` }),
          el('td', { text: `${t.at} ms` }),
          el('td', {}, el('span', { class: 'pill ok', text: '仅相接 · 不算重叠' }))
        )
      )
    )
  );
}

function channelDetail() {
  const channel = channelById(state.selected);
  if (!channel) return el('p', { class: 'empty', text: '请选择一条声道。' });
  const sentences = sentencesFor(channel);
  const report = reportFor(channel);
  const repaired = state.overrides.has(channel.id);
  const canBook = report.conflicts.length === 0;

  return el('section', { class: 'panel', dataset: { role: 'detail-body', channel: channel.id } },
    el('div', { class: 'row' },
      el('h2', { text: channel.name, style: 'margin:0' }),
      el('span', { class: `pill ${canBook ? 'ok' : 'bad'}`,
        text: canBook ? '可排入演示' : `${report.conflicts.length} 对冲突` }),
      repaired ? el('span', { class: 'pill warn', text: '已消冲突（本次会话）' }) : null
    ),
    el('p', { class: 'muted',
      text: `${channel.lang} · ${channel.track} · ${sentences.length} 句 · 口径：同声道 + 正长度共用` }),

    el('h3', { text: '时间关系' }),
    timeline(channel, report),

    el('h3', { text: `冲突句对（${report.conflicts.length}）` }),
    conflictTable(report, sentences),

    el('h3', { text: `零长口型提示（${report.hints.length}）` }),
    hintTable(report, sentences),

    el('h3', { text: `仅一端相接（${report.touching.length}）` }),
    touchingTable(report),

    el('h3', { text: '排入演示预约簿' }),
    el('div', { class: 'row' },
      el('label', { for: 'roomSel', text: '首选教室' }),
      el('select', { id: 'roomSel', dataset: { role: 'room' } },
        ...state.store.rooms.map((r) =>
          el('option', {
            value: r.id,
            text: `${r.name}${r.borrowed ? '（借出）' : ''}`,
            selected: r.id === state.room ? 'selected' : null,
          })
        )
      ),
      el('button', {
        class: 'primary',
        type: 'button',
        dataset: { action: 'book', channel: channel.id },
        disabled: canBook ? null : 'disabled',
        text: canBook ? '预约整节演示' : '存在冲突，无法预约',
      }),
      el('button', {
        class: 'primary',
        type: 'button',
        dataset: { action: 'repair', channel: channel.id },
        disabled: repaired ? 'disabled' : null,
        text: repaired ? '冲突已清除' : '自动消除冲突（保持句序）',
      })
    ),
    el('p', { class: 'muted', style: 'margin:8px 0 0',
      text: '预约以"整节演示"为单位：只要出现任何一对冲突就不能排入；' +
        '教室借出不会挤掉原预约，会自动改用另一间空教室。' })
  );
}

// ---------------------------------------------------------------- 全部关系

function renderRelations() {
  const view = $('#view');
  let totalC = 0; let totalH = 0;
  const sections = state.course.channels.map((ch) => {
    const rep = reportFor(ch);
    totalC += rep.conflicts.length;
    totalH += rep.hints.length;
    const sents = sentencesFor(ch);
    return el('section', { class: 'panel' },
      el('div', { class: 'row' },
        el('h3', { text: ch.name, style: 'margin:0' }),
        el('span', { class: 'pill bad', text: `${rep.conflicts.length} 冲突` }),
        el('span', { class: 'pill warn', text: `${rep.hints.length} 口型` }),
        el('span', { class: 'muted', text: `${ch.lang} · ${ch.track}` })
      ),
      conflictTable(rep, sents),
      el('h4', { text: '零长口型提示' }),
      hintTable(rep, sents)
    );
  });

  view.replaceChildren(
    el('section', { class: 'panel' },
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('b', { text: String(totalC) }), el('span', { class: 'muted', text: '全部冲突句对' })),
        el('div', { class: 'stat' }, el('b', { text: String(totalH) }), el('span', { class: 'muted', text: '零长口型提示' })),
        el('div', { class: 'stat' }, el('b', { text: String(state.course.channels.length) }), el('span', { class: 'muted', text: '声道' }))
      ),
      el('p', { class: 'muted', text: '本节按声道列出全部冲突与单点口型提示；仅一端相接的句子不计入冲突。' })
    ),
    ...sections
  );
}

// ---------------------------------------------------------------- 预约簿

function renderBookings() {
  const view = $('#view');
  const active = state.store.bookings.filter((b) => b.status !== 'cancelled');

  const roomCards = state.store.rooms.map((r) => {
    const held = active.filter((b) => b.roomId === r.id);
    return el('div', { class: 'panel', style: 'margin:0' },
      el('div', { class: 'row' },
        el('strong', { text: r.name }),
        el('span', { class: `pill ${r.borrowed ? 'bad' : held.length ? 'warn' : 'ok'}`,
          text: r.borrowed ? '借出' : held.length ? '有预约' : '空闲' })
      ),
      el('div', { class: 'row', style: 'margin-top:8px' },
        el('button', {
          type: 'button',
          class: 'primary',
          dataset: { action: 'toggle-room', room: r.id },
          text: r.borrowed ? '标记为已归还' : '标记为借出',
        }),
        el('span', { class: 'muted', text: held.length ? `现有 ${held.length} 条预约` : '无预约' })
      )
    );
  });

  const bookingList = active.length
    ? el('div', {},
        ...active.map((b) =>
          el('section', { class: 'panel', dataset: { role: 'booking', id: b.id } },
            el('div', { class: 'row' },
              el('strong', { text: b.channelName }),
              el('span', { class: 'muted', text: `${b.roomName} · 预约号 ${b.id}` }),
              b.fallbackFrom ? el('span', { class: 'pill warn', text: '首选教室借出，已改派空教室' }) : null
            ),
            el('details', {},
              el('summary', { text: `字幕目录快照（${b.snapshot.length} 句，保留当时顺序与句号）` }),
              el('table', {},
                el('thead', {}, el('tr', {},
                  el('th', { text: '序' }), el('th', { text: '句号' }),
                  el('th', { text: '时段' }), el('th', { text: '文本' })
                )),
                el('tbody', {},
                  ...b.snapshot.map((s, i) =>
                    el('tr', {},
                      el('td', { class: 'muted', text: String(i + 1) }),
                      el('td', { text: `#${s.no}` }),
                      el('td', { text: `${s.start}–${s.end}` }),
                      el('td', { class: 'muted', text: s.text || '' })
                    )
                  )
                )
              )
            )
          )
        )
      )
    : el('p', { class: 'empty', text: '预约簿还是空的。到校订桌挑一条无冲突的声道预约演示。' });

  view.replaceChildren(
    el('section', { class: 'panel' },
      el('h2', { text: '教室借还' }),
      el('p', { class: 'muted', text: '预约簿独立维护教室是否借出。借出教室的既有预约会被保留，新演示改用其他空教室。' }),
      el('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fill,minmax(220px,1fr))' }, ...roomCards)
    ),
    el('section', { class: 'panel' },
      el('h2', { text: `演示预约（${active.length}）` }),
      bookingList
    )
  );
}

// ---------------------------------------------------------------- events

function onViewChange(event) {
  if (event.target.dataset.role === 'room') state.room = event.target.value;
}

function onViewClick(event) {
  const btn = event.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'select') {
    state.selected = btn.dataset.channel;
    const detail = $('[data-role="detail"]', $('#view'));
    if (detail) detail.replaceChildren(channelDetail());
    for (const chip of document.querySelectorAll('[data-action="select"]')) {
      chip.setAttribute('aria-pressed', String(chip.dataset.channel === state.selected));
    }
  } else if (action === 'repair') {
    const channel = channelById(btn.dataset.channel);
    state.overrides.set(channel.id, resolveOverlaps(sentencesFor(channel)));
    toast('已按句序消除冲突：相邻句至多相接，不再正长度重叠。');
    renderDesk();
  } else if (action === 'book') {
    bookChannel(btn.dataset.channel);
  } else if (action === 'toggle-room') {
    const room = state.store.rooms.find((r) => r.id === btn.dataset.room);
    if (room) {
      room.borrowed = !room.borrowed;
      state.store.save();
      renderBookings();
    }
  }
}

function bookChannel(channelId) {
  const channel = channelById(channelId);
  const sentences = sentencesFor(channel);
  const report = reportFor(channel);
  const result = scheduleDemo({
    rooms: state.store.rooms,
    bookings: state.store.bookings,
    channel,
    sentences,
    report,
    preferredRoomId: state.room,
    now: Date.now(),
  });
  if (!result.ok) {
    if (result.reason === 'conflict') {
      toast('存在冲突句对，整节演示无法排入预约簿。', 'bad');
    } else if (result.reason === 'no-room') {
      toast('没有可用空教室（其余均已借出或已被预约）。', 'bad');
    }
    return;
  }
  state.store.bookings.push({ ...result.booking, status: 'booked' });
  state.store.save();
  if (result.fallback) {
    toast(`首选教室已借出，原预约保留；本次演示改派到 ${result.room.name}。`);
  } else {
    toast(`已排入 ${result.room.name}。字幕目录快照已封存。`);
  }
  renderDesk();
}
