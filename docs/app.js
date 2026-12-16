/* Kartu Kotoba versi GitHub Pages (standalone).
   Tampilan dan perilaku sama persis dengan versi Muse karena memakai
   bundle client yang sama (bundle.js + styles.css). Berkas ini hanya
   mengganti lapisan data: aksi yang di Muse dilayani server, di sini
   dilayani lokal dari vocab.json + localStorage, lalu disinkronkan ke
   Supabase bila pengguna masuk dengan email. Progres lama dari versi
   standalone sebelumnya memakai kunci dan format yang sama, jadi tetap
   terbaca tanpa migrasi. */

const SUPABASE_URL = "https://dzcdzrxecsnggkexjfwp.supabase.co";
const SUPABASE_PUBLISHABLE_KEY =
  "sb_publishable_t9piWAMF3yMiEcyMDPTEjA_sluGsmzt";

const LOCAL_KEY = "kotoba-snapshot-local";
const SESSION_KEY = "kotoba-supabase-session";
const STROKE_KEY = "kotoba-stroke-cache";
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
      freezeBalance: 1,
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
      ? snap.dailyTarget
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
  scheduleSyncPush();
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
    const box = clampBox(boxBefore + (grade === "hafal" ? 2 : 1));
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

function frozenInWindow(days, endDay) {
  return days.filter(
    (entry) =>
      entry.frozen && dayDiff(entry.day, endDay) >= 0 && dayDiff(entry.day, endDay) < 7,
  ).length;
}

function canFreeze(days, newDays) {
  const combined = [
    ...days,
    ...newDays.map((day) => ({ day, cards: 0, frozen: true })),
  ];
  return newDays.every(
    (day) => frozenInWindow(combined, day) <= FREEZE_WEEKLY_LIMIT,
  );
}

