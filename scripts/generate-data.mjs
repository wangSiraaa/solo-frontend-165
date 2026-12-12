// Deterministic synthetic course generator.
//
// Produces 8 channels x 64 sentences = 512 sentences of fictional labels.
// Times are integer milliseconds. Each channel is built to contain:
//   - at least one positive-length conflict (including a containment case),
//   - at least one pair that only touches at one endpoint (NOT a conflict),
//   - at least one zero-length lip-sync hint (口型提示),
//   - a "wild dub label" (虚构标签) instead of a real audio track name.

const CHANNELS = [
  { id: 'ch-01', name: '第一声道 · 法语精读', lang: 'fr', track: 'MOCK-FR-α（虚构标签）' },
  { id: 'ch-02', name: '第二声道 · 德语视译', lang: 'de', track: 'MOCK-DE-β（虚构标签）' },
  { id: 'ch-03', name: '第三声道 · 日语听解', lang: 'ja', track: 'MOCK-JA-γ（虚构标签）' },
  { id: 'ch-04', name: '第四声道 · 西班牙语', lang: 'es', track: 'MOCK-ES-δ（虚构标签）' },
  { id: 'ch-05', name: '第五声道 · 韩语口语', lang: 'ko', track: 'MOCK-KO-ε（虚构标签）' },
  { id: 'ch-06', name: '第六声道 · 俄语朗读', lang: 'ru', track: 'MOCK-RU-ζ（虚构标签）' },
  { id: 'ch-07', name: '第七声道 · 意大利语', lang: 'it', track: 'MOCK-IT-η（虚构标签）' },
  { id: 'ch-08', name: '第八声道 · 葡萄牙语', lang: 'pt', track: 'MOCK-PT-θ（虚构标签）' },
];

// Fictional subtitle text fragments per language. No real production audio.
const PHRASES = {
  fr: ['Bonjour, bienvenue au cours.', 'Répétez après moi, s’il vous plaît.', 'Le subjonctif, encore une fois.', 'Très bien, on continue.', 'Écoutez la prononciation.'],
  de: ['Guten Tag, willkommen zum Kurs.', 'Sprechen Sie bitte nach.', 'Der Konjunktiv, noch einmal.', 'Sehr gut, weiter geht es.', 'Hören Sie die Aussprache.'],
  ja: ['こんにちは、授業へようこそ。', 'あとについて言ってください。', '仮定法をもう一度。', 'とても良いです、続けます。', '発音を聞いてください。'],
  es: ['Hola, bienvenidos al curso.', 'Repitan después de mí, por favor.', 'El subjuntivo, otra vez.', 'Muy bien, seguimos.', 'Escuchen la pronunciación.'],
  ko: ['안녕하세요, 수업에 오신 것을 환영합니다.', '저를 따라 말해 보세요.', '가정법을 다시 한 번.', '아주 좋아요, 계속합니다.', '발음을 들어 보세요.'],
  ru: ['Здравствуйте, добро пожаловать на курс.', 'Повторите за мной, пожалуйста.', 'Сослагательное наклонение, ещё раз.', 'Очень хорошо, продолжаем.', 'Послушайте произношение.'],
  it: ['Ciao, benvenuti al corso.', 'Ripetete dopo di me, per favore.', 'Il congiuntivo, ancora una volta.', 'Molto bene, continuiamo.', 'Ascoltate la pronuncia.'],
  pt: ['Olá, bem-vindos ao curso.', 'Repitam depois de mim, por favor.', 'O subjuntivo, mais uma vez.', 'Muito bem, continuamos.', 'Ouçam a pronúncia.'],
};

