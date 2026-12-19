/* Kartu Kotoba versi GitHub Pages (standalone).
   Tampilan dan perilaku sama persis dengan versi Muse karena memakai
   bundle client yang sama (bundle.js + styles.css). Berkas ini hanya
   mengganti lapisan data: aksi yang di Muse dilayani server Space,
   di sini dilayani lokal dari vocab.json + localStorage, dan login
   email Supabase dilakukan langsung dari browser pengguna sendiri.
   Tidak ada progres, akun, email, atau token siapa pun yang tertanam
   di berkas ini; progres hanya tersinkron lewat akun Supabase saat
   pengguna masuk sendiri. */

const LOCAL_KEY = "kotoba-snapshot-local";
const STROKE_KEY = "kotoba-stroke-cache-v2";
const LEVELS = ["N4", "N3", "N2"];
const FREEZE_WEEKLY_LIMIT = 3;
const FREEZE_MAX_BALANCE = 3;
const LEITNER_INTERVAL_DAYS = [0, 1, 2, 4, 8, 16, 30];
const DAY_MS = 86400000;
const nativeFetch = window.fetch.bind(window);

/* ---------- Snapshot progres lokal ---------- */

function emptySnapshot() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    dailyTarget: 20,
    progress: [],
    studyDays: [],
    streak: {
      freezeBalance: 3,
      freezeAwardsGranted: 0,
      freezesUsed: 0,
      lastFreezeDay: null,
    },
    quiz: [],
    customWords: [],
  };
}

function clampBox(box) {
  return Math.min(6, Math.max(0, Math.trunc(Number(box) || 0)));
}

function derivedStatus(entry) {
  if (!entry || !entry.seen) return null;
  if (clampBox(entry.box) >= 5) return "hafal";
  if (entry.lastResult === "salah") return "belum";
  return "ragu";
}

/* Entri lama tanpa field Leitner dipetakan tanpa menghapus progres:
   hafal lama box 5, ragu box 3, belum box 1 hasil terakhir salah. */
function normalizeProgressEntry(entry) {
  const base = entry && typeof entry === "object" ? entry : {};
  if (base.box !== undefined && base.box !== null) {
    return {
      wordId: String(base.wordId ?? ""),
      box: clampBox(base.box),
      dueAt: base.dueAt ?? null,
      correctCount: Math.max(0, Math.trunc(Number(base.correctCount) || 0)),
      wrongCount: Math.max(0, Math.trunc(Number(base.wrongCount) || 0)),
      lastResult: base.lastResult ?? null,
      seen: Boolean(base.seen ?? true),
      reviews: Math.max(0, Math.trunc(Number(base.reviews) || 0)),
      updatedAt: base.updatedAt ?? null,
      status: base.status ?? null,
    };
  }
  const updated = Date.parse(base.updatedAt) || Date.now();
  const common = {
    wordId: String(base.wordId ?? ""),
    seen: true,
    reviews: Math.max(1, Math.trunc(Number(base.reviews) || 0)),
    updatedAt: new Date(updated).toISOString(),
  };
  if (base.status === "hafal") {
    return { ...common, box: 5, dueAt: new Date(updated + 16 * DAY_MS).toISOString(), correctCount: 1, wrongCount: 0, lastResult: "benar", status: "hafal" };
  }
  if (base.status === "ragu") {
    return { ...common, box: 3, dueAt: new Date(updated + 4 * DAY_MS).toISOString(), correctCount: 1, wrongCount: 0, lastResult: "benar", status: "ragu" };
  }
  return { ...common, box: 1, dueAt: new Date(updated + DAY_MS).toISOString(), correctCount: 0, wrongCount: 1, lastResult: "salah", status: "belum" };
}

function normalizeSnapshot(value) {
  const base = emptySnapshot();
  const snap = { ...base, ...(value && typeof value === "object" ? value : {}) };
  snap.dailyTarget =
    Number.isInteger(snap.dailyTarget) && snap.dailyTarget >= 1 && snap.dailyTarget <= 200
      ? Math.max(20, snap.dailyTarget)
      : base.dailyTarget;
  snap.progress = (Array.isArray(snap.progress) ? snap.progress : [])
    .map(normalizeProgressEntry)
    .filter((entry) => entry.wordId);
  snap.studyDays = (Array.isArray(snap.studyDays) ? snap.studyDays : [])
    .filter((entry) => entry && typeof entry.day === "string")
    .map((entry) => ({
      day: entry.day,
      cards: Math.max(0, Math.trunc(Number(entry.cards) || 0)),
      frozen: Boolean(entry.frozen),
    }))
    .sort((a, b) => a.day.localeCompare(b.day));
  snap.quiz = (Array.isArray(snap.quiz) ? snap.quiz : []).filter(
    (entry) => entry && typeof entry === "object",
  );
  snap.customWords = (Array.isArray(snap.customWords) ? snap.customWords : []).filter(
    (entry) => entry && typeof entry === "object" && entry.id,
  );
  snap.streak = {
    ...base.streak,
    ...(snap.streak && typeof snap.streak === "object" ? snap.streak : {}),
  };
  snap.streak.freezeBalance = Math.min(
    FREEZE_MAX_BALANCE,
    Math.max(0, Math.trunc(Number(snap.streak.freezeBalance) || 0)),
  );
  snap.streak.freezeAwardsGranted = Math.max(
    0,
    Math.trunc(Number(snap.streak.freezeAwardsGranted) || 0),
  );
  snap.streak.freezesUsed = Math.max(
    0,
    Math.trunc(Number(snap.streak.freezesUsed) || 0),
  );
  snap.streak.lastFreezeDay = snap.streak.lastFreezeDay ?? null;
  return snap;
}

function loadLocalSnapshot() {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    if (!raw) return emptySnapshot();
    return normalizeSnapshot(JSON.parse(raw));
  } catch {
    return emptySnapshot();
  }
}

let snapshot = loadLocalSnapshot();
let vocabPromise = null;
let vocabWords = [];

function saveLocal() {
  snapshot.updatedAt = new Date().toISOString();
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify(snapshot));
  } catch {
    // Abaikan bila penyimpanan penuh, progres sesi ini tetap jalan.
  }
}

function saveAndSync() {
  saveLocal();
}

/* ---------- Leitner, streak, Freeze (sama dengan server Muse) ---------- */

function gradeEntry(prev, grade, now = Date.now()) {
  const base = prev ?? {
    box: 0, dueAt: null, correctCount: 0, wrongCount: 0,
    lastResult: null, seen: false, reviews: 0,
  };
  const boxBefore = clampBox(base.box);
  let next;
  if (grade === "belum") {
    next = {
      ...base,
      box: clampBox(boxBefore - 1),
      dueAt: new Date(now).toISOString(),
      wrongCount: (base.wrongCount ?? 0) + 1,
      lastResult: "salah",
    };
  } else {
    const box = clampBox(boxBefore + 2);
    next = {
      ...base,
      box,
      dueAt: new Date(now + LEITNER_INTERVAL_DAYS[box] * DAY_MS).toISOString(),
      correctCount: (base.correctCount ?? 0) + 1,
      lastResult: "benar",
    };
  }
  next.seen = true;
  next.reviews = (base.reviews ?? 0) + 1;
  next.updatedAt = new Date(now).toISOString();
  next.status = derivedStatus(next);
  return next;
}