function reconcileStreak() {
  const days = snapshot.studyDays;
  const state = snapshot.streak;
  state.freezeBalance = Math.min(
    FREEZE_MAX_BALANCE,
    Math.max(0, state.freezeBalance),
  );
  const totalStudied = days.filter((entry) => !entry.frozen).length;
  const entitled = Math.floor(totalStudied / 7);
  if (entitled > state.freezeAwardsGranted) {
    state.freezeBalance = Math.min(
      FREEZE_MAX_BALANCE,
      state.freezeBalance + (entitled - state.freezeAwardsGranted),
    );
    state.freezeAwardsGranted = entitled;
  }
  if (days.length > 0 && state.freezeBalance > 0) {
    const today = jakartaDay();
    const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
    const last = sorted[sorted.length - 1];
    const gapDays = [];
    if (last) {
      const lastOffset = dayDiff(last.day, today);
      if (lastOffset >= 2) {
        for (let i = 1; i < lastOffset; i++) gapDays.push(shiftDay(last.day, i));
      } else if (lastOffset === 0 && sorted.length >= 2) {
        const prev = sorted[sorted.length - 2];
        const gapCount = dayDiff(prev.day, today) - 1;
        for (let i = 1; i <= gapCount; i++) gapDays.push(shiftDay(prev.day, i));
      }
    }
    const frozenDays = [];
    for (const day of gapDays) {
      if (state.freezeBalance - frozenDays.length <= 0) break;
      const rowsSoFar = [
        ...days,
        ...frozenDays.map((frozenDay) => ({ day: frozenDay, cards: 0, frozen: true })),
      ];
      if (!canFreeze(rowsSoFar, [day])) break;
      frozenDays.push(day);
    }
    if (frozenDays.length > 0) {
      for (const day of frozenDays) {
        if (!days.some((entry) => entry.day === day)) {
          days.push({ day, cards: 0, frozen: true });
        }
      }
      days.sort((a, b) => a.day.localeCompare(b.day));
      state.freezeBalance -= frozenDays.length;
      state.freezesUsed += frozenDays.length;
      state.lastFreezeDay = frozenDays[frozenDays.length - 1];
    }
  }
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
    freezeUsedThisWeek: snapshot.studyDays.filter(
      (entry) => entry.frozen && entry.day >= sunday && entry.day <= today,
    ).length,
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
    snapshot.streak.freezeBalance = Math.min(
      FREEZE_MAX_BALANCE,
      snapshot.streak.freezeBalance + 1,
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

/* ---------- Aksi lokal, bentuk respons sama dengan server Muse ---------- */

const actions = {
  async setDailyTarget(args) {
    const dailyTarget = Math.trunc(Number(args.dailyTarget));
    if (!Number.isInteger(dailyTarget) || dailyTarget < 1) {
      throw new Error("Target hariannya minimal 1 kartu ya.");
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
        `https://cdn.jsdelivr.net/gh/KanjiVG/kanjivg@master/kanji/${code}.svg`,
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

/* ---------- Supabase Auth email dan sinkronisasi progres ----------
   Tanpa SDK tambahan: memakai REST Auth dan PostgREST langsung.
   Snapshot progres disimpan satu baris per pengguna di tabel
   kotoba_progress (user_id, snapshot, updated_at) dengan RLS
   auth.uid() = user_id. Kunci publishable aman ditaruh di client. */

const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
let session = loadSession();
let syncState = supabaseConfigured
  ? session
    ? "tersambung"
    : "belum masuk"
  : "belum dikonfigurasi";
let syncTimer = null;
let accountNotice = "";
let accountError = "";
let accountMode = "masuk"; // masuk | daftar | lupa | sandi-baru
let accountOpen = false;
let pendingRecovery = false;

function loadSession() {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.access_token || !parsed?.user?.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveSession(next) {
  session = next;
  try {
    if (next) window.localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    else window.localStorage.removeItem(SESSION_KEY);
  } catch {
    // Abaikan bila penyimpanan tidak tersedia.
  }
  renderAuthChrome();
  renderAccountView();
}

function authHeaders(extra = {}) {
  return {
    apikey: SUPABASE_PUBLISHABLE_KEY,
    "content-type": "application/json",
    ...extra,
  };
}

function friendlyAuthError(message, context = "") {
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
  /* Pesan batas email hanya untuk lupa kata sandi, satu-satunya alur
     yang masih mengirim email. Daftar dan masuk tidak mengirim email,
     jadi tidak boleh mentok di pesan ini. */
  if (
    context === "lupa" &&
    (text.includes("rate limit") || text.includes("too many"))
  ) {
    return "Terlalu sering mencoba. Batas pengiriman email sedang tercapai, tunggu sebentar lalu minta tautan lagi ya.";
  }
  if (text.includes("invalid email") || text.includes("unable to validate email")) {
    return "Alamat emailnya sepertinya belum benar.";
  }
  return "Ada kendala jaringan atau server. Coba lagi sebentar ya.";
}

async function supabaseRequest(path, options = {}, context = "") {
  const response = await nativeFetch(`${SUPABASE_URL}${path}`, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message =
      body?.msg ?? body?.message ?? body?.error_description ?? body?.error ?? text;
    const error = new Error(friendlyAuthError(message, context));
    error.authMessage = String(message ?? "");
    throw error;
  }
  return body;
}

function redirectTarget() {
  return `${window.location.origin}${window.location.pathname}`;
}

/* Konfirmasi email dimatikan di Supabase: daftar langsung mengembalikan
   sesi aktif dan tidak mengirim email apa pun, jadi pendaftaran tidak
   bisa kena batas email. */
async function signUp(email, password) {
  const body = await supabaseRequest(
    "/auth/v1/signup",
    {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ email, password }),
    },
    "daftar",
  );
  if (body?.access_token && body?.user) {
    saveSession(body);
    await pullMergePush();
    return "masuk";
  }
  /* Jaga-jaga bila server tidak mengembalikan sesi: langsung masuk
     dengan kredensial yang baru dibuat. */
  return rawSignIn(email, password);
}

async function rawSignIn(email, password) {
  const body = await supabaseRequest(
    "/auth/v1/token?grant_type=password",
    {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ email, password }),
    },
    "masuk",
  );
  saveSession(body);
  await pullMergePush();
  return "masuk";
}

async function signIn(email, password) {
  try {
    return await rawSignIn(email, password);
  } catch (error) {
    /* Akun lama yang dibuat saat konfirmasi email masih menyala bisa
       belum aktif. Daftar ulang dengan email dan kata sandi yang sama
       mengaktifkannya langsung tanpa email; bila server menolak,
       arahkan ke lupa kata sandi. */
    if (
      String(error?.authMessage ?? "")
        .toLowerCase()
        .includes("email not confirmed")
    ) {
      try {
        return await signUp(email, password);
      } catch {
        throw new Error(
          "Akun lama ini belum aktif. Gunakan Lupa kata sandi untuk membuat kata sandi baru, setelah itu kamu bisa langsung masuk.",
        );
      }
    }
    throw error;
  }
}

async function requestPasswordReset(email) {
  await supabaseRequest(
    `/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTarget())}`,
    {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ email }),
    },
    "lupa",
  );
}