// Small deterministic PRNG (mulberry32) so the dataset is reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildChannel(ch, chIndex) {
  const rand = rng(1000 + chIndex * 97);
  const phrases = PHRASES[ch.lang];
  const sentences = [];

  let t = 200;
  let lastNormalEnd = null;
  // 60 generated cues + 4 guaranteed tail cues = exactly 64 per channel.
  for (let i = 0; i < 60; i++) {
    const no = i + 1;
    const kind = pickKind(i, chIndex);
    const dur = kind === 'hint' ? 0 : 260 + Math.floor(rand() * 520);

    if (kind === 'hint') {
      sentences.push({
        id: `${ch.id}-${String(no).padStart(3, '0')}`,
        no,
        start: t,
        end: t,
        text: `［口型］${phrases[i % phrases.length]}`,
        kind: 'hint',
      });
      t += 120 + Math.floor(rand() * 120);
      continue;
    }

    let start = t;
    let end = start + dur;

    // Inject a genuine conflict every so often, including containment.
    if (kind === 'overlap') {
      start = Math.max(0, start - Math.floor(dur * (0.3 + rand() * 0.3)));
    } else if (kind === 'touch' && lastNormalEnd != null) {
      // Start exactly where the previous normal cue ended: zero shared length,
      // so this is a "仅一端相接" case and must NOT be a conflict.
      start = lastNormalEnd;
      end = start + dur;
    }

    sentences.push({
      id: `${ch.id}-${String(no).padStart(3, '0')}`,
      no,
      start,
      end,
      text: phrases[i % phrases.length],
      kind: 'normal',
    });
    lastNormalEnd = end;
    t = end + 80 + Math.floor(rand() * 200);
  }

  // Guarantee a containment pair using two explicit sentences appended at the
  // tail, with unique sentence numbers, so the dataset always exercises it.
  const base = sentences[sentences.length - 1].end + 1600;
  const nextNo = sentences.length + 1;
  sentences.push({
    id: `${ch.id}-${String(nextNo).padStart(3, '0')}`,
    no: nextNo,
    start: base,
    end: base + 2400,
    text: `［整段］${phrases[0]}`,
    kind: 'normal',
  });
  const innerNo = nextNo + 1;
  sentences.push({
    id: `${ch.id}-${String(innerNo).padStart(3, '0')}`,
    no: innerNo,
    start: base + 600,
    end: base + 1200,
    text: `［内含］${phrases[1]}`,
    kind: 'normal',
  });
  t = base + 2400 + 200;

  // A guaranteed touching neighbour: starts exactly where the previous normal
  // cue ended (base + 2400), so it only shares an endpoint — not a conflict.
  const touchNo = sentences.length + 1;
  const prevEnd = base + 2400;
  sentences.push({
    id: `${ch.id}-${String(touchNo).padStart(3, '0')}`,
    no: touchNo,
    start: prevEnd,
    end: prevEnd + 900,
    text: `［相接］${phrases[2]}`,
    kind: 'normal',
  });
  lastNormalEnd = prevEnd + 900;

  // A zero-length hint sitting exactly on a sentence boundary (must NOT join
  // conflict detection, and must be listed separately).
  const hintNo = sentences.length + 1;
  sentences.push({
    id: `${ch.id}-${String(hintNo).padStart(3, '0')}`,
    no: hintNo,
    start: prevEnd + 450,
    end: prevEnd + 450,
    text: `［口型］${phrases[3]}`,
    kind: 'hint',
  });

  // Keep the declared order stable by sentence number; the input ordering the
  // verifier shuffles is handled by the core, not here.
  sentences.sort((a, b) => a.no - b.no);
  return sentences;
}

function pickKind(i, chIndex) {
  const mod = (i + chIndex) % 17;
  if (mod === 0) return 'hint';
  if (mod === 3) return 'touch';
  if (mod === 5) return 'overlap';
  if (mod === 9) return 'contain';
  return 'normal';
}

export function buildCourse() {
  const channels = CHANNELS.map((ch, idx) => ({
    ...ch,
    sentences: buildChannel(ch, idx),
  }));
  return {
    schema: 1,
    course: {
      id: 'demo-course-512',
      name: '合成课程 · 八声道五百一十二句',
      term: '2026 秋季学期',
      note: '全部音轨为虚构标签，仅用于演示时间关系。',
    },
    channels,
  };
}

export { CHANNELS };