function queueGroup(entry, now) {
  if (!entry || !entry.seen) return 0;
  if (entry.lastResult === "salah") return 1;
  if (!entry.dueAt || Date.parse(entry.dueAt) <= now) return 2;
  return 3;
}

function compareQueue(a, b, now) {
  const groupA = queueGroup(a, now);
  const groupB = queueGroup(b, now);
  if (groupA !== groupB) return groupA - groupB;
  if (groupA === 1 && (a.wrongCount ?? 0) !== (b.wrongCount ?? 0)) {
    return (b.wrongCount ?? 0) - (a.wrongCount ?? 0);
  }
  if (groupA >= 2) {
    const dueA = a.dueAt ? Date.parse(a.dueAt) : Number.NEGATIVE_INFINITY;
    const dueB = b.dueAt ? Date.parse(b.dueAt) : Number.NEGATIVE_INFINITY;
    if (dueA !== dueB) return dueA - dueB;
    if (clampBox(a.box) !== clampBox(b.box)) return clampBox(a.box) - clampBox(b.box);
  }
  return 0;
}

function jakartaDay(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const ms = Date.parse(`${parts}T00:00:00Z`) + offsetDays * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

function shiftDay(day, offsetDays) {
  const ms = Date.parse(`${day}T00:00:00Z`) + offsetDays * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

function dayDiff(from, to) {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
}

function weekStartSunday(day) {
  return shiftDay(day, -new Date(`${day}T00:00:00Z`).getUTCDay());
}

function frozenCountInWeek(days, day) {
  const sunday = weekStartSunday(day);
  return days.filter(
    (entry) => entry.frozen && entry.day >= sunday && entry.day <= day,
  ).length;
}

/* Sisa Freeze minggu ini: mulai 3/3, terpakai satu 2/3, lalu 1/3,
   dan 0/3 bila habis. */
function freezeRemaining(days, today) {
  return Math.max(
    0,
    FREEZE_WEEKLY_LIMIT - frozenCountInWeek(days, today),
  );
}

function canFreeze(days, candidateDays) {
  const frozenDays = new Set(
    days.filter((entry) => entry.frozen).map((entry) => entry.day),
  );
  for (const candidate of [...candidateDays].sort()) {
    frozenDays.add(candidate);
    const sunday = weekStartSunday(candidate);
    const saturday = shiftDay(sunday, 6);
    let count = 0;
    for (const day of frozenDays) {
      if (day >= sunday && day <= saturday && day <= candidate) count += 1;
    }
    if (count > FREEZE_WEEKLY_LIMIT) return false;
  }
  return true;
}

/* Seluruh celah hanya dibekukan bila jatah minggu itu cukup
   menutupnya semua, supaya Freeze tidak terbuang sementara streak
   tetap putus. Hari ini tidak dibekukan karena belum selesai. */
function planFreezeDays(days, today) {
  const sorted = days
    .filter((entry) => entry.day <= today)
    .sort((a, b) => a.day.localeCompare(b.day));
  const last = sorted[sorted.length - 1];
  if (!last) return [];
  const gapDays = [];
  if (last.day < today) {
    const gapCount = dayDiff(last.day, today) - 1;
    for (let i = 1; i <= gapCount; i++) gapDays.push(shiftDay(last.day, i));
  } else if (sorted.length >= 2) {
    const prev = sorted[sorted.length - 2];
    if (prev) {
      const gapCount = dayDiff(prev.day, today) - 1;
      for (let i = 1; i <= gapCount; i++) gapDays.push(shiftDay(prev.day, i));
    }
  }
  if (gapDays.length === 0) return [];
  return canFreeze(sorted, gapDays) ? gapDays : [];
}

function reconcileStreak() {
  const days = snapshot.studyDays;
  const state = snapshot.streak;
  const today = jakartaDay();
  const frozenDays = planFreezeDays(days, today);
  if (frozenDays.length > 0) {
    for (const day of frozenDays) {
      if (!days.some((entry) => entry.day === day)) {
        days.push({ day, cards: 0, frozen: true });
      }
    }
    days.sort((a, b) => a.day.localeCompare(b.day));
    state.freezesUsed += frozenDays.length;
    state.lastFreezeDay = frozenDays[frozenDays.length - 1];
  }
  state.freezeBalance = freezeRemaining(days, today);
}

function computeStreak() {
  reconcileStreak();
  const byDay = new Map(snapshot.studyDays.map((entry) => [entry.day, entry]));
  const today = jakartaDay();
  const todayRow = byDay.get(today);
  const studiedToday = Boolean(todayRow && !todayRow.frozen);
  const frozenToday = Boolean(todayRow && todayRow.frozen);
  let current = 0;
  let offset = todayRow ? 0 : -1;
  for (;;) {
    const row = byDay.get(jakartaDay(offset));
    if (!row) break;
    if (!row.frozen) current += 1;
    offset -= 1;
  }
  let best = 0;
  let chain = 0;
  let prevDay = null;
  for (const row of [...snapshot.studyDays].sort((a, b) => a.day.localeCompare(b.day))) {
    if (prevDay === null || dayDiff(prevDay, row.day) !== 1) chain = 0;
    if (!row.frozen) chain += 1;
    best = Math.max(best, chain);
    prevDay = row.day;
  }
  const sunday = shiftDay(today, -new Date(`${today}T00:00:00Z`).getUTCDay());
  return {
    current,
    best,
    studiedToday,
    frozenToday,
    todayCards: todayRow?.cards ?? 0,
    dailyTarget: snapshot.dailyTarget,
    freezeBalance: snapshot.streak.freezeBalance,
    freezeUsedThisWeek: frozenCountInWeek(snapshot.studyDays, today),
    freezeRemaining: freezeRemaining(snapshot.studyDays, today),
    week: Array.from({ length: 7 }, (_, i) => {
      const day = shiftDay(sunday, i);
      const row = day <= today ? byDay.get(day) : undefined;
      return {
        day,
        state: !row ? "kosong" : row.frozen ? "beku" : "belajar",
      };
    }),
    totalStudiedDays: snapshot.studyDays.filter((entry) => !entry.frozen).length,
  };
}

function recordStudyDay(cards = 0) {
  const today = jakartaDay();
  const existing = snapshot.studyDays.find((entry) => entry.day === today);
  if (existing?.frozen) {
    existing.frozen = false;
    existing.cards += cards;
    snapshot.streak.freezeBalance = freezeRemaining(
      snapshot.studyDays,
      today,
    );
    snapshot.streak.freezesUsed = Math.max(0, snapshot.streak.freezesUsed - 1);
    if (snapshot.streak.lastFreezeDay === today) {
      snapshot.streak.lastFreezeDay = null;
    }
  } else if (existing) {
    existing.cards += cards;
  } else {
    snapshot.studyDays.push({ day: today, cards, frozen: false });
    snapshot.studyDays.sort((a, b) => a.day.localeCompare(b.day));
  }
}

/* ---------- Kosakata dan kartu ---------- */

async function loadVocab() {
  if (!vocabPromise) {
    vocabPromise = nativeFetch("./vocab.json")
      .then((response) => {
        if (!response.ok) throw new Error("vocab.json gagal dimuat");
        return response.json();
      })
      .then((words) => {
        vocabWords = Array.isArray(words) ? words : [];
        return vocabWords;
      })
      .catch((error) => {
        vocabPromise = null;
        throw error;
      });
  }
  return vocabPromise;
}

function allWords() {
  const custom = snapshot.customWords.map((word) => ({
    id: word.id,
    word: word.word,
    reading: word.reading,
    romaji: word.romaji ?? "",
    meanings: [word.meaning],
    pos: [],
    level: word.level,
    exampleJa: word.exampleJa ?? null,
    exampleFurigana: null,
    exampleId: null,
    sortOrder: word.sortOrder ?? 100000,
    isCustom: true,
  }));
  return [...vocabWords, ...custom].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
  );
}

function progressByWord() {
  return new Map(snapshot.progress.map((entry) => [entry.wordId, entry]));
}

function toCard(word, progress) {
  const entry = progress.get(word.id);
  return {
    id: word.id,
    word: word.word,
    reading: word.reading,
    romaji: word.romaji ?? "",
    meanings: Array.isArray(word.meanings) ? word.meanings : [],
    pos: Array.isArray(word.pos) ? word.pos : [],
    level: word.level,
    isCustom: Boolean(word.isCustom),
    exampleJa: word.exampleJa ?? null,
    exampleFurigana: word.exampleFurigana ?? null,
    exampleId: word.exampleId ?? null,
    status: entry ? derivedStatus(entry) : null,
    reviews: entry?.reviews ?? 0,
    box: entry ? clampBox(entry.box) : 0,
    dueAt: entry?.dueAt ?? null,
    correctCount: entry?.correctCount ?? 0,
    wrongCount: entry?.wrongCount ?? 0,
    lastResult: entry?.lastResult ?? null,
    seen: Boolean(entry?.seen),
  };
}

function isHardCard(card) {
  return card.seen && (card.box < 5 || card.lastResult === "salah");
}

/* Katakana gampang kalah prioritas dari kata asli Jepang
   berkanji/hiragana di antrean belajar dan chat, tanpa dihapus dari
   daftar kata. Katakana panjang atau tidak transparan tetap normal. */
const HARD_KATAKANA_WORDS = new Set([
  "アルバイト",
  "コンセント",
  "マンション",
  "ワンピース",
  "ファスナー",
  "フライパン",
  "ネックレス",
  "シャッター",
  "コンクール",
  "ランニング",
  "ワープロ",
  "ガソリン",
  "ハンドル",
  "マフラー",
  "スマート",
  "サークル",
  "スタンド",
  "ホーム",
  "ダイヤ",
  "パート",
  "ソフト",
  "レジ",
  "ビル",
  "バン",
  "パス",
  "ミス",
  "コック",
  "パンツ",
  "バック",
  "カラー",
  "ミシン",
  "ペンチ",
  "バケツ",
  "インキ",
  "タイア",
  "サービス",
  "マスター",
  "ライター",
  "オーバー",
  "グランド",
]);
/* N4 terlalu dasar kalah prioritas di antrean soal, tanpa dihapus
   dari daftar atau progres. */
const EASY_N4_WORDS = new Set([
  "あ", "うん", "あいさつする", "合う", "空く", "浅い", "味", "遊び",
  "集まる", "集める", "謝る", "生きる", "急ぐ", "一度", "いっぱい", "糸",
  "植える", "打つ", "写す", "移る", "裏", "運転", "運動", "枝",
  "選ぶ", "おかしい", "遅れる", "踊る", "驚く", "お祭り", "お土産", "おもちゃ",
  "表", "親", "折る", "折れる", "終わり", "帰り", "変える", "鏡",
  "堅い", "形", "勝つ", "必ず", "壁", "髪", "彼ら", "変わる",
  "客", "きっと", "気分", "決まる", "決める", "着物", "近所", "空気",
  "雲", "比べる", "毛", "計画", "警察", "景色", "決して", "研究",
  "高校生", "工場", "校長", "交通", "国際", "故障", "ごちそう", "このあいだ",
  "このごろ", "込む", "米", "これから", "壊す", "壊れる", "今度", "最後",
  "最初", "坂", "探す", "さっき", "寂しい", "騒ぐ", "触る", "字",
  "試合", "仕方", "事故", "時代", "島", "事務所", "社会", "社長",
  "じゃま", "住所", "出席", "出発", "趣味", "準備", "紹介", "小学校",
  "小説", "招待", "将来", "食事", "調べる", "新聞社", "水泳", "数学",
  "進む", "すっかり", "捨てる", "砂", "すばらしい", "滑る", "隅", "済む",
  "すると", "生活", "席", "説明", "ぜひ", "世話", "線", "戦争",
  "先輩", "相談", "育てる", "卒業", "それで", "それに", "そろそろ", "大学生",
  "大体", "たいてい", "台風", "倒れる", "確か", "足す", "建てる", "例えば",
  "棚", "楽しみ", "楽しむ", "たまに", "足りる", "男性", "血", "ちっとも",
  "注意", "中学校", "注射", "駐車場", "地理", "捕まえる", "都合", "伝える",
  "続く", "続ける", "包む", "妻", "つもり", "釣る", "連れる", "できるだけ",
  "手伝う", "手袋", "寺", "点", "店員", "天気予報", "電灯", "動物園",
  "通る", "特に", "途中", "届ける", "泊まる", "止める", "泥棒", "どんどん",
  "治る", "直る", "中々", "亡くなる", "無くなる", "投げる", "鳴る", "なるべく",
  "慣れる", "におい", "逃げる", "日記", "入院", "入学", "似る", "人形",
  "盗む", "塗る", "ぬれる", "ねだん", "熱", "寝坊", "眠る", "残る",
  "のど", "乗り換える", "乗り物", "葉", "歯医者", "運ぶ", "始める", "場所",
  "はず", "恥ずかしい", "発音", "花見", "林", "払う", "番組", "反対",
  "冷える", "光る", "引き出し", "ひげ", "久しぶり", "美術館", "非常に", "びっくりする",
  "引っ越す", "ひどい", "昼間", "昼休み", "拾う", "増える", "深い", "復習",
  "普通", "太る", "布団", "踏む", "文化", "文学", "文法", "別",
  "変", "返事", "星", "ほど", "ほとんど", "ほめる", "翻訳", "負ける",
  "まず", "間違える", "間に合う", "周り", "回る", "漫画", "見える", "湖",
  "見つかる", "見つける", "港", "向かう", "迎える", "昔", "無理", "珍しい",
  "もし", "もっとも", "戻る", "森", "焼く", "約束", "役に立つ", "焼ける",
  "痩せる", "やっと", "やはり", "止む", "柔らかい", "湯", "指", "指輪",
  "揺れる", "用意", "用事", "汚れる", "予習", "予定", "予約", "寄る",
  "喜ぶ", "よろしい", "利用", "両方", "旅館", "留守", "冷房", "歴史",
  "連絡", "沸かす", "別れる", "沸く", "忘れ物", "割れる", "夫", "アジア",
  "アフリカ", "アメリカ", "アルコール", "エスカレーター", "オートバイ", "カーテン", "ガス", "ガラス",
  "サラダ", "ジャム", "スーツ", "ステーキ", "ステレオ", "タイプ", "テニス", "ピアノ",
  "ファックス", "プレゼント", "レポート", "コンサート", "コンピュータ", "サンダル", "サンドイッチ", "スクリーン",
  "テキスト", "チェックする", "ハンドバッグ", "アクセサリー", "アナウンサー",
]);
function isEasyN4Card(card) {
  return card.level === "N4" && EASY_N4_WORDS.has(card.word);
}

function queuePenalty(card) {
  return Number(isEasyKatakanaWord(card.word) || isEasyN4Card(card));
}

function isEasyKatakanaWord(word) {
  return (
    /[ァ-ヶー]/.test(word) &&
    [...word].length < 6 &&
    !HARD_KATAKANA_WORDS.has(word)
  );
}

function deckCards(deck) {
  const progress = progressByWord();
  const words = allWords();
  const filtered =
    deck === "sendiri"
      ? words.filter((word) => word.isCustom)
      : deck === "campur" || deck === "ulang"
        ? words
        : words.filter((word) => word.level === deck);
  return filtered.map((word) => toCard(word, progress));
}

function shuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function accuracyPercent(benar, salah) {
  const answered = benar + salah;
  return answered > 0 ? Math.round((benar / answered) * 100) : null;
}

function levelCounts() {
  const progress = progressByWord();
  const now = Date.now();
  const levels = LEVELS.map((level) => ({
    level,
    total: 0,
    belum: 0,
    ragu: 0,
    hafal: 0,
    belumDipelajari: 0,
    dipelajari: 0,
    benar: 0,
    salah: 0,
    akurasi: null,
    jatuhTempo: 0,
    sisa: 0,
  }));
  const words = allWords();
  let customCount = 0;
  for (const word of words) {
    const bucket = levels.find((entry) => entry.level === word.level);
    if (!bucket) continue;
    bucket.total += 1;
    if (word.isCustom) customCount += 1;
    const entry = progress.get(word.id);
    if (!entry || !entry.seen) {
      bucket.belumDipelajari += 1;
      continue;
    }
    bucket.dipelajari += 1;
    bucket.benar += entry.correctCount ?? 0;
    bucket.salah += entry.wrongCount ?? 0;
    if (entry.dueAt && Date.parse(entry.dueAt) <= now) bucket.jatuhTempo += 1;
    const status = derivedStatus(entry);
    if (status) bucket[status] += 1;
  }
  for (const bucket of levels) {
    bucket.sisa = bucket.total - bucket.hafal;
    bucket.akurasi = accuracyPercent(bucket.benar, bucket.salah);
  }
  return { levels, totalWords: words.length, customCount };
}

/* Soal lewat chat di versi web lokal: bentuknya sama dengan Space,
   hanya dua opsi hafal dan belum. */
function chatSyncStatus() {
  const session = loadWebSession();
  return {
    connected: Boolean(session),
    synced: false,
    email: session?.user?.email ?? null,
    message: session
      ? "Akun tersambung di browser ini."
      : "Belum masuk. Progres di browser ini akan digabung ke email yang kamu pakai masuk, tidak akan hilang.",
    progressCount: snapshot.progress.length,
    localProgressCount: snapshot.progress.length,
  };
}

function pickChatCard(deck, excludeWordId) {
  const progress = progressByWord();
  let pool = deckCards(deck).filter((card) => card.meanings.length > 0);
  if (deck === "ulang") pool = pool.filter(isHardCard);
  if (excludeWordId && pool.length > 1) {
    pool = pool.filter((card) => card.id !== excludeWordId);
  }
  if (pool.length === 0) return null;
  const now = Date.now();
  const ordered = shuffle(pool)
    .sort(
      (a, b) =>
        queuePenalty(a) - queuePenalty(b),
    )
    .sort((a, b) =>
      compareQueue(progress.get(a.id), progress.get(b.id), now),
    );
  const card = ordered[0];
  const entry = progress.get(card.id);
  const group = queueGroup(entry, now);
  const streak = computeStreak();
  return {
    wordId: card.id,
    word: card.word,
    level: card.level,
    isCustom: card.isCustom,
    expectedReviews: card.reviews,
    reason:
      group === 0
        ? "baru"
        : group === 1
          ? "perlu-diulang"
          : group === 2
            ? "jatuh-tempo"
            : "belum-jatuh-tempo",
    options: ["hafal", "belum"],
    poolSize: pool.length,
    dueCount: pool.filter(
      (entryCard) =>
        entryCard.seen &&
        (entryCard.lastResult === "salah" ||
          !entryCard.dueAt ||
          Date.parse(entryCard.dueAt) <= now),
    ).length,
    todayCards: streak.todayCards,
    dailyTarget: streak.dailyTarget,
    remainingTarget: Math.max(0, streak.dailyTarget - streak.todayCards),
    streak: streak.current,
    freezeRemaining: streak.freezeRemaining,
  };
}

/* ---------- Akun email Supabase langsung dari browser ----------
   Di Space Muse login lewat server karena iframe memblokir fetch ke
   domain luar. Di GitHub Pages browser bisa langsung ke Supabase,
   jadi aksi akun yang sama dilayani di sini. Sesi hanya disimpan di
   localStorage browser pengguna sendiri. Kunci di bawah adalah
   publishable key yang memang aman untuk client dan dibatasi Row
   Level Security; bukan akun, token, atau kata sandi siapa pun. */

const SUPABASE_URL = "https://dzcdzrxecsnggkexjfwp.supabase.co";
const SUPABASE_PUBLISHABLE_KEY =
  "sb_publishable_t9piWAMF3yMiEcyMDPTEjA_sluGsmzt";
const WEB_SESSION_KEY = "kotoba-web-session-v1";
const OLD_WEB_SESSION_KEY = "kotoba-supabase-session";

/* Sesi dari versi web lama dipindah ke kunci baru sebelum bundle
   jalan, supaya yang sudah masuk tidak ter-logout oleh pembaruan. */
try {
  const oldSession = window.localStorage.getItem(OLD_WEB_SESSION_KEY);
  if (oldSession && !window.localStorage.getItem(WEB_SESSION_KEY)) {
    window.localStorage.setItem(WEB_SESSION_KEY, oldSession);
  }
} catch {
  // Tanpa localStorage aplikasi tetap jalan tanpa akun.
}

function loadWebSession() {
  try {
    const raw = window.localStorage.getItem(WEB_SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session?.access_token || !session?.refresh_token || !session?.user?.id) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function saveWebSession(session) {
  try {
    window.localStorage.setItem(WEB_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Sesi sesi ini tetap dipakai dari memori pemanggil.
  }
}

function clearWebSession() {
  try {
    window.localStorage.removeItem(WEB_SESSION_KEY);
    window.localStorage.removeItem(OLD_WEB_SESSION_KEY);
  } catch {
    // Tidak ada sesi yang perlu dibersihkan.
  }
}

function friendlySupabaseError(message, context = "") {
  const text = String(message ?? "").toLowerCase();
  if (text.includes("invalid login credentials")) {
    return "Email atau kata sandinya belum cocok. Coba periksa lagi ya.";
  }
  if (text.includes("email not confirmed")) {
    return "Akun lama ini belum aktif. Gunakan Lupa kata sandi untuk membuat kata sandi baru, setelah itu kamu bisa langsung masuk.";
  }
  if (text.includes("already registered") || text.includes("already exists")) {
    return "Email ini sudah terdaftar. Langsung masuk saja ya.";
  }
  if (text.includes("password should be") || text.includes("weak password")) {
    return "Kata sandinya minimal 6 karakter ya.";
  }
  if (
    context === "lupa" &&
    (text.includes("rate limit") || text.includes("too many"))
  ) {
    return "Terlalu sering mencoba. Batas pengiriman email sedang tercapai, tunggu sebentar lalu minta tautan lagi ya.";
  }
  if (text.includes("invalid email") || text.includes("unable to validate email")) {
    return "Alamat emailnya sepertinya belum benar.";
  }
  return "Ada kendala jaringan atau server. Progresmu tetap aman di browser ini, coba lagi sebentar ya.";
}

class SupabaseWebError extends Error {
  constructor(message, authMessage, status) {
    super(message);
    this.authMessage = authMessage;
    this.status = status;
  }
}

async function supabaseWebRequest(path, options = {}, context = "") {
  let response;
  try {
    response = await nativeFetch(`${SUPABASE_URL}${path}`, {
      ...options,
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        "content-type": "application/json",
        ...(options.headers ?? {}),
      },
    });
  } catch {
    throw new SupabaseWebError(
      friendlySupabaseError("", context),
      "network error",
      0,
    );
  }
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const record = body && typeof body === "object" ? body : {};
    const message =
      record.msg ?? record.message ?? record.error_description ?? record.error ?? text;
    throw new SupabaseWebError(
      friendlySupabaseError(message, context),
      String(message ?? ""),
      response.status,
    );
  }
  return body;
}

function validWebSession(body) {
  return Boolean(
    body?.access_token && body?.refresh_token && body?.user?.id,
  );
}

async function webPasswordSignIn(email, password) {
  const body = await supabaseWebRequest(
    "/auth/v1/token?grant_type=password",
    { method: "POST", body: JSON.stringify({ email, password }) },
    "masuk",
  );
  if (!validWebSession(body)) {
    throw new Error(
      "Sesi loginnya belum lengkap. Progresmu tetap aman di browser ini, coba masuk lagi ya.",
    );
  }
  return body;
}

async function webSignUp(email, password) {
  const body = await supabaseWebRequest(
    "/auth/v1/signup",
    { method: "POST", body: JSON.stringify({ email, password }) },
    "daftar",
  );
  if (validWebSession(body)) return body;
  /* Konfirmasi email mati, jadi daftar langsung memberi sesi. Bila
     server tidak mengembalikannya, masuk dengan kredensial baru. */
  return webPasswordSignIn(email, password);
}

async function refreshWebSession() {
  const stored = loadWebSession();
  if (!stored) return null;
  const body = await supabaseWebRequest(
    "/auth/v1/token?grant_type=refresh_token",
    {
      method: "POST",
      body: JSON.stringify({ refresh_token: stored.refresh_token }),
    },
  );
  if (!validWebSession(body)) throw new Error("Sesi akun tidak ditemukan.");
  saveWebSession(body);
  return body;
}

/* Tarik snapshot akun, gabung dengan progres browser ini, terapkan,
   lalu dorong hasil gabungan kembali. Tidak ada jalur yang menimpa
   progres lokal dengan snapshot akun atau sebaliknya. */
async function syncWebAccount(freshSession) {
  const localBefore = snapshot.progress.length;
  const stored = loadWebSession();
  if (!stored && !freshSession) {
    return {
      connected: false,
      synced: false,
      email: null,
      message:
        "Belum masuk. Progres di browser ini akan digabung ke email yang kamu pakai masuk, tidak akan hilang.",
      progressCount: localBefore,
      localProgressCount: localBefore,
    };
  }
  try {
    const session = freshSession ?? (await refreshWebSession());
    if (!session) throw new Error("Sesi akun tidak ditemukan.");
    const rows = await supabaseWebRequest(
      `/rest/v1/kotoba_progress?select=snapshot,updated_at&user_id=eq.${encodeURIComponent(session.user.id)}`,
      { headers: { authorization: `Bearer ${session.access_token}` } },
    );
    const remote = Array.isArray(rows) ? rows[0]?.snapshot : null;
    snapshot = remote ? mergeSnapshots(snapshot, remote) : normalizeSnapshot(snapshot);
    reconcileStreak();
    saveLocal();
    await supabaseWebRequest("/rest/v1/kotoba_progress?on_conflict=user_id", {
      method: "POST",
      headers: {
        authorization: `Bearer ${session.access_token}`,
        prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({
        user_id: session.user.id,
        snapshot: normalizeSnapshot(snapshot),
        updated_at: new Date().toISOString(),
      }),
    });
    return {
      connected: true,
      synced: true,
      email: session.user.email ?? stored?.user?.email ?? null,
      message: "Progres web, Space, dan chat sudah tersinkron ke akun yang sama.",
      progressCount: snapshot.progress.length,
      localProgressCount: localBefore,
    };
  } catch {
    return {
      connected: true,
      synced: false,
      email: freshSession?.user?.email ?? stored?.user?.email ?? null,
      message:
        "Sinkronisasi akun tertunda. Progres tetap tercatat di browser ini dan akan digabung saat sinkronisasi berikutnya berhasil.",
      progressCount: localBefore,
      localProgressCount: localBefore,
    };
  }
}

async function connectWebSession(session) {
  saveWebSession(session);
  return syncWebAccount(session);
}

/* ---------- Aksi lokal, bentuk respons sama dengan server Muse ---------- */

const actions = {
  async setDailyTarget(args) {
    const dailyTarget = Math.trunc(Number(args.dailyTarget));
    if (!Number.isInteger(dailyTarget) || dailyTarget < 20) {
      throw new Error("Target hariannya minimal 20 kartu ya.");
    }
    if (dailyTarget > 200) {
      throw new Error("Target hariannya maksimal 200 kartu ya.");
    }
    snapshot.dailyTarget = dailyTarget;
    saveAndSync();
    return { ok: true, dailyTarget };
  },

  async getOverview() {
    await loadVocab();
    const { levels, totalWords, customCount } = levelCounts();
    return {
      totalWords,
      customCount,
      untranslatedCount: 0,
      unauditedCount: 0,
      levels,
    };
  },

  async getProgress() {
    await loadVocab();
    const { levels, totalWords, customCount } = levelCounts();
    const sum = (pick) => levels.reduce((total, entry) => total + pick(entry), 0);
    const overall = {
      total: totalWords,
      belum: sum((entry) => entry.belum),
      ragu: sum((entry) => entry.ragu),
      hafal: sum((entry) => entry.hafal),
      belumDipelajari: sum((entry) => entry.belumDipelajari),
      dipelajari: sum((entry) => entry.dipelajari),
      benar: sum((entry) => entry.benar),
      salah: sum((entry) => entry.salah),
      akurasi: accuracyPercent(sum((entry) => entry.benar), sum((entry) => entry.salah)),
      jatuhTempo: sum((entry) => entry.jatuhTempo),
      sisa: totalWords - sum((entry) => entry.hafal),
    };
    const progress = progressByWord();
    const hardest = allWords()
      .map((word) => toCard(word, progress))
      .filter((card) => card.seen && (card.lastResult === "salah" || card.box < 5))
      .sort((a, b) => {
        const salahA = a.lastResult === "salah" ? 0 : 1;
        const salahB = b.lastResult === "salah" ? 0 : 1;
        if (salahA !== salahB) return salahA - salahB;
        if (a.wrongCount !== b.wrongCount) return b.wrongCount - a.wrongCount;
        if (a.box !== b.box) return a.box - b.box;
        const dueA = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY;
        const dueB = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY;
        return dueA - dueB;
      })
      .slice(0, 12);
    const quizRows = [...snapshot.quiz].sort((a, b) =>
      String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")),
    );
    const questions = quizRows.reduce((total, row) => total + (row.total ?? 0), 0);
    const correct = quizRows.reduce((total, row) => total + (row.correct ?? 0), 0);
    const last = quizRows[0];
    const streak = computeStreak();
    saveLocal();
    const updatedTimes = snapshot.progress
      .map((entry) => Date.parse(entry.updatedAt))
      .filter((value) => Number.isFinite(value));
    return {
      totalWords,
      customCount,
      overall,
      levels,
      totalReviews: snapshot.progress.reduce(
        (total, entry) => total + (entry.reviews ?? 0),
        0,
      ),
      lastStudiedAt: updatedTimes.length
        ? new Date(Math.max(...updatedTimes)).toISOString()
        : null,
      streak,
      hardest,
      quiz: {
        sessions: quizRows.length,
        questions,
        correct,
        accuracy: questions > 0 ? Math.round((correct / questions) * 100) : null,
        last: last
          ? {
              deck: last.deck,
              total: last.total,
              correct: last.correct,
              createdAt: last.createdAt,
            }
          : null,
      },
    };
  },

  async recordQuizResult(args) {
    snapshot.quiz.push({
      deck: args.deck,
      total: args.total,
      correct: args.correct,
      createdAt: new Date().toISOString(),
    });
    recordStudyDay(0);
    saveAndSync();
    return { ok: true };
  },

  async populateVocab() {
    await loadVocab();
    return { inserted: 0, totalWords: vocabWords.length, error: null };
  },

  async auditTranslations() {
    return { audited: 0, failed: 0, remaining: 0, categories: {} };
  },

  async translateVocab() {
    return { translated: 0, remaining: 0, error: null };
  },

  async getDeck(args) {
    await loadVocab();
    const all = deckCards(args.deck);
    const pool = args.deck === "ulang" ? all.filter(isHardCard) : all;
    const now = Date.now();
    const progress = progressByWord();
    const ordered = shuffle(pool)
      .sort(
        (a, b) =>
          queuePenalty(a) - queuePenalty(b),
      )
      .sort(
        (a, b) =>
          Number(b.meanings.length > 0) - Number(a.meanings.length > 0),
      )
      .sort((a, b) =>
        compareQueue(progress.get(a.id), progress.get(b.id), now),
      );
    return {
      cards: ordered.slice(0, args.limit ?? 20),
      poolSize: pool.length,
    };
  },

  async markCard(args) {
    if (args.status !== "belum" && args.status !== "hafal") {
      throw new Error("Pilihan penilaian hanya belum hafal atau sudah hafal.");
    }
    const index = snapshot.progress.findIndex(
      (entry) => entry.wordId === args.wordId,
    );
    const prev = index >= 0 ? snapshot.progress[index] : null;
    const next = { wordId: args.wordId, ...gradeEntry(prev, args.status) };
    if (index >= 0) snapshot.progress[index] = next;
    else snapshot.progress.push(next);
    recordStudyDay(1);
    saveAndSync();
    return {
      ok: true,
      box: next.box,
      status: derivedStatus(next) ?? "ragu",
      dueAt: next.dueAt,
    };
  },

  async searchWords(args) {
    await loadVocab();
    const deck = args.deck ?? "campur";
    const status = args.status ?? "semua";
    const sort = args.sort ?? "urutan";
    const query = String(args.query ?? "").trim().toLowerCase();
    const progress = progressByWord();
    let cards = deckCards(deck);
    if (deck === "ulang") cards = cards.filter(isHardCard);
    if (status === "baru") {
      cards = cards.filter((card) => !card.seen);
    } else if (status !== "semua") {
      cards = cards.filter((card) => card.status === status);
    }
    if (query) {
      cards = cards.filter((card) =>
        [card.word, card.reading, card.romaji, ...card.meanings]
          .join(" ")
          .toLowerCase()
          .includes(query),
      );
    }
    const sortOrderOf = new Map(
      allWords().map((word) => [word.id, word.sortOrder ?? 0]),
    );
    if (sort === "kata") {
      cards.sort(
        (a, b) =>
          a.reading.localeCompare(b.reading, "ja") ||
          (sortOrderOf.get(a.id) ?? 0) - (sortOrderOf.get(b.id) ?? 0),
      );
    } else if (sort === "sering") {
      cards.sort(
        (a, b) =>
          b.reviews - a.reviews ||
          (sortOrderOf.get(a.id) ?? 0) - (sortOrderOf.get(b.id) ?? 0),
      );
    } else if (sort === "terakhir") {
      const updatedOf = (card) =>
        Date.parse(progress.get(card.id)?.updatedAt) || 0;
      cards.sort(
        (a, b) =>
          updatedOf(b) - updatedOf(a) ||
          (sortOrderOf.get(a.id) ?? 0) - (sortOrderOf.get(b.id) ?? 0),
      );
    }
    const offset = Math.max(0, Math.trunc(Number(args.offset) || 0));
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(args.limit) || 50)));
    return { cards: cards.slice(offset, offset + limit), total: cards.length };
  },

  async addCustomWord(args) {
    const word = String(args.word ?? "").trim();
    const reading = String(args.reading ?? "").trim();
    const meaning = String(args.meaning ?? "").trim();
    if (!word) throw new Error("Kata Jepangnya isi dulu ya.");
    if (!reading) throw new Error("Cara bacanya isi dulu ya.");
    if (!meaning) throw new Error("Artinya isi dulu ya.");
    const id = `custom-${crypto.randomUUID()}`;
    const maxSort = Math.max(
      0,
      ...vocabWords.map((entry) => entry.sortOrder ?? 0),
      ...snapshot.customWords.map((entry) => entry.sortOrder ?? 0),
    );
    snapshot.customWords.push({
      id,
      word,
      reading,
      romaji: String(args.romaji ?? "").trim(),
      meaning,
      level: LEVELS.includes(args.level) ? args.level : "N4",
      exampleJa: String(args.example ?? "").trim() || null,
      sortOrder: maxSort + 1,
    });
    saveAndSync();
    return { id };
  },

  async deleteCustomWord(args) {
    snapshot.customWords = snapshot.customWords.filter(
      (word) => word.id !== args.id,
    );
    snapshot.progress = snapshot.progress.filter(
      (entry) => entry.wordId !== args.id,
    );
    saveAndSync();
    return { ok: true };
  },

  async getStrokeOrder(args) {
    const kanji = [...String(args.kanji ?? "")][0] ?? "";
    let cache = {};
    try {
      cache = JSON.parse(window.localStorage.getItem(STROKE_KEY) ?? "{}");
    } catch {
      cache = {};
    }
    if (cache[kanji]) return { kanji, ...cache[kanji] };
    const code = (kanji.codePointAt(0) ?? 0).toString(16).padStart(5, "0");
    let result = { found: false, strokes: [], numbers: [] };
    try {
      const response = await nativeFetch(
        `https://cdn.jsdelivr.net/gh/KanjiVG/kanjivg@9b39713b8901dbd8ac7fc69d27935168e3e44553/kanji/${code}.svg`,
      );
      if (response.ok) {
        const svg = await response.text();
        const strokes = [
          ...svg.matchAll(/<path id="kvg:[0-9a-f]+-s(\d+)"[^>]* d="([^"]+)"/g),
        ]
          .map((match) => ({ order: Number(match[1]), d: match[2] ?? "" }))
          .filter((match) => match.d.length > 0)
          .sort((a, b) => a.order - b.order)
          .map((match) => match.d);
        const numbers = [
          ...svg.matchAll(
            /<text transform="matrix\(1 0 0 1 ([\d.]+) ([\d.]+)\)">(\d+)<\/text>/g,
          ),
        ]
          .map((match) => ({
            order: Number(match[3]),
            x: Number(match[1]),
            y: Number(match[2]),
          }))
          .sort((a, b) => a.order - b.order)
          .map(({ x, y }) => ({ x, y }));
        result = { found: strokes.length > 0, strokes, numbers };
      }
    } catch {
      // Offline: detail kata tetap tampil tanpa urutan goresan.
    }
    cache[kanji] = result;
    try {
      window.localStorage.setItem(STROKE_KEY, JSON.stringify(cache));
    } catch {
      // Abaikan bila penyimpanan penuh.
    }
    return { kanji, ...result };
  },

  async getQuiz(args) {
    await loadVocab();
    const all = deckCards(args.deck);
    const pool = args.deck === "ulang" ? all.filter(isHardCard) : all;
    const usable = pool.filter((card) => card.meanings.length > 0);
    const picked = shuffle(usable).slice(0, args.count ?? 10);
    const questions = picked.map((card, index) => {
      const kind =
        (args.kind ?? "campur") === "campur"
          ? index % 2 === 0
            ? "reading"
            : "meaning"
          : args.kind;
      const correct =
        kind === "reading" ? card.reading : (card.meanings[0] ?? "");
      const distractors = [];
      for (const other of shuffle(usable)) {
        if (distractors.length >= 3) break;
        const value =
          kind === "reading" ? other.reading : (other.meanings[0] ?? "");
        if (value && value !== correct && !distractors.includes(value)) {
          distractors.push(value);
        }
      }
      const options = shuffle([correct, ...distractors]);
      return {
        wordId: card.id,
        word: card.word,
        level: card.level,
        kind,
        options,
        answerIndex: options.indexOf(correct),
        reading: card.reading,
        meanings: card.meanings,
      };
    });
    return { questions };
  },
  async registerAccountSync() {
    const session = loadWebSession();
    return {
      connected: Boolean(session),
      email: session?.user?.email ?? null,
    };
  },

  async clearAccountSync(args) {
    if (args.revoke !== false) {
      try {
        const session = await refreshWebSession();
        if (session) {
          await supabaseWebRequest("/auth/v1/logout", {
            method: "POST",
            headers: { authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({}),
          });
        }
      } catch {
        // Sesi lokal tetap dibersihkan di bawah.
      }
    }
    clearWebSession();
    return { ok: true, connected: false };
  },

  async syncAccountProgress() {
    return syncWebAccount();
  },

  async accountStatus() {
    const session = loadWebSession();
    return {
      connected: Boolean(session),
      synced: false,
      email: session?.user?.email ?? null,
      message: session
        ? "Akun tersambung."
        : "Belum masuk. Progres di browser ini akan digabung ke email yang kamu pakai masuk, tidak akan hilang.",
      progressCount: snapshot.progress.length,
      localProgressCount: snapshot.progress.length,
    };
  },

  async accountSignIn(args) {
    const email = String(args.email ?? "").trim().toLowerCase();
    let session;
    try {
      session = await webPasswordSignIn(email, args.password);
    } catch (err) {
      /* Akun lama yang belum aktif diaktifkan langsung dengan daftar
         ulang kredensial yang sama, tanpa email konfirmasi. */
      if (
        err instanceof SupabaseWebError &&
        err.authMessage.toLowerCase().includes("email not confirmed")
      ) {
        try {
          session = await webSignUp(email, args.password);
        } catch {
          throw new Error(
            "Akun lama ini belum aktif. Gunakan Lupa kata sandi untuk membuat kata sandi baru, setelah itu kamu bisa langsung masuk.",
          );
        }
      } else {
        throw err;
      }
    }
    return connectWebSession(session);
  },

  async accountSignUp(args) {
    const email = String(args.email ?? "").trim().toLowerCase();
    const session = await webSignUp(email, args.password);
    return connectWebSession(session);
  },

  async accountRequestPasswordReset(args) {
    const email = String(args.email ?? "").trim().toLowerCase();
    const redirectTo = `${window.location.origin}${window.location.pathname}`;
    await supabaseWebRequest(
      `/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,
      { method: "POST", body: JSON.stringify({ email }) },
      "lupa",
    );
    return {
      ok: true,
      message:
        "Kalau emailnya terdaftar, tautan kata sandi baru sudah dikirim. Buka tautannya, buat kata sandi baru, lalu masuk lagi di sini dengan kata sandi itu ya.",
    };
  },

  async accountCompleteRecovery(args) {
    if (args.password) {
      await supabaseWebRequest("/auth/v1/user", {
        method: "PUT",
        headers: { authorization: `Bearer ${args.accessToken}` },
        body: JSON.stringify({ password: args.password }),
      });
    }
    const user = await supabaseWebRequest("/auth/v1/user", {
      headers: { authorization: `Bearer ${args.accessToken}` },
    });
    if (!user?.id || !args.refreshToken) {
      throw new Error("Tautan emailnya sudah kedaluwarsa. Minta tautan baru ya.");
    }
    return connectWebSession({
      access_token: args.accessToken,
      refresh_token: args.refreshToken,
      user,
    });
  },

  async getChatCard(args) {
    await loadVocab();
    return {
      card: pickChatCard(args.deck ?? "campur", args.excludeWordId),
      sync: chatSyncStatus(),
    };
  },

  async gradeChatCard(args) {
    await loadVocab();
    if (args.grade !== "hafal" && args.grade !== "belum") {
      throw new Error("Pilihan chat hanya hafal atau belum.");
    }
    const word = allWords().find((entry) => entry.id === args.wordId);
    if (!word) throw new Error("Kartu soal ini sudah tidak ada di daftar belajar.");
    const index = snapshot.progress.findIndex(
      (entry) => entry.wordId === args.wordId,
    );
    const prev = index >= 0 ? snapshot.progress[index] : null;
    let entry = prev;
    let alreadyRecorded = false;
    if ((prev?.reviews ?? 0) !== args.expectedReviews) {
      alreadyRecorded = true;
    } else {
      entry = { wordId: args.wordId, ...gradeEntry(prev, args.grade) };
      if (index >= 0) snapshot.progress[index] = entry;
      else snapshot.progress.push(entry);
      recordStudyDay(1);
      saveAndSync();
    }
    const card = toCard(word, progressByWord());
    return {
      ok: true,
      alreadyRecorded,
      grade: args.grade,
      answer: {
        wordId: card.id,
        word: card.word,
        reading: card.reading,
        romaji: card.romaji,
        meanings: card.meanings,
        level: card.level,
        exampleJa: card.exampleJa,
        exampleId: card.exampleId,
        box: card.box,
        status: card.status,
        dueAt: card.dueAt,
      },
      nextCard:
        args.includeNext === false
          ? null
          : pickChatCard(args.deck ?? "campur", args.wordId),
      sync: chatSyncStatus(),
    };
  },

  async exportProgressSnapshot() {
    reconcileStreak();
    saveLocal();
    const activityTimes = [
      ...snapshot.progress.map((entry) => Date.parse(entry.updatedAt)),
      ...snapshot.quiz.map((entry) => Date.parse(entry.createdAt)),
    ].filter((value) => Number.isFinite(value) && value > 0);
    return {
      snapshot: normalizeSnapshot({
        ...snapshot,
        updatedAt: activityTimes.length
          ? new Date(Math.max(...activityTimes)).toISOString()
          : new Date(0).toISOString(),
      }),
    };
  },

  async importProgressSnapshot(args) {
    snapshot = mergeSnapshots(snapshot, args.snapshot ?? {});
    reconcileStreak();
    saveLocal();
    return { ok: true, snapshot: normalizeSnapshot(snapshot) };
  },
};

/* Panggilan aksi dari bundle diarahkan ke implementasi lokal di atas. */
window.fetch = async (input, init) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  let pathname = "";
  try {
    pathname = new URL(url, window.location.href).pathname;
  } catch {
    pathname = "";
  }
  if (method === "POST" && pathname.endsWith("/actions")) {
    try {
      const bodyText =
        typeof init?.body === "string"
          ? init.body
          : input instanceof Request
            ? await input.clone().text()
            : "{}";
      const body = JSON.parse(bodyText);
      const handler = actions[body.action];
      if (!handler) throw new Error(`Aksi ${body.action} tidak dikenal.`);
      const data = await handler(body.args ?? {});
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } catch (error) {
      return new Response(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
  }
  return nativeFetch(input, init);
};

/* ---------- Gabungan snapshot progres ----------
   Login email dan sinkronisasi Supabase ada di bundle client yang
   sama dengan Space Muse. Di sini cukup gabungan snapshot lokal dan
   akun: per kata ambil penilaian terbaru, hari belajar digabung,
   kata sendiri dan hasil kuis digabung tanpa duplikat. Sisa Freeze
   dihitung ulang dari hari Freeze hasil gabungan. */

/* Gabung progres lokal dan server tanpa membuang salah satunya:
   per kata ambil entri yang paling baru dinilai, hari belajar digabung,
   kata sendiri digabung per id, hasil kuis digabung tanpa duplikat. */
function mergeSnapshots(local, remote) {
  const a = normalizeSnapshot(local);
  const b = normalizeSnapshot(remote);
  const progress = new Map();
  for (const entry of [...b.progress, ...a.progress]) {
    const existing = progress.get(entry.wordId);
    if (!existing) {
      progress.set(entry.wordId, entry);
      continue;
    }
    const timeExisting = Date.parse(existing.updatedAt) || 0;
    const timeEntry = Date.parse(entry.updatedAt) || 0;
    if (
      timeEntry > timeExisting ||
      (timeEntry === timeExisting &&
        (entry.reviews ?? 0) > (existing.reviews ?? 0))
    ) {
      progress.set(entry.wordId, entry);
    }
  }
  const studyDays = new Map();
  for (const entry of [...b.studyDays, ...a.studyDays]) {
    const existing = studyDays.get(entry.day);
    if (!existing) {
      studyDays.set(entry.day, { ...entry });
      continue;
    }
    existing.cards = Math.max(existing.cards, entry.cards);
    existing.frozen = existing.frozen && entry.frozen;
  }
  const customWords = new Map();
  for (const word of [...b.customWords, ...a.customWords]) {
    customWords.set(word.id, word);
  }
  const quizSeen = new Set();
  const quiz = [];
  for (const entry of [...b.quiz, ...a.quiz]) {
    const key = `${entry.createdAt}|${entry.deck}|${entry.total}|${entry.correct}`;
    if (quizSeen.has(key)) continue;
    quizSeen.add(key);
    quiz.push(entry);
  }
  quiz.sort((x, y) =>
    String(x.createdAt ?? "").localeCompare(String(y.createdAt ?? "")),
  );
  const localNewer =
    (Date.parse(a.updatedAt) || 0) >= (Date.parse(b.updatedAt) || 0);
  const dailyTarget =
    a.dailyTarget === 20 && b.dailyTarget !== 20
      ? b.dailyTarget
      : b.dailyTarget === 20 && a.dailyTarget !== 20
        ? a.dailyTarget
        : localNewer
          ? a.dailyTarget
          : b.dailyTarget;
  return normalizeSnapshot({
    version: 1,
    updatedAt: new Date().toISOString(),
    dailyTarget,
    progress: [...progress.values()],
    studyDays: [...studyDays.values()],
    streak: {
      freezeBalance: Math.max(a.streak.freezeBalance, b.streak.freezeBalance),
      freezeAwardsGranted: Math.max(
        a.streak.freezeAwardsGranted,
        b.streak.freezeAwardsGranted,
      ),
      freezesUsed: Math.max(a.streak.freezesUsed, b.streak.freezesUsed),
      lastFreezeDay:
        [a.streak.lastFreezeDay, b.streak.lastFreezeDay]
          .filter(Boolean)
          .sort()
          .at(-1) ?? null,
    },
    quiz,
    customWords: [...customWords.values()],
  });
}

/* ---------- Mulai ---------- */

async function boot() {
  // Muat kosakata dulu (dengan batas waktu) supaya tampilan pertama
  // sudah siap; bundle lalu menyinkronkan akun bila sudah masuk.
  await Promise.race([
    loadVocab().catch(() => []),
    new Promise((resolve) => window.setTimeout(resolve, 3500)),
  ]);
  const bundle = document.createElement("script");
  bundle.type = "module";
  bundle.src = "./bundle.js?v=10";
  document.body.appendChild(bundle);

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Tanpa service worker aplikasi tetap jalan seperti biasa.
      });
    });
  }
}

void boot();