async function updatePassword(password) {
  await ensureFreshSession();
  await supabaseRequest("/auth/v1/user", {
    method: "PUT",
    headers: authHeaders({
      authorization: `Bearer ${session.access_token}`,
    }),
    body: JSON.stringify({ password }),
  });
}

async function signOut() {
  const token = session?.access_token;
  saveSession(null);
  syncState = "belum masuk";
  if (token) {
    try {
      await nativeFetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: "POST",
        headers: authHeaders({ authorization: `Bearer ${token}` }),
      });
    } catch {
      // Sesi lokal sudah dibersihkan, itu yang penting.
    }
  }
}

async function ensureFreshSession() {
  if (!session) throw new Error("Belum masuk.");
  const expiresAt = (session.expires_at ?? 0) * 1000;
  if (expiresAt && expiresAt - Date.now() > 60000) return session;
  if (!session.refresh_token) return session;
  const body = await supabaseRequest("/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ refresh_token: session.refresh_token }),
  });
  saveSession(body);
  return session;
}

/* Tautan lupa kata sandi (dan tautan konfirmasi lama) kembali ke
   halaman ini dengan token di fragment URL. Ambil sesinya, lalu
   bersihkan URL. */
function consumeAuthCallback() {
  if (!window.location.hash.includes("access_token=")) return;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  const type = params.get("type");
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.search}`,
  );
  if (!accessToken) return;
  pendingRecovery = type === "recovery";
  accountNotice =
    type === "recovery"
      ? "Buat kata sandi baru untuk akun kamu ya."
      : "Kamu sudah masuk.";
  void (async () => {
    try {
      const user = await supabaseRequest("/auth/v1/user", {
        headers: authHeaders({ authorization: `Bearer ${accessToken}` }),
      });
      saveSession({
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_at:
          Math.floor(Date.now() / 1000) +
          Number(params.get("expires_in") ?? 3600),
        user,
      });
      if (pendingRecovery) {
        accountMode = "sandi-baru";
        openAccountView();
      } else {
        await pullMergePush();
        window.location.reload();
      }
    } catch {
      accountError = "Tautan emailnya sudah kedaluwarsa. Minta tautan baru ya.";
      openAccountView();
    }
  })();
}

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
  return normalizeSnapshot({
    version: 1,
    updatedAt: new Date().toISOString(),
    dailyTarget: localNewer ? a.dailyTarget : b.dailyTarget,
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

async function fetchRemoteSnapshot() {
  await ensureFreshSession();
  const rows = await supabaseRequest(
    `/rest/v1/kotoba_progress?select=snapshot,updated_at&user_id=eq.${encodeURIComponent(session.user.id)}`,
    {
      headers: authHeaders({
        authorization: `Bearer ${session.access_token}`,
      }),
    },
  );
  return Array.isArray(rows) && rows[0]?.snapshot ? rows[0].snapshot : null;
}

async function pushSnapshot() {
  if (!supabaseConfigured || !session) return;
  await ensureFreshSession();
  syncState = "menyinkronkan";
  renderAccountView();
  await supabaseRequest("/rest/v1/kotoba_progress?on_conflict=user_id", {
    method: "POST",
    headers: authHeaders({
      authorization: `Bearer ${session.access_token}`,
      prefer: "resolution=merge-duplicates,return=minimal",
    }),
    body: JSON.stringify({
      user_id: session.user.id,
      snapshot,
      updated_at: new Date().toISOString(),
    }),
  });
  syncState = "tersinkron";
  renderAccountView();
}

async function pullMergePush() {
  if (!supabaseConfigured || !session) return false;
  try {
    syncState = "menyinkronkan";
    const remote = await fetchRemoteSnapshot();
    if (remote) {
      snapshot = mergeSnapshots(snapshot, remote);
      reconcileStreak();
      saveLocal();
    }
    await pushSnapshot();
    return Boolean(remote);
  } catch {
    syncState = "sinkron tertunda, progres lokal tetap aman";
    renderAccountView();
    return false;
  }
}

function scheduleSyncPush() {
  if (!supabaseConfigured || !session) return;
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    void pushSnapshot().catch(() => {
      syncState = "sinkron tertunda, progres lokal tetap aman";
      renderAccountView();
    });
  }, 800);
}

/* ---------- Tombol Masuk, tab Akun, dan layar akun ----------
   Gaya mengikuti token tema Muse yang sama (warna, radius, font),
   disuntikkan ke header dan navigasi bawah bundle. */

function escHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const accountIconPaths = [
  "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
  "M4 20c1.5-3.2 4.4-4.8 8-4.8s6.5 1.6 8 4.8",
];

function ensureAuthChrome() {
  if (!document.getElementById("kotoba-auth-style")) {
    const style = document.createElement("style");
    style.id = "kotoba-auth-style";
    style.textContent =
      "body.kotoba-account-open nav[aria-label='Navigasi utama'] button:not(#kotoba-account-tab){color:var(--dim2)!important;font-weight:500!important}" +
      "body.kotoba-account-open nav[aria-label='Navigasi utama'] button:not(#kotoba-account-tab)>span[aria-hidden]{background:transparent!important;opacity:0.75!important}" +
      "body.kotoba-account-open nav[aria-label='Navigasi utama'] button:not(#kotoba-account-tab):has(>span+span)>span:first-child{display:none!important}";
    document.head.appendChild(style);
  }
  const header = document.querySelector("header");
  if (header && !document.getElementById("kotoba-auth-button")) {
    const button = document.createElement("button");
    button.id = "kotoba-auth-button";
    button.type = "button";
    button.addEventListener("click", () => openAccountView());
    header.appendChild(button);
  }
  const navGrid = document.querySelector(
    'nav[aria-label="Navigasi utama"] > div',
  );
  if (navGrid && !document.getElementById("kotoba-account-tab")) {
    navGrid.style.gridTemplateColumns = "repeat(6, 1fr)";
    for (const other of navGrid.querySelectorAll("button")) {
      if (!other.dataset.kotobaBound) {
        other.dataset.kotobaBound = "1";
        other.addEventListener("click", () => closeAccountView());
      }
    }
    const tab = document.createElement("button");
    tab.id = "kotoba-account-tab";
    tab.type = "button";
    tab.setAttribute("aria-label", "Akun");
    tab.innerHTML = `
      <span aria-hidden="true" data-account-icon style="display:flex;align-items:center;justify-content:center;border-radius:999px;padding:0.125rem 0.75rem;color:var(--accent)">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${accountIconPaths.map((d) => `<path d="${d}"/>`).join("")}</svg>
      </span>
      Akun`;
    tab.addEventListener("click", () => openAccountView());
    navGrid.appendChild(tab);
  }
  renderAuthChrome();
}

function renderAuthChrome() {
  const button = document.getElementById("kotoba-auth-button");
  if (button) {
    const loggedIn = Boolean(session);
    const label = loggedIn ? "Akun" : "Masuk";
    if (button.textContent !== label) button.textContent = label;
    button.setAttribute(
      "aria-label",
      loggedIn
        ? `Akun ${session.user.email ?? ""}, ketuk untuk membuka profil`
        : "Masuk dengan email",
    );
    button.style.cssText = loggedIn
      ? "display:flex;height:2.75rem;min-height:2.75rem;flex:none;align-items:center;justify-content:center;border-radius:999px;border:1px solid var(--border);background:var(--surface);color:var(--dim);padding:0 0.65rem;font-size:0.8125rem;font-weight:700"
      : "display:flex;height:2.75rem;min-height:2.75rem;flex:none;align-items:center;justify-content:center;border-radius:999px;border:1px solid transparent;background:var(--primary-from);color:#ffffff;padding:0 0.65rem;font-size:0.8125rem;font-weight:700;box-shadow:var(--primary-shadow)";
  }
  const tab = document.getElementById("kotoba-account-tab");
  if (tab) {
    tab.setAttribute("aria-pressed", accountOpen ? "true" : "false");
    if (accountOpen) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
    tab.style.cssText = `position:relative;display:flex;min-height:3.5rem;flex-direction:column;align-items:center;justify-content:center;gap:0.25rem;padding:0.375rem 0.25rem;font-size:0.6875rem;line-height:1;background:transparent;border:0;color:${accountOpen ? "var(--accent)" : "var(--dim2)"};font-weight:${accountOpen ? "700" : "500"}`;
    const icon = tab.querySelector("[data-account-icon]");
    if (icon) {
      icon.style.background = accountOpen
        ? "color-mix(in srgb, var(--accent) 18%, transparent)"
        : "transparent";
      icon.style.opacity = accountOpen ? "1" : "0.75";
    }
  }
}

function accountOverlay() {
  let overlay = document.getElementById("kotoba-account-view");
  if (!overlay) {
    overlay = document.createElement("section");
    overlay.id = "kotoba-account-view";
    overlay.setAttribute("aria-label", "Akun");
    overlay.style.cssText =
      "position:fixed;z-index:30;display:none;overflow-y:auto;background:var(--bg);color:var(--text)";
    document.body.appendChild(overlay);
  }
  return overlay;
}

function positionAccountView() {
  const overlay = accountOverlay();
  const header = document.querySelector("header");
  const nav = document.querySelector('nav[aria-label="Navigasi utama"]');
  const headerRect = header?.getBoundingClientRect();
  const navRect = nav?.getBoundingClientRect();
  const width = Math.min(window.innerWidth, 44 * 16);
  overlay.style.top = `${headerRect ? headerRect.bottom : 0}px`;
  overlay.style.bottom = `${navRect ? window.innerHeight - navRect.top : 0}px`;
  overlay.style.left = `${(window.innerWidth - width) / 2}px`;
  overlay.style.width = `${width}px`;
}

function openAccountView() {
  accountOpen = true;
  document.body.classList.add("kotoba-account-open");
  const overlay = accountOverlay();
  overlay.style.display = "block";
  positionAccountView();
  renderAccountView();
  renderAuthChrome();
}

function closeAccountView() {
  if (!accountOpen) return;
  accountOpen = false;
  document.body.classList.remove("kotoba-account-open");
  accountOverlay().style.display = "none";
  renderAuthChrome();
}

const inputStyle =
  "width:100%;min-height:3rem;border-radius:var(--radius);border:1px solid var(--border);background:var(--surface);color:var(--text);padding:0.625rem 0.85rem;font-size:1rem;box-sizing:border-box";
const primaryButtonStyle =
  "width:100%;min-height:3.25rem;border-radius:var(--radius);border:1px solid transparent;background:var(--primary-from);color:#ffffff;padding:0.75rem 1.25rem;font-size:1rem;font-weight:600;box-shadow:var(--primary-shadow)";
const secondaryButtonStyle =
  "width:100%;min-height:3.25rem;border-radius:var(--radius);border:1px solid var(--border);background:var(--surface);color:var(--dim);padding:0.75rem 1.25rem;font-size:1rem;font-weight:600";
const labelStyle =
  "display:block;font-size:0.875rem;font-weight:600;margin-top:1rem";
const linkButtonStyle =
  "background:transparent;border:0;color:var(--accent);font-size:0.875rem;font-weight:700;padding:0.5rem 0.25rem;min-height:2.75rem";

function renderAccountView() {
  const overlay = document.getElementById("kotoba-account-view");
  if (!overlay || !accountOpen) return;
  positionAccountView();
  const email = session?.user?.email ?? "";
  let body = "";
  if (!supabaseConfigured) {
    body = `
      <div style="border:1px solid var(--border);background:var(--surface);border-radius:var(--radius);padding:1rem;margin-top:0.75rem;box-shadow:var(--panel-shadow)">
        <p style="margin:0;font-weight:700">Login email sedang disiapkan</p>
        <p style="margin:0.35rem 0 0;font-size:0.875rem;line-height:1.6;color:var(--dim)">Progres kamu tetap tersimpan aman di browser ini. Begitu login aktif, progres lokal akan digabung ke akun kamu tanpa hilang.</p>
      </div>`;
  } else if (session && accountMode !== "sandi-baru") {
    body = `
      <div style="border:1px solid var(--border);background:var(--surface);border-radius:var(--radius);padding:1rem;margin-top:0.75rem;box-shadow:var(--panel-shadow)">
        <p style="margin:0;font-size:0.8125rem;color:var(--dim)">Masuk sebagai</p>
        <p style="margin:0.2rem 0 0;font-size:1.0625rem;font-weight:700;overflow-wrap:anywhere">${escHtml(email)}</p>
        <p style="margin:0.75rem 0 0;font-size:0.875rem;line-height:1.6;color:var(--dim)">Status sinkronisasi: <strong style="color:var(--text)">${escHtml(syncState)}</strong>. Progres hafalan, streak, kata sendiri, dan hasil kuis tersimpan di akun ini dan tetap bisa dipakai offline.</p>
        <button type="button" data-account-action="sync-now" style="${secondaryButtonStyle};margin-top:1rem">Sinkronkan sekarang</button>
        <button type="button" data-account-action="sign-out" style="${secondaryButtonStyle};margin-top:0.6rem;color:var(--bad)">Keluar</button>
      </div>`;
  } else if (accountMode === "sandi-baru") {
    body = `
      <form data-account-form="sandi-baru" style="border:1px solid var(--border);background:var(--surface);border-radius:var(--radius);padding:1rem;margin-top:0.75rem;box-shadow:var(--panel-shadow)">
        <p style="margin:0;font-weight:700">Kata sandi baru</p>
        <label style="${labelStyle}">Kata sandi baru
          <input name="password" type="password" required minlength="6" autocomplete="new-password" placeholder="Minimal 6 karakter" style="${inputStyle};margin-top:0.35rem" />
        </label>
        <button type="submit" style="${primaryButtonStyle};margin-top:1.1rem">Simpan kata sandi</button>
      </form>`;
  } else if (accountMode === "lupa") {
    body = `
      <form data-account-form="lupa" style="border:1px solid var(--border);background:var(--surface);border-radius:var(--radius);padding:1rem;margin-top:0.75rem;box-shadow:var(--panel-shadow)">
        <p style="margin:0;font-weight:700">Lupa kata sandi</p>
        <p style="margin:0.35rem 0 0;font-size:0.875rem;line-height:1.6;color:var(--dim)">Kami kirim tautan untuk membuat kata sandi baru ke email kamu.</p>
        <label style="${labelStyle}">Email
          <input name="email" type="email" required autocomplete="email" placeholder="nama@email.com" style="${inputStyle};margin-top:0.35rem" />
        </label>
        <button type="submit" style="${primaryButtonStyle};margin-top:1.1rem">Kirim tautan</button>
        <button type="button" data-account-action="mode-masuk" style="${linkButtonStyle}">Kembali masuk</button>
      </form>`;
  } else {
    const daftar = accountMode === "daftar";
    body = `
      <div style="display:flex;gap:0.25rem;border:1px solid var(--border);background:var(--surface);border-radius:var(--radius);padding:0.25rem;margin-top:0.75rem" role="tablist" aria-label="Masuk atau daftar">
        <button type="button" role="tab" aria-selected="${!daftar}" data-account-action="mode-masuk" style="flex:1;min-height:2.75rem;border:0;border-radius:calc(var(--radius) - 4px);font-weight:700;font-size:0.875rem;background:${daftar ? "transparent" : "var(--primary-from)"};color:${daftar ? "var(--dim)" : "#ffffff"}">Masuk</button>
        <button type="button" role="tab" aria-selected="${daftar}" data-account-action="mode-daftar" style="flex:1;min-height:2.75rem;border:0;border-radius:calc(var(--radius) - 4px);font-weight:700;font-size:0.875rem;background:${daftar ? "var(--primary-from)" : "transparent"};color:${daftar ? "#ffffff" : "var(--dim)"}">Daftar</button>
      </div>
      <form data-account-form="${daftar ? "daftar" : "masuk"}" style="border:1px solid var(--border);background:var(--surface);border-radius:var(--radius);padding:1rem;margin-top:0.75rem;box-shadow:var(--panel-shadow)">
        <p style="margin:0;font-weight:700">${daftar ? "Buat akun" : "Masuk dengan email"}</p>
        <p style="margin:0.35rem 0 0;font-size:0.875rem;line-height:1.6;color:var(--dim)">${daftar ? "Daftar langsung masuk, tanpa konfirmasi email. Progres di browser ini akan digabung ke akun kamu." : "Progres kamu akan tersinkron antarperangkat dan tetap aman di browser ini."}</p>
        <label style="${labelStyle}">Email
          <input name="email" type="email" required autocomplete="email" placeholder="nama@email.com" style="${inputStyle};margin-top:0.35rem" />
        </label>
        <label style="${labelStyle}">Kata sandi
          <input name="password" type="password" required minlength="6" autocomplete="${daftar ? "new-password" : "current-password"}" placeholder="Minimal 6 karakter" style="${inputStyle};margin-top:0.35rem" />
        </label>
        <button type="submit" style="${primaryButtonStyle};margin-top:1.1rem">${daftar ? "Daftar" : "Masuk"}</button>
        ${daftar ? "" : `<button type="button" data-account-action="mode-lupa" style="${linkButtonStyle}">Lupa kata sandi?</button>`}
      </form>`;
  }
  overlay.innerHTML = `
    <div style="padding:0.5rem ${window.innerWidth >= 640 ? "1.5rem" : "1rem"} 1.5rem">
      <h2 style="font-size:1.375rem;margin:0.5rem 0 0">Akun</h2>
      ${accountNotice ? `<p role="status" style="margin:0.75rem 0 0;font-size:0.875rem;font-weight:600;line-height:1.6;color:var(--good)">${escHtml(accountNotice)}</p>` : ""}
      ${accountError ? `<p role="alert" style="margin:0.75rem 0 0;font-size:0.875rem;font-weight:600;line-height:1.6;color:var(--bad)">${escHtml(accountError)}</p>` : ""}
      ${body}
    </div>`;
  bindAccountView(overlay);
}

function bindAccountView(overlay) {
  for (const button of overlay.querySelectorAll("[data-account-action]")) {
    button.addEventListener("click", async () => {
      const action = button.dataset.accountAction;
      accountError = "";
      if (action === "mode-masuk") accountMode = "masuk";
      if (action === "mode-daftar") accountMode = "daftar";
      if (action === "mode-lupa") accountMode = "lupa";
      if (action === "sync-now") {
        button.disabled = true;
        await pullMergePush();
        accountNotice = "Progres sudah disinkronkan.";
        window.location.reload();
        return;
      }
      if (action === "sign-out") {
        await signOut();
        accountMode = "masuk";
        accountNotice = "Kamu sudah keluar. Progres lokal di browser ini tetap ada.";
      }
      renderAccountView();
      renderAuthChrome();
    });
  }
  const form = overlay.querySelector("[data-account-form]");
  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const email = String(data.get("email") ?? "").trim();
      const password = String(data.get("password") ?? "");
      const submit = form.querySelector('button[type="submit"]');
      if (submit) submit.disabled = true;
      accountError = "";
      accountNotice = "";
      try {
        if (form.dataset.accountForm === "daftar") {
          /* Sesi langsung aktif setelah daftar, muat ulang supaya
             tampilan memakai progres akun yang baru digabung. */
          await signUp(email, password);
          window.location.reload();
        } else if (form.dataset.accountForm === "masuk") {
          await signIn(email, password);
          window.location.reload();
        } else if (form.dataset.accountForm === "lupa") {
          await requestPasswordReset(email);
          accountMode = "masuk";
          accountNotice =
            "Kalau emailnya terdaftar, tautan kata sandi baru sudah dikirim. Periksa kotak masuk ya.";
          renderAccountView();
        } else if (form.dataset.accountForm === "sandi-baru") {
          await updatePassword(password);
          pendingRecovery = false;
          accountMode = "masuk";
          accountNotice = "Kata sandi berhasil diganti. Kamu sudah masuk.";
          await pullMergePush();
          window.location.reload();
        }
      } catch (error) {
        accountError =
          error instanceof Error ? error.message : friendlyAuthError(error);
        renderAccountView();
      } finally {
        if (submit) submit.disabled = false;
      }
    });
  }
}

window.addEventListener("resize", () => {
  if (accountOpen) positionAccountView();
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeAccountView();
});

/* ---------- Mulai ---------- */

async function boot() {
  consumeAuthCallback();
  // Muat kosakata dan gabung progres akun dulu (dengan batas waktu)
  // supaya tampilan pertama sudah memakai progres terbaru.
  const jobs = [loadVocab().catch(() => [])];
  if (supabaseConfigured && session && !pendingRecovery) {
    jobs.push(pullMergePush());
  }
  await Promise.race([
    Promise.all(jobs),
    new Promise((resolve) => window.setTimeout(resolve, 3500)),
  ]);
  const bundle = document.createElement("script");
  bundle.type = "module";
  bundle.src = "./bundle.js?v=2";
  document.body.appendChild(bundle);

  const observer = new MutationObserver(() => ensureAuthChrome());
  observer.observe(document.body, { childList: true, subtree: true });
  ensureAuthChrome();

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Tanpa service worker aplikasi tetap jalan seperti biasa.
      });
    });
  }
}

void boot();
