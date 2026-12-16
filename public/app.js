import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  doc,
  getDoc,
  getFirestore,
  serverTimestamp,
  setDoc,
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

/* Konfigurasi web publik Firebase. Ini identifier publik, bukan rahasia.
   Keamanan data dijaga Firebase Authentication dan aturan Firestore:
   hanya pemilik akun (request.auth.uid) yang bisa membaca/menulis
   datanya. Jangan pernah menaruh service account atau private key di
   repository ini. */
const firebaseConfig = {
  apiKey: "AIzaSyAeqjkP_RDwYt3-W3l_oruNFMrEVGUgzhU",
  authDomain: "kartu-kotoba.web.app",
  projectId: "kartu-kotoba",
  storageBucket: "kartu-kotoba.firebasestorage.app",
  messagingSenderId: "1067479643041",
  appId: "1:1067479643041:web:cd6e66ef90fa9b3d4a51e0",
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
auth.languageCode = "id";
getRedirectResult(auth).catch(() => {});
const db = getFirestore(app);

const LEVELS = ["N4", "N3", "N2"];
const DECKS = [
  ["N4", "N4"],
  ["N3", "N3"],
  ["N2", "N2"],
  ["campur", "Campur"],
  ["ulang", "Ulangi yang sulit"],
  ["sendiri", "Kata sendiri"],
];
const NAV = [
  ["beranda", "var(--primary-from)", "Beranda", ["M4 11.5 12 4l8 7.5", "M6 10v9h4.5v-5h3v5H18v-9"]],
  ["daftar", "var(--accent)", "Daftar", ["M9 6h11", "M9 12h11", "M9 18h11", "M4.5 6h.01", "M4.5 12h.01", "M4.5 18h.01"]],
  ["belajar", "var(--level-n4)", "Belajar", ["M8 3.5h11a1.5 1.5 0 0 1 1.5 1.5v13a1.5 1.5 0 0 1-1.5 1.5H8z", "M5.5 6.5h-1A1.5 1.5 0 0 0 3 8v11a1.5 1.5 0 0 0 1.5 1.5h1"]],
  ["kuis", "var(--level-n3)", "Kuis", ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "m8.5 12.5 2.5 2.5 4.5-5"]],
  ["progres", "#c25e7e", "Progres", ["M5 20V11", "M12 20V4", "M19 20v-6"]],
  ["akun", "var(--level-n2)", "Akun", ["M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z", "M4.5 20.5c1.2-3.2 4-4.8 7.5-4.8s6.3 1.6 7.5 4.8"]],
];
const FREEZE_WEEKLY_LIMIT = 3;
const FREEZE_MAX_BALANCE = 3;
const LOCAL_KEY = "kotoba-snapshot-local";

let vocab = [];
let user = undefined; // undefined = memeriksa, null = tamu
let snapshot = loadLocalSnapshot();
let tab = "beranda";
let deck = "N4";
let furigana = true;
let syncState = "idle";
let syncMessage = "";
let lastSyncedAt = null;
let pushTimer = null;

// Keadaan sesi belajar
let studyQueue = [];
let studyIndex = 0;
let flipped = false;
let studyAdvancing = false;
let studyResetting = false;
let studyAdvanceToken = 0;
let studyStats = { belum: 0, ragu: 0, hafal: 0 };
let streakExplainOpen = false;

// Keadaan kuis
let quizPhase = "atur";
let quizQuestions = [];
let quizIndex = 0;
let quizPicked = null;
let quizScore = 0;
let quizKind = "campur";
let quizCount = 10;

// Keadaan daftar
let listQuery = "";
let listStatus = "semua";
let listLimit = 50;
let expandedId = null;
let showAddForm = false;

// Keadaan akun
let authMode = "masuk";
let authBusy = false;
let authError = "";
let authNotice = "";
let showPassword = false;

const root = document.getElementById("app");

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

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

/* Sistem progres Leitner per kata: box 0 sampai 6, interval jatuh
   tempo 0, 1, 2, 4, 8, 16, 30 hari. Belum hafal turun 1 box dan
   jatuh tempo sekarang, Ragu naik 1, Hafal naik 2. Benar-benar
   hafal hanya box minimal 5. */
const LEITNER_INTERVAL_DAYS = [0, 1, 2, 4, 8, 16, 30];
const DAY_MS = 86400000;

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
  if (entry.box !== undefined && entry.box !== null) {
    return {
      ...entry,
      box: clampBox(entry.box),
      dueAt: entry.dueAt ?? null,
      correctCount: Math.max(0, entry.correctCount ?? 0),
      wrongCount: Math.max(0, entry.wrongCount ?? 0),
      lastResult: entry.lastResult ?? null,
      seen: entry.seen ?? true,
    };
  }
  const updated = Date.parse(entry.updatedAt) || Date.now();
  if (entry.status === "hafal") {
    return { ...entry, box: 5, dueAt: new Date(updated + 16 * DAY_MS).toISOString(), correctCount: 1, wrongCount: 0, lastResult: "benar", seen: true };
  }
  if (entry.status === "ragu") {
    return { ...entry, box: 3, dueAt: new Date(updated + 4 * DAY_MS).toISOString(), correctCount: 1, wrongCount: 0, lastResult: "benar", seen: true };
  }
  return { ...entry, box: 1, dueAt: new Date(updated + DAY_MS).toISOString(), correctCount: 0, wrongCount: 1, lastResult: "salah", seen: true };
}

function normalizeSnapshot(value) {
  const snap = { ...emptySnapshot(), ...value };
  snap.progress = (snap.progress ?? []).map(normalizeProgressEntry);
  return snap;
}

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

function loadLocalSnapshot() {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    if (!raw) return emptySnapshot();
    const parsed = JSON.parse(raw);
    return normalizeSnapshot(parsed);
  } catch {
    return emptySnapshot();
  }
}

function saveLocal() {
  snapshot.updatedAt = new Date().toISOString();
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify(snapshot));
  } catch {
    // abaikan bila penyimpanan penuh
  }
  schedulePush();
}

function schedulePush() {
  if (!user) return;
  window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => void pushCloud(), 800);
}

function snapshotDoc(uid) {
  return doc(db, "users", uid, "sync", "snapshot");
}

async function pullCloud(uid) {
  const snap = await getDoc(snapshotDoc(uid));
  if (!snap.exists()) return null;
  return snap.data().snapshot ?? null;
}

async function pushCloud() {
  if (!user) return;
  syncState = "syncing";
  if (tab === "akun") render();
  try {
    await setDoc(
      doc(db, "users", user.uid),
      {
        email: user.email,
        displayName: user.displayName,
        photoURL: user.photoURL,
        emailVerified: user.emailVerified,
        dailyTarget: snapshot.dailyTarget,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    await setDoc(snapshotDoc(user.uid), {
      snapshot,
      updatedAt: serverTimestamp(),
    });
    syncState = "synced";
    syncMessage = "Progresmu tersinkron ke akun ini.";
    lastSyncedAt = new Date();
  } catch (error) {
    syncState = "error";
    syncMessage =
      error && error.code === "permission-denied"
        ? "Login berhasil, tetapi Firestore menolak sinkronisasi. Aturan Firestore-nya perlu diterapkan dulu supaya hanya pemilik akun yang bisa mengakses datanya. Progresmu di perangkat ini tetap aman."
        : "Sinkronisasinya belum berhasil. Progresmu di perangkat ini tetap aman, coba lagi sebentar lagi ya.";
  }
  if (tab === "akun") render();
}

/* Gabung antarperangkat dengan nilai Leitner aman tertinggi: box dan
   counter diambil yang terbesar, seen OR, jatuh tempo mengikuti box
   tertinggi, hasil terakhir dari penilaian paling baru. */
function mergeSnapshots(a, b) {
  const progressByWord = new Map();
  for (const rawEntry of [...a.progress, ...b.progress]) {
    const entry = normalizeProgressEntry(rawEntry);
    const existing = progressByWord.get(entry.wordId);
    if (!existing) {
      progressByWord.set(entry.wordId, { ...entry });
      continue;
    }
    const box = Math.max(clampBox(existing.box), clampBox(entry.box));
    const dueCandidates = [existing, entry]
      .filter((item) => clampBox(item.box) === box && item.dueAt)
      .map((item) => Date.parse(item.dueAt));
    const entryNewer = Date.parse(entry.updatedAt) > Date.parse(existing.updatedAt);
    const merged = {
      ...existing,
      box,
      dueAt: dueCandidates.length
        ? new Date(Math.min(...dueCandidates)).toISOString()
        : (existing.dueAt ?? entry.dueAt ?? null),
      correctCount: Math.max(existing.correctCount ?? 0, entry.correctCount ?? 0),
      wrongCount: Math.max(existing.wrongCount ?? 0, entry.wrongCount ?? 0),
      lastResult:
        Date.parse(entry.updatedAt) === Date.parse(existing.updatedAt)
          ? existing.lastResult === "salah" || entry.lastResult === "salah"
            ? "salah"
            : (existing.lastResult ?? entry.lastResult ?? null)
          : entryNewer
            ? (entry.lastResult ?? null)
            : (existing.lastResult ?? null),
      seen: Boolean(existing.seen || entry.seen),
      reviews: Math.max(existing.reviews, entry.reviews),
      updatedAt: entryNewer ? entry.updatedAt : existing.updatedAt,
    };
    merged.status = derivedStatus(merged);
    progressByWord.set(entry.wordId, merged);
  }
  const daysByDay = new Map();
  for (const entry of [...a.studyDays, ...b.studyDays]) {
    const existing = daysByDay.get(entry.day);
    if (!existing) daysByDay.set(entry.day, { ...entry });
    else {
      existing.cards = Math.max(existing.cards, entry.cards);
      existing.frozen = existing.frozen && entry.frozen;
    }
  }
  const quizKeys = new Set();
  const quiz = [...a.quiz, ...b.quiz].filter((entry) => {
    const key = `${entry.deck}|${entry.total}|${entry.correct}|${entry.createdAt}`;
    if (quizKeys.has(key)) return false;
    quizKeys.add(key);
    return true;
  });
  const customById = new Map(
    [...a.customWords, ...b.customWords].map((word) => [word.id, word]),
  );
  const newer = Date.parse(a.updatedAt) >= Date.parse(b.updatedAt) ? a : b;
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    dailyTarget: newer.dailyTarget,
    progress: [...progressByWord.values()],
    studyDays: [...daysByDay.values()].sort((x, y) => x.day.localeCompare(y.day)),
    streak: {
      freezeBalance: Math.min(3, Math.max(a.streak.freezeBalance, b.streak.freezeBalance)),
      freezeAwardsGranted: Math.max(
        a.streak.freezeAwardsGranted,
        b.streak.freezeAwardsGranted,
      ),
      freezesUsed: Math.max(a.streak.freezesUsed, b.streak.freezesUsed),
      lastFreezeDay: a.streak.lastFreezeDay ?? b.streak.lastFreezeDay,
    },
    quiz,
    customWords: [...customById.values()],
  };
}

async function syncOnLogin() {
  if (!user) return;
  syncState = "syncing";
  if (tab === "akun") render();
  try {
    const cloud = await pullCloud(user.uid);
    if (cloud) snapshot = mergeSnapshots(snapshot, cloud);
    reconcileStreak();
    saveLocal();
    await pushCloud();
    void queryRefresh();
  } catch (error) {
    syncState = "error";
    syncMessage =
      error && error.code === "permission-denied"
        ? "Login berhasil, tetapi Firestore menolak sinkronisasi. Aturan Firestore-nya perlu diterapkan dulu supaya hanya pemilik akun yang bisa mengakses datanya. Progresmu di perangkat ini tetap aman."
        : "Sinkronisasinya belum berhasil. Progresmu di perangkat ini tetap aman, coba lagi sebentar lagi ya.";
    if (tab === "akun") render();
  }
}

function queryRefresh() {
  render();
}

// ---------- Data turunan ----------

function allWords() {
  const custom = snapshot.customWords.map((word) => ({
    id: word.id,
    word: word.word,
    reading: word.reading,
    romaji: word.romaji,
    meanings: [word.meaning],
    pos: [],
    level: word.level,
    exampleJa: word.exampleJa,
    exampleFurigana: null,
    exampleId: null,
    sortOrder: word.sortOrder,
    isCustom: true,
  }));
  return [...vocab, ...custom];
}

function progressByWord() {
  return new Map(snapshot.progress.map((entry) => [entry.wordId, entry]));
}

function deckWords(whichDeck) {
  const words = allWords();
  const progress = progressByWord();
  if (whichDeck === "sendiri") return words.filter((word) => word.isCustom);
  if (whichDeck === "ulang") {
    return words.filter((word) => {
      const entry = progress.get(word.id);
      return entry?.seen && (clampBox(entry.box) < 5 || entry.lastResult === "salah");
    });
  }
  if (whichDeck === "campur") return words;
  return words.filter((word) => word.level === whichDeck);
}

function countsFor(words) {
  const progress = progressByWord();
  const counts = {
    total: words.length, belum: 0, ragu: 0, hafal: 0, baru: 0,
    dipelajari: 0, benar: 0, salah: 0, akurasi: null, jatuhTempo: 0,
  };
  const now = Date.now();
  for (const word of words) {
    const entry = progress.get(word.id);
    const status = derivedStatus(entry);
    if (!status) {
      counts.baru += 1;
      continue;
    }
    counts[status] += 1;
    counts.dipelajari += 1;
    counts.benar += entry.correctCount ?? 0;
    counts.salah += entry.wrongCount ?? 0;
    if (entry.dueAt && Date.parse(entry.dueAt) <= now) counts.jatuhTempo += 1;
  }
  const answered = counts.benar + counts.salah;
  counts.akurasi = answered > 0 ? Math.round((counts.benar / answered) * 100) : null;
  return counts;
}

function jakartaDay(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const ms = Date.parse(`${parts}T00:00:00Z`) + offsetDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function shiftDay(day, offsetDays) {
  const ms = Date.parse(`${day}T00:00:00Z`) + offsetDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function dayDiff(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

function frozenInWindow(days, endDay) {
  return days.filter(
    (entry) => entry.frozen && dayDiff(entry.day, endDay) >= 0 && dayDiff(entry.day, endDay) < 7,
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

/* Api beruntun dan bekukan otomatis: tidak ada bekukan manual. Bila satu
   hari penuh terlewat tanpa belajar, 1 bekukan otomatis terpakai untuk
   hari itu selama saldo tersedia, maksimal 3 hari beku dalam 7 hari dan
   saldo tersimpan maksimal 3. Saldo mulai 1, bertambah 1 tiap 7 hari
   belajar. Hari ini tidak dibekukan karena harinya belum selesai. */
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
  const todayRow = byDay.get(jakartaDay());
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
  const totalStudiedDays = snapshot.studyDays.filter((entry) => !entry.frozen).length;
  return {
    current,
    best,
    studiedToday,
    frozenToday,
    todayCards: todayRow?.cards ?? 0,
    totalStudiedDays,
    freezeUsedThisWeek: snapshot.studyDays.filter((entry) => {
      const today = jakartaDay();
      const sunday = shiftDay(today, -new Date(`${today}T00:00:00Z`).getUTCDay());
      return entry.frozen && entry.day >= sunday && entry.day <= today;
    }).length,
    week: Array.from({ length: 7 }, (_, i) => {
      const today = jakartaDay();
      const sunday = shiftDay(today, -new Date(`${today}T00:00:00Z`).getUTCDay());
      const day = shiftDay(sunday, i);
      const row = day <= today ? byDay.get(day) : undefined;
      return {
        day,
        state: !row ? "kosong" : row.frozen ? "beku" : "belajar",
      };
    }),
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

function markWord(wordId, status) {
  const index = snapshot.progress.findIndex((entry) => entry.wordId === wordId);
  const prev = index >= 0 ? normalizeProgressEntry(snapshot.progress[index]) : null;
  const next = { wordId, ...gradeEntry(prev, status) };
  if (index >= 0) snapshot.progress[index] = next;
  else snapshot.progress.push(next);
  recordStudyDay(1);
  saveLocal();
}

function shuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function speak(text) {
  try {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "ja-JP";
    utterance.rate = 0.88;
    const voice = window.speechSynthesis
      .getVoices()
      .find((candidate) => candidate.lang.toLowerCase().startsWith("ja"));
    if (voice) utterance.voice = voice;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Suara Jepang bergantung pada perangkat.
  }
}

function furiganaHtml(text) {
  if (!text || !furigana) return "";
  return esc(text).replace(
    /\{([^|}]+)\|([^}]+)\}/g,
    "<ruby>$1<rt>$2</rt></ruby>",
  );
}

// ---------- Tampilan ----------

function navIcon(paths) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths.map((d) => `<path d="${d}"/>`).join("")}</svg>`;
}

function segmentedBar(counts) {
  const total = Math.max(counts.total, 1);
  const pct = (value) => `${(value / total) * 100}%`;
  return `<div class="bar" role="img" aria-label="Sudah hafal ${counts.hafal}, ragu ${counts.ragu}, belum hafal ${counts.belum}, belum dipelajari ${counts.baru} dari ${counts.total} kata">
    <span class="hafal" style="width:${pct(counts.hafal)}"></span>
    <span class="ragu" style="width:${pct(counts.ragu)}"></span>
    <span class="belum" style="width:${pct(counts.belum)}"></span>
  </div>`;
}

function render() {
  const streak = computeStreak();
  const fixed = tab === "belajar" || tab === "kuis";
  root.innerHTML = `
  <div class="shell">
    <header class="topbar">
      <svg class="logo-badge" aria-hidden="true" viewBox="0 0 48 48"><rect x="15" y="5" width="27" height="36" rx="6" transform="rotate(10 28 23)" fill="#dce8cf" stroke="#4d7c0f" stroke-width="2.4"/><rect x="6" y="6" width="27" height="36" rx="6" transform="rotate(-6 19 24)" fill="#f3f8fd" stroke="#223a5e" stroke-width="2.6"/><path d="M15.5 15v18M26 15.5 16.8 23.4M18.6 25.2 27 33" fill="none" stroke="#223a5e" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="36.5" cy="38" r="6.4" fill="#b93a22"/><path d="M33.8 35.4h5.4M36.5 35.4v5.2M34.2 40.6h4.6" fill="none" stroke="#f3f8fd" stroke-width="1.5" stroke-linecap="round"/></svg><h1>Kotoba <span>N4 · N3 · N2</span></h1>
      <button type="button" class="chip ${streak.frozenToday ? "frozen" : streak.studiedToday ? "lit" : ""}" data-action="goto" data-tab="beranda" aria-label="Api beruntun ${streak.current} hari">
        ${streak.frozenToday ? "❄" : "🔥"} ${streak.current}
      </button>
      <button type="button" class="chip" data-action="toggle-furigana" aria-pressed="${furigana}" aria-label="Furigana ${furigana ? "nyala" : "mati"}" style="${furigana ? "color:var(--accent)" : "text-decoration:line-through"}">あ</button>
      <button type="button" class="chip account-chip ${user ? "signed-in" : ""}" data-action="goto" data-tab="akun" aria-label="${user ? `Akun ${esc(user.email ?? "")}` : "Masuk akun untuk sinkronisasi progres"}">
        ${user ? esc((user.displayName ?? user.email ?? "A").trim().charAt(0).toUpperCase()) : "Masuk"}
      </button>
    </header>
    ${tab === "belajar" || tab === "daftar" ? deckPickerHtml() : ""}
    <main class="content ${fixed ? "fixed" : ""}">
      ${tab === "beranda" ? homeHtml(streak) : ""}
      ${tab === "belajar" ? studyHtml() : ""}
      ${tab === "daftar" ? listHtml() : ""}
      ${tab === "kuis" ? quizHtml() : ""}
      ${tab === "progres" ? progressHtml(streak) : ""}
      ${tab === "akun" ? accountHtml() : ""}
    </main>
    ${streakExplainOpen ? streakExplainHtml() : ""}
    <nav class="bottombar" aria-label="Navigasi utama">
      <div class="grid">
        ${NAV.map(([id, color, label, paths]) => `
          <button type="button" class="${tab === id ? "active" : ""}" data-action="goto" data-tab="${id}" aria-current="${tab === id ? "page" : "false"}" style="${tab === id ? `color:${color}` : ""}">
            <span aria-hidden="true" style="color:${color};opacity:${tab === id ? 1 : 0.75};background:${tab === id ? `color-mix(in srgb, ${color} 18%, transparent)` : "transparent"};border-radius:999px;padding:0.125rem 0.75rem;display:flex">${navIcon(paths)}</span>${label}
          </button>`).join("")}
      </div>
    </nav>
  </div>`;
  bindEvents();
}

function deckPickerHtml() {
  return `<div class="segmented" role="tablist" aria-label="Pilih level">
    ${DECKS.map(([id, label]) => `<button type="button" role="tab" aria-selected="${deck === id}" class="${deck === id ? "active" : ""}" data-action="deck" data-deck="${id}">${label}</button>`).join("")}
  </div>`;
}

const WEEKDAY_LABELS = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
function weekStripHtml(streak) {
  const cells = streak.week.map((entry, index) => {
    const weekday = WEEKDAY_LABELS[new Date(`${entry.day}T00:00:00Z`).getUTCDay()] ?? "";
    const today = entry.day === jakartaDay();
    const bg = entry.state === "belajar" ? "#ffffff" : entry.state === "beku" ? "var(--freeze)" : "rgba(255,255,255,0.25)";
    const icon = entry.state === "belajar" ? "🔥" : entry.state === "beku" ? "❄" : "·";
    const label = entry.state === "belajar" ? "belajar" : entry.state === "beku" ? "freeze" : "kosong";
    return `<button type="button" data-action="streak-explain" aria-haspopup="dialog" aria-label="${weekday} ${entry.day}: ${label}${today ? " (hari ini)" : ""}. Ketuk untuk penjelasan ikon streak." style="flex:1;display:flex;flex-direction:column;align-items:center;gap:0.25rem;border:0;background:transparent;color:inherit;padding:0.125rem 0">
      <span aria-hidden="true" style="width:2rem;height:2rem;border-radius:999px;display:flex;align-items:center;justify-content:center;background:${bg};color:#fff;font-size:0.875rem;${today ? "box-shadow:0 0 0 2px transparent,0 0 0 4px #ffffff" : ""}">${icon}</span>
      <span aria-hidden="true" style="font-size:0.6875rem;color:#ffffff;${today ? "font-weight:800" : "opacity:0.85"}">${weekday}</span>
    </button>`;
  }).join("");
  return `<div role="img" aria-label="Minggu ini, Minggu sampai Sabtu: merah hari belajar, biru hari freeze, redup hari kosong" style="display:flex;gap:0.25rem;margin-top:0.875rem">${cells}</div>`;
}

function streakExplainHtml() {
  return `<div class="streak-sheet-overlay">
    <button type="button" class="streak-sheet-backdrop" data-action="streak-explain-close" aria-label="Tutup penjelasan ikon streak"></button>
    <div class="streak-sheet" role="dialog" aria-modal="true" aria-label="Penjelasan ikon streak">
      <div class="streak-sheet-head">
        <h3>Arti ikon</h3>
        <button type="button" class="small-learn-btn" data-action="streak-explain-close">Tutup</button>
      </div>
      <ul>
        <li><span class="sheet-icon" aria-hidden="true">🔥</span><span><strong>Api:</strong> streak hari belajar.</span></li>
        <li><span class="sheet-icon" aria-hidden="true">🏆</span><span><strong>Piala:</strong> rekor terbaik.</span></li>
        <li><span class="sheet-icon" aria-hidden="true">❄</span><span><strong>Salju:</strong> Freeze terpakai minggu ini. Freeze otomatis dipakai bila sehari tidak belajar.</span></li>
        <li><span class="sheet-icon" aria-hidden="true">●</span><span><strong>Merah</strong> belajar, <strong>biru</strong> dibekukan, <strong>redup</strong> kosong.</span></li>
      </ul>
    </div>
  </div>`;
}

function homeHtml(streak) {
  const overall = countsFor(allWords());
  const target = snapshot.dailyTarget;
  return `
  <section aria-label="Beranda">
    <div class="panel absen">
      <p style="margin:0;font-weight:700;font-size:1.125rem">Lanjut belajar</p>
      <p class="small muted" style="margin:0.25rem 0 0">
        ${streak.studiedToday ? "Apimu sudah menyala hari ini." : streak.frozenToday ? "Hari ini freeze, apimu aman." : "Belajar sebentar hari ini supaya apimu menyala."}
        Target hari ini ${streak.todayCards} dari ${target} kartu.
      </p>
      <div class="bar"><span class="hafal" style="width:${Math.min(100, (streak.todayCards / Math.max(target, 1)) * 100)}%"></span></div>
      <div class="streak-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem">
          <button type="button" data-action="streak-explain" aria-haspopup="dialog" aria-label="Api beruntun ${streak.current} hari. Ketuk untuk penjelasan ikon streak." style="display:flex;align-items:center;gap:0.625rem;border:0;background:transparent;color:#ffffff;padding:0;text-align:left">
            <span aria-hidden="true" style="width:3.5rem;height:3.5rem;border-radius:999px;background:#ffffff;display:flex;align-items:center;justify-content:center;font-size:1.75rem;box-shadow:0 6px 14px rgba(0,0,0,0.18)">${streak.frozenToday ? "❄" : "🔥"}</span>
            <strong aria-hidden="true" style="font-size:2.25rem;line-height:1">${streak.current}</strong>
          </button>
          <div style="display:flex;flex-direction:column;align-items:stretch;gap:0.375rem;flex:none">
            <button type="button" data-action="streak-explain" aria-haspopup="dialog" aria-label="Rekor terbaik ${streak.best} hari. Ketuk untuk penjelasan ikon streak." style="display:flex;align-items:center;justify-content:center;gap:0.375rem;border:0;background:rgba(255,255,255,0.2);color:#ffffff;border-radius:999px;padding:0.5rem 0.75rem;font-size:1.25rem">🏆 <strong aria-hidden="true">${streak.best}</strong></button>
            <button type="button" data-action="streak-explain" aria-haspopup="dialog" aria-label="Freeze terpakai minggu ini ${streak.freezeUsedThisWeek} dari 3. Ketuk untuk penjelasan ikon streak." style="display:flex;align-items:center;justify-content:center;gap:0.375rem;border:0;background:rgba(255,255,255,0.2);color:#ffffff;border-radius:999px;padding:0.5rem 0.75rem;font-size:1.25rem">❄ <strong aria-hidden="true">${streak.freezeUsedThisWeek}/3</strong></button>
          </div>
        </div>
        ${weekStripHtml(streak)}
      </div>
      <div class="actions-row">
        <button type="button" class="btn" data-action="start-study" data-deck="${deck}">Belajar ${esc(deck === "campur" ? "campuran" : deck === "ulang" ? "yang sulit" : deck === "sendiri" ? "kata sendiri" : deck)}</button>
        <button type="button" class="btn secondary" data-action="goto" data-tab="kuis">Kuis</button>
      </div>
      ${user ? `<p class="tiny" style="margin:0.75rem 0 0">Masuk sebagai ${esc(user.email ?? "")} · ${syncState === "synced" ? "progres tersinkron" : syncState === "syncing" ? "sedang menyinkronkan" : "sinkronisasi akun aktif"}</p>`
        : `<p class="tiny" style="margin:0.75rem 0 0">Belum masuk akun. <button type="button" data-action="goto" data-tab="akun" style="border:0;background:transparent;color:var(--accent);font-weight:700;padding:0;min-height:0">Masuk</button> supaya progresmu sama di ponsel dan laptop.</p>`}
    </div>
    <div class="grid-2">
      <div class="stat"><div class="num">${overall.dipelajari.toLocaleString("id-ID")}</div><div class="small muted">sudah dipelajari</div></div>
      <div class="stat"><div class="num">${overall.hafal.toLocaleString("id-ID")}</div><div class="small muted">benar-benar hafal</div></div>
    </div>
  </section>`;
}

function startStudy(whichDeck) {
  deck = whichDeck;
  const pool = deckWords(deck);
  const progress = progressByWord();
  const now = Date.now();
  studyQueue = shuffle(pool)
    .sort((a, b) => compareQueue(progress.get(a.id), progress.get(b.id), now))
    .slice(0, 20);
  studyAdvanceToken += 1;
  studyAdvancing = false;
  studyResetting = false;
  studyIndex = 0;
  flipped = false;
  studyStats = { belum: 0, ragu: 0, hafal: 0 };
  tab = "belajar";
  render();
}

function studyHtml() {
  if (studyQueue.length === 0) {
    return `<section aria-label="Belajar">
      <h2 class="page">Belajar</h2>
      <div class="panel">
        <p style="margin:0">${deck === "sendiri" ? "Belum ada kata buatan sendiri. Tambahkan dari tab Daftar ya." : deck === "ulang" ? "Belum ada kata yang sulit. Tandai kartu sebagai belum hafal atau ragu dulu ya." : "Kartunya belum siap."}</p>
        <button type="button" class="btn" data-action="start-study" data-deck="${deck}" style="margin-top:0.75rem">Mulai sesi</button>
      </div>
    </section>`;
  }
  if (studyIndex >= studyQueue.length) {
    return `<section aria-label="Belajar selesai">
      <h2 class="page">Sesi selesai</h2>
      <div class="panel">
        <p style="margin:0">Kamu menilai ${studyQueue.length} kartu: ${studyStats.hafal} hafal, ${studyStats.ragu} ragu, ${studyStats.belum} belum hafal.</p>
        <div class="actions-row">
          <button type="button" class="btn" data-action="start-study" data-deck="${deck}" ${studyAdvancing ? "disabled" : ""}>Sesi lagi</button>
          <button type="button" class="btn secondary" data-action="goto" data-tab="beranda">Beranda</button>
        </div>
      </div>
    </section>`;
  }
  const card = studyQueue[studyIndex];
  const wordSize = card.word.length <= 2 ? "4.5rem" : card.word.length <= 4 ? "3.5rem" : "2.75rem";
  return `
  <section aria-label="Belajar" style="display:flex;flex-direction:column;flex:1;min-height:0">
    <p class="small muted" style="margin:0.6rem 0 0">Kartu ${studyIndex + 1} dari ${studyQueue.length} · ${esc(card.level)}${card.isCustom ? " · kata sendiri" : ""}</p>
    <div class="bar"><span class="hafal" style="width:${(studyIndex / studyQueue.length) * 100}%"></span></div>
    <div class="flashcard-scene">
      <div class="flashcard-inner ${flipped ? "flipped" : ""} ${studyResetting ? "resetting" : ""}">
        <div class="flashcard-face flashcard-front" data-action="flip" role="button" tabindex="${flipped ? "-1" : "0"}" aria-disabled="${studyAdvancing}" aria-hidden="${flipped}" aria-label="Kartu ${esc(card.word)}, ketuk untuk melihat arti">
          <p class="card-word" style="font-size:${wordSize}">${esc(card.word)}</p>
          <p class="card-hint">Ketuk kartu untuk melihat cara baca dan artinya</p>
        </div>
        <div class="flashcard-face flashcard-back" data-action="flip" role="button" tabindex="${flipped ? "0" : "-1"}" aria-disabled="${studyAdvancing}" aria-hidden="${!flipped}" aria-label="Arti ${esc(card.word)}, ketuk untuk kembali">
          <p class="card-reading">${esc(card.reading)}</p>
          <p class="card-word" style="font-size:2.75rem;margin-top:0.5rem">${esc(card.word)}</p>
          <p class="card-meaning">${esc(card.meanings.join("; "))}</p>
          ${card.romaji ? `<p class="card-meta">${esc(card.romaji)}</p>` : ""}
          ${card.exampleJa ? `<p class="card-example">${furigana && card.exampleFurigana ? furiganaHtml(card.exampleFurigana) : esc(card.exampleJa)}</p>` : ""}
          ${card.exampleId ? `<p class="card-example-id">${esc(card.exampleId)}</p>` : ""}
          <button type="button" class="btn secondary" data-action="speak" data-text="${esc(card.reading)}" style="margin-top:1rem" ${studyAdvancing ? "disabled" : ""}>Dengarkan cara baca</button>
        </div>
      </div>
    </div>
    ${flipped ? `
    <div class="actions-row" role="group" aria-label="Nilai kartu ini">
      <button type="button" class="btn secondary" data-action="mark" data-status="belum" ${studyAdvancing ? "disabled" : ""}><span class="status-dot dot-belum"></span>Belum hafal</button>
      <button type="button" class="btn secondary" data-action="mark" data-status="ragu" ${studyAdvancing ? "disabled" : ""}><span class="status-dot dot-ragu"></span>Ragu</button>
      <button type="button" class="btn" data-action="mark" data-status="hafal" ${studyAdvancing ? "disabled" : ""}><span class="status-dot dot-hafal"></span>Hafal</button>
    </div>` : `
    <div class="actions-row">
      <button type="button" class="btn secondary" data-action="skip" ${studyAdvancing ? "disabled" : ""}>Lewati</button>
      <button type="button" class="btn" data-action="flip" ${studyAdvancing ? "disabled" : ""}>Lihat arti</button>
    </div>`}
  </section>`;
}

function listHtml() {
  const progress = progressByWord();
  const query = listQuery.trim().toLowerCase();
  let words = deckWords(deck);
  if (listStatus !== "semua") {
    words = words.filter((word) => {
      const status = derivedStatus(progress.get(word.id)) ?? "baru";
      return status === listStatus;
    });
  }
  if (query) {
    words = words.filter((word) =>
      [word.word, word.reading, word.romaji, ...word.meanings]
        .join(" ")
        .toLowerCase()
        .includes(query),
    );
  }
  const shown = words.slice(0, listLimit);
  return `
  <section aria-label="Daftar kata">
    <h2 class="page">Daftar kata</h2>
    <label class="field">Cari kata, cara baca, romaji, atau arti
      <input class="text" type="search" data-input="list-query" value="${esc(listQuery)}" placeholder="misalnya 船, ふね, fune, kapal" />
    </label>
    <div class="segmented" role="tablist" aria-label="Filter status">
      ${[["semua", "Semua"], ["baru", "Baru"], ["belum", "Belum"], ["ragu", "Ragu"], ["hafal", "Hafal"]].map(([id, label]) => `<button type="button" role="tab" aria-selected="${listStatus === id}" class="${listStatus === id ? "active" : ""}" data-action="list-status" data-status="${id}">${label}</button>`).join("")}
    </div>
    <p class="small muted">${words.length.toLocaleString("id-ID")} kata</p>
    <button type="button" class="btn secondary block" data-action="toggle-add">${showAddForm ? "Tutup formulir" : "Tambah kata sendiri"}</button>
    ${showAddForm ? addWordFormHtml() : ""}
    <div>
      ${shown.map((word) => {
        const entry = progress.get(word.id);
        const status = derivedStatus(entry);
        const expanded = expandedId === word.id;
        return `
        <button type="button" class="word-row" data-action="expand" data-id="${esc(word.id)}" aria-expanded="${expanded}">
          ${status ? `<span class="status-dot dot-${status}" aria-label="Status ${status}"></span>` : ""}
          <span class="w">${esc(word.word)}</span>
          <span class="r">${esc(word.reading)}</span>
          <span class="m">${esc(word.meanings.join("; "))}</span>
          <span class="tiny">${esc(word.level)}</span>
        </button>
        ${expanded ? `<div class="word-detail">
          <p style="margin:0"><strong>${esc(word.word)}</strong> · ${esc(word.reading)}${word.romaji ? ` · ${esc(word.romaji)}` : ""} · ${esc(word.level)}${word.isCustom ? " · kata sendiri" : ""}</p>
          <p style="margin:0.4rem 0 0">${esc(word.meanings.join("; "))}</p>
          <p class="small muted" style="margin:0.4rem 0 0">${entry?.seen ? `Box ${clampBox(entry.box)} dari 6 · benar ${entry.correctCount ?? 0} · salah ${entry.wrongCount ?? 0}` : "Belum pernah dilihat"}</p>
          ${word.exampleJa ? `<p style="margin:0.6rem 0 0;line-height:1.9">${furigana && word.exampleFurigana ? furiganaHtml(word.exampleFurigana) : esc(word.exampleJa)}</p>` : ""}
          ${word.exampleId ? `<p class="small muted" style="margin:0.2rem 0 0">${esc(word.exampleId)}</p>` : ""}
          <div class="actions-row">
            <button type="button" class="btn secondary" data-action="speak" data-text="${esc(word.reading)}">Dengarkan</button>
            <button type="button" class="btn secondary" data-action="mark-word" data-id="${esc(word.id)}" data-status="belum">Tandai sulit</button>
            ${word.isCustom ? `<button type="button" class="btn danger" data-action="delete-word" data-id="${esc(word.id)}">Hapus</button>` : ""}
          </div>
        </div>` : ""}`;
      }).join("")}
    </div>
    ${words.length > listLimit ? `<button type="button" class="btn secondary block" data-action="list-more" style="margin-top:0.75rem">Tampilkan lagi</button>` : ""}
  </section>`;
}

function addWordFormHtml() {
  return `<form class="panel" data-form="add-word">
    <h3 style="margin:0">Kata sendiri</h3>
    <label class="field">Kata Jepang<input class="text" name="word" required maxlength="40" /></label>
    <label class="field">Cara baca<input class="text" name="reading" required maxlength="60" /></label>
    <label class="field">Romaji<input class="text" name="romaji" maxlength="60" /></label>
    <label class="field">Arti bahasa Indonesia<input class="text" name="meaning" required maxlength="160" /></label>
    <label class="field">Level
      <select class="text" name="level">${LEVELS.map((level) => `<option value="${level}" ${level === "N4" ? "selected" : ""}>${level}</option>`).join("")}</select>
    </label>
    <label class="field">Contoh kalimat Jepang<input class="text" name="example" maxlength="200" /></label>
    <button type="submit" class="btn block" style="margin-top:1rem">Simpan kata</button>
  </form>`;
}

function startQuiz() {
  const pool = deckWords(deck).filter((word) => word.meanings.length > 0);
  const picked = shuffle(pool).slice(0, quizCount);
  quizQuestions = picked.map((card, index) => {
    const kind = quizKind === "campur" ? (index % 2 === 0 ? "reading" : "meaning") : quizKind;
    const correct = kind === "reading" ? card.reading : card.meanings[0];
    const distractors = [];
    for (const other of shuffle(pool)) {
      if (distractors.length >= 3) break;
      const value = kind === "reading" ? other.reading : other.meanings[0];
      if (value && value !== correct && !distractors.includes(value)) distractors.push(value);
    }
    const options = shuffle([correct, ...distractors]);
    return { card, kind, options, answerIndex: options.indexOf(correct) };
  });
  quizIndex = 0;
  quizPicked = null;
  quizScore = 0;
  quizPhase = "main";
  render();
}

function quizHtml() {
  if (quizPhase === "atur") {
    return `<section aria-label="Kuis">
      <h2 class="page">Kuis</h2>
      <p class="small muted">Latihan cara baca dan arti. Hasilnya tersimpan dan ikut tersinkron ke akunmu.</p>
      <div class="segmented" role="tablist" aria-label="Level kuis">
        ${DECKS.map(([id, label]) => `<button type="button" role="tab" aria-selected="${deck === id}" class="${deck === id ? "active" : ""}" data-action="deck" data-deck="${id}">${label}</button>`).join("")}
      </div>
      <div class="segmented" role="tablist" aria-label="Jenis soal">
        ${[["campur", "Campur"], ["reading", "Cara baca"], ["meaning", "Arti"]].map(([id, label]) => `<button type="button" role="tab" aria-selected="${quizKind === id}" class="${quizKind === id ? "active" : ""}" data-action="quiz-kind" data-kind="${id}">${label}</button>`).join("")}
      </div>
      <div class="segmented" role="tablist" aria-label="Jumlah soal">
        ${[5, 10, 15, 20].map((count) => `<button type="button" role="tab" aria-selected="${quizCount === count}" class="${quizCount === count ? "active" : ""}" data-action="quiz-count" data-count="${count}">${count} soal</button>`).join("")}
      </div>
      <button type="button" class="btn block" data-action="start-quiz" style="margin-top:1rem">Mulai kuis</button>
    </section>`;
  }
  if (quizIndex >= quizQuestions.length) {
    return `<section aria-label="Hasil kuis">
      <h2 class="page">Hasil kuis</h2>
      <div class="panel">
        <p style="margin:0;font-size:1.25rem;font-weight:700">Benar ${quizScore} dari ${quizQuestions.length}</p>
        <p class="small muted">Hasil ini sudah tersimpan di tab Progres.</p>
        <div class="actions-row">
          <button type="button" class="btn" data-action="quiz-again">Kuis lagi</button>
          <button type="button" class="btn secondary" data-action="goto" data-tab="progres">Lihat progres</button>
        </div>
      </div>
    </section>`;
  }
  const question = quizQuestions[quizIndex];
  return `<section aria-label="Kuis" style="display:flex;flex-direction:column;flex:1;min-height:0">
    <p class="small muted" style="margin:0.6rem 0 0">Soal ${quizIndex + 1} dari ${quizQuestions.length} · skor ${quizScore}</p>
    <div class="bar"><span class="hafal" style="width:${(quizIndex / quizQuestions.length) * 100}%"></span></div>
    <div class="panel" style="text-align:center;padding:2rem 1rem">
      <p class="card-word" style="font-size:3rem;margin:0">${esc(question.card.word)}</p>
      <p class="muted" style="margin:0.75rem 0 0">${question.kind === "reading" ? "Apa cara bacanya?" : "Apa artinya?"}</p>
    </div>
    <div>
      ${question.options.map((option, index) => {
        let cls = "quiz-option";
        if (quizPicked !== null && index === question.answerIndex) cls += " correct";
        else if (quizPicked === index) cls += " wrong";
        return `<button type="button" class="${cls}" data-action="quiz-pick" data-index="${index}" ${quizPicked !== null ? "disabled" : ""}>${esc(option)}</button>`;
      }).join("")}
    </div>
    ${quizPicked !== null ? `
      <p class="small" role="status" style="margin-top:0.75rem">
        ${quizPicked === question.answerIndex ? "Benar." : "Belum tepat."}
        ${esc(question.card.word)} dibaca ${esc(question.card.reading)}, artinya ${esc(question.card.meanings.join("; "))}.
      </p>
      <button type="button" class="btn block" data-action="quiz-next">${quizIndex + 1 >= quizQuestions.length ? "Lihat hasil" : "Soal berikutnya"}</button>` : ""}
  </section>`;
}

function progressHtml(streak) {
  const overall = countsFor(allWords());
  const progress = progressByWord();
  const hardest = allWords()
    .filter((word) => {
      const entry = progress.get(word.id);
      return entry?.seen && (clampBox(entry.box) < 5 || entry.lastResult === "salah");
    })
    .sort((a, b) => {
      const ea = progress.get(a.id);
      const eb = progress.get(b.id);
      const salahA = ea.lastResult === "salah" ? 0 : 1;
      const salahB = eb.lastResult === "salah" ? 0 : 1;
      return salahA - salahB || (eb.wrongCount ?? 0) - (ea.wrongCount ?? 0) || clampBox(ea.box) - clampBox(eb.box);
    })
    .slice(0, 12);
  const quizTotal = snapshot.quiz.reduce((sum, entry) => sum + entry.total, 0);
  const quizCorrect = snapshot.quiz.reduce((sum, entry) => sum + entry.correct, 0);
  return `<section aria-label="Progres belajar">
    <h2 class="page">Progres belajar</h2>
    <div class="panel">
      <p style="margin:0;font-weight:700">Keseluruhan</p>
      ${segmentedBar(overall)}
      <p class="small muted" style="margin:0.5rem 0 0">
        ${overall.dipelajari.toLocaleString("id-ID")} sudah dipelajari ·
        ${overall.hafal.toLocaleString("id-ID")} benar-benar hafal (box 5+) ·
        ${overall.ragu.toLocaleString("id-ID")} masih dipelajari ·
        ${overall.belum.toLocaleString("id-ID")} belum hafal ·
        ${overall.baru.toLocaleString("id-ID")} belum pernah dilihat
        dari ${overall.total.toLocaleString("id-ID")} kata${overall.akurasi !== null ? ` · akurasi jawaban ${overall.akurasi}%` : ""}${overall.jatuhTempo > 0 ? ` · ${overall.jatuhTempo.toLocaleString("id-ID")} jatuh tempo` : ""}
      </p>
    </div>
    <h3 style="margin:1.25rem 0 0;font-size:1rem">Per level</h3>
    ${LEVELS.map((level) => {
      const counts = countsFor(allWords().filter((word) => word.level === level && !word.isCustom));
      const pct = counts.total ? Math.round((counts.hafal / counts.total) * 100) : 0;
      return `<button type="button" class="level-row" data-action="start-study" data-deck="${level}" aria-label="Belajar level ${level}, ${counts.total} kata, ${pct} persen sudah hafal">
        <span class="level-badge" aria-hidden="true" style="color:var(--level-${level.toLowerCase()});background:color-mix(in srgb, var(--level-${level.toLowerCase()}) 16%, transparent)">${level}</span>
        <span class="grow">
          ${segmentedBar(counts)}
          <span class="compact-level-sub" style="display:block">${counts.hafal.toLocaleString("id-ID")} hafal · ${counts.dipelajari.toLocaleString("id-ID")} dipelajari dari ${counts.total.toLocaleString("id-ID")} kata</span>
        </span>
        <span class="level-percent" style="color:var(--level-${level.toLowerCase()})">${pct}%</span>
      </button>`;
    }).join("")}
    <div class="panel">
      <p style="margin:0;font-weight:700">Kuis</p>
      <p class="small muted" style="margin:0.4rem 0 0">
        ${snapshot.quiz.length === 0 ? "Belum ada hasil kuis tersimpan." : `${snapshot.quiz.length} sesi · benar ${quizCorrect} dari ${quizTotal} soal (${quizTotal ? Math.round((quizCorrect / quizTotal) * 100) : 0}%)`}
      </p>
    </div>
    ${hardest.length ? `<div class="panel"><p style="margin:0;font-weight:700">Paling perlu diulang</p>
      ${hardest.map((word) => { const entry = progress.get(word.id); return `<p class="small" style="margin:0.5rem 0 0"><span class="status-dot dot-${derivedStatus(entry)}"></span><strong>${esc(word.word)}</strong> · ${esc(word.reading)} · ${esc(word.meanings.join("; "))} · box ${clampBox(entry.box)} · salah ${entry.wrongCount ?? 0} kali</p>`; }).join("")}
      <button type="button" class="btn secondary" data-action="start-study" data-deck="ulang" style="margin-top:0.75rem">Ulangi yang sulit</button></div>` : ""}
    <footer class="attribution">
      Daftar kata, cara baca, dan contoh kalimat dari OpenJLPT (berdasarkan JMdict dan Tatoeba), lisensi CC BY-SA 4.0.
      Arti bahasa Indonesia diterjemahkan dan diaudit untuk aplikasi ini. Level JLPT adalah perkiraan komunitas,
      karena JLPT tidak menerbitkan daftar kata resmi. Font Noto Sans JP dari Google Fonts.
    </footer>
  </section>`;
}

function googleMark() {
  return `<svg aria-hidden="true" viewBox="0 0 24 24">
    <path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.3-2.1 3.7-5.1 3.7-8.8Z"/>
    <path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5l-3.9 3C3.2 21.3 7.3 24 12 24Z"/>
    <path fill="#FBBC05" d="M5.2 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.7.4-2.4l-3.9-3C.5 8.2 0 10 0 12s.5 3.8 1.3 5.4l3.9-3Z"/>
    <path fill="#EA4335" d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.2 2.7 1.3 6.6l3.9 3c.9-2.8 3.6-4.9 6.8-4.9Z"/>
  </svg>`;
}

function accountHtml() {
  if (user === undefined) {
    return `<section aria-label="Akun"><h2 class="page">Akun</h2>
      <p class="small muted">Memeriksa status masukmu. Sebentar ya...</p></section>`;
  }
  if (user) {
    const providerLabel = user.providerData.some(
      (provider) => provider.providerId === "google.com",
    )
      ? "Google"
      : "Email dan kata sandi";
    return `<section aria-label="Akun">
      <h2 class="page">Akun</h2>
      <div class="panel absen">
        <div class="profile">
          ${user.photoURL ? `<img class="avatar" src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer" />`
            : `<span class="avatar avatar-fallback" aria-hidden="true">${esc((user.displayName ?? user.email ?? "A").trim().charAt(0).toUpperCase())}</span>`}
          <div style="min-width:0">
            <p class="name">${esc(user.displayName ?? "Pembelajar Kotoba")}</p>
            <p class="email">${esc(user.email ?? "")}</p>
            <p class="meta">Masuk lewat ${providerLabel}${user.emailVerified ? " · email terverifikasi" : " · email belum terverifikasi"}</p>
          </div>
        </div>
        ${!user.emailVerified ? `<div class="inner-box">
          <p class="small muted" style="margin:0">Emailmu belum terverifikasi. Buka tautan verifikasi yang dikirim ke emailmu, atau kirim ulang dari sini.</p>
          <button type="button" class="btn secondary" data-action="resend-verification" ${authBusy ? "disabled" : ""} style="margin-top:0.6rem">Kirim ulang email verifikasi</button>
        </div>` : ""}
        <div class="inner-box" role="status">
          <p style="margin:0;font-weight:700">${syncState === "syncing" ? "Sedang menyinkronkan progres..." : syncState === "synced" ? "Progres tersinkron" : syncState === "error" ? "Sinkronisasi belum berhasil" : "Sinkronisasi akun"}</p>
          <p class="small muted" style="margin:0.25rem 0 0">${esc(syncMessage || "Progres hafalan, kata sulit, kata sendiri, streak, freeze, target harian, dan hasil kuis mengikuti akun ini di ponsel dan laptop.")}${lastSyncedAt && syncState === "synced" ? ` Terakhir tersinkron pukul ${lastSyncedAt.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}.` : ""}</p>
          <button type="button" class="btn" data-action="sync-now" ${syncState === "syncing" ? "disabled" : ""} style="margin-top:0.6rem">Sinkronkan sekarang</button>
        </div>
        ${authError ? `<p class="error" role="alert">${esc(authError)}</p>` : ""}
        ${authNotice ? `<p class="notice" role="status">${esc(authNotice)}</p>` : ""}
      </div>
      <form class="panel" data-form="daily-target">
        <h3 style="margin:0">Target harian</h3>
        <p class="small muted" style="margin:0.25rem 0 0">Jumlah kartu yang ingin kamu nilai setiap hari. Target ini ikut tersinkron ke akunmu.</p>
        <label class="field">Kartu per hari
          <input class="text" type="number" inputmode="numeric" name="target" min="1" max="200" value="${snapshot.dailyTarget}" />
        </label>
        <button type="submit" class="btn" style="margin-top:0.75rem">Simpan target</button>
      </form>
      <button type="button" class="btn danger block" data-action="sign-out" ${authBusy ? "disabled" : ""} style="margin-top:0.75rem">Keluar dari akun</button>
      <p class="tiny" style="text-align:center">Masuk lagi dengan akun yang sama di perangkat lain untuk lanjut belajar dengan progres yang sama.</p>
    </section>`;
  }
  return `<section aria-label="Akun">
    <h2 class="page">Akun</h2>
    <button type="button" class="google-btn" data-action="google-sign-in" ${authBusy ? "disabled" : ""} style="margin-top:1rem">
      ${googleMark()} Masuk dengan Google
    </button>
    <div class="divider" aria-hidden="true">atau dengan email</div>
    <div class="segmented" role="tablist" aria-label="Cara masuk dengan email" style="margin-top:0">
      <button type="button" role="tab" aria-selected="${authMode === "masuk"}" class="${authMode === "masuk" ? "active" : ""}" data-action="auth-mode" data-mode="masuk">Masuk</button>
      <button type="button" role="tab" aria-selected="${authMode === "daftar"}" class="${authMode === "daftar" ? "active" : ""}" data-action="auth-mode" data-mode="daftar">Daftar</button>
    </div>
    <form data-form="auth">
      ${authMode === "daftar" ? `<label class="field">Nama tampilan<input class="text" type="text" name="displayName" autocomplete="name" maxlength="60" placeholder="Nama kamu" /></label>` : ""}
      <label class="field">Email<input class="text" type="email" name="email" autocomplete="email" required maxlength="120" placeholder="nama@email.com" /></label>
      ${authMode !== "lupa" ? `<label class="field">Kata sandi
        <span class="password-wrap">
          <input class="text" type="${showPassword ? "text" : "password"}" name="password" autocomplete="${authMode === "daftar" ? "new-password" : "current-password"}" required minlength="8" maxlength="128" placeholder="Minimal 8 karakter" />
          <button type="button" data-action="toggle-password" aria-label="${showPassword ? "Sembunyikan kata sandi" : "Lihat kata sandi"}">${showPassword ? "Sembunyi" : "Lihat"}</button>
        </span></label>` : ""}
      ${authError ? `<p class="error" role="alert">${esc(authError)}</p>` : ""}
      ${authNotice ? `<p class="notice" role="status">${esc(authNotice)}</p>` : ""}
      <button type="submit" class="btn block" ${authBusy ? "disabled" : ""} style="margin-top:1rem">
        ${authBusy ? "Sebentar ya..." : authMode === "daftar" ? "Daftar dan sinkronkan progres" : authMode === "lupa" ? "Kirim tautan ganti kata sandi" : "Masuk dan sinkronkan progres"}
      </button>
    </form>
    ${authMode === "masuk" ? `<button type="button" class="link-btn" data-action="auth-mode" data-mode="lupa">Lupa kata sandi?</button>` : ""}
    ${authMode === "lupa" ? `<button type="button" class="link-btn" data-action="auth-mode" data-mode="masuk">Kembali ke masuk</button>` : ""}
  </section>`;
}

function authErrorMessage(error) {
  const code = error?.code ?? "";
  switch (code) {
    case "auth/invalid-email":
      return "Alamat emailnya belum benar. Periksa lagi ya.";
    case "auth/email-already-in-use":
      return "Email ini sudah terdaftar. Masuk saja dengan email itu supaya progresnya tetap sama, atau masuk dengan Google bila dulu daftarnya lewat Google.";
    case "auth/weak-password":
      return "Kata sandinya terlalu lemah. Pakai minimal 8 karakter ya.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Email atau kata sandinya belum cocok. Periksa lagi ya.";
    case "auth/too-many-requests":
      return "Terlalu banyak percobaan. Tunggu sebentar, lalu coba lagi ya.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "Jendela masuk Google-nya tertutup sebelum selesai. Coba lagi ya.";
    case "auth/popup-blocked":
      return "Jendela masuk Google diblokir browser. Izinkan pop-up untuk halaman ini, lalu coba lagi.";
    case "auth/network-request-failed":
      return "Jaringannya lagi bermasalah. Periksa koneksimu, lalu coba lagi ya.";
    case "auth/unauthorized-domain":
      return "Domain halaman ini belum diizinkan untuk login Firebase. Domainnya perlu ditambahkan di Firebase Authentication, bagian Authorized domains.";
    default:
      return "Ada kendala saat masuk. Coba lagi ya.";
  }
}

async function runAuth(action) {
  authBusy = true;
  authError = "";
  authNotice = "";
  render();
  try {
    authNotice = await action();
  } catch (error) {
    authError = authErrorMessage(error);
  } finally {
    authBusy = false;
    render();
  }
}

// ---------- Peristiwa ----------

function bindEvents() {
  root.querySelectorAll("[data-action]").forEach((element) => {
    element.addEventListener("click", (event) => {
      const action = element.dataset.action;
      if (action === "speak") event.stopPropagation();
      void handleAction(action, element, event);
    });
    if (element.getAttribute("role") === "button") {
      element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void handleAction(element.dataset.action, element, event);
        }
      });
    }
  });
  root.querySelectorAll("[data-input='list-query']").forEach((input) => {
    input.addEventListener("input", () => {
      listQuery = input.value;
      listLimit = 50;
      const start = input.selectionStart;
      render();
      const next = root.querySelector("[data-input='list-query']");
      if (next) {
        next.focus();
        next.setSelectionRange(start, start);
      }
    });
  });
  root.querySelectorAll("form[data-form]").forEach((form) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void handleForm(form);
    });
  });
}

/* Urutan anti-bocor yang sama dengan web utama: sembunyikan sisi
   belakang dan reset ke depan tanpa transisi, lukis keadaan aman itu,
   baru ganti data kartu, lalu lepas penanda reset pada frame berikutnya. */
function advanceStudy() {
  if (studyAdvancing) return;
  studyAdvancing = true;
  studyResetting = true;
  flipped = false;
  const token = ++studyAdvanceToken;
  render();
  requestAnimationFrame(() => {
    if (token !== studyAdvanceToken) return;
    requestAnimationFrame(() => {
      if (token !== studyAdvanceToken) return;
      studyIndex += 1;
      render();
      requestAnimationFrame(() => {
        if (token !== studyAdvanceToken) return;
        studyAdvancing = false;
        studyResetting = false;
        render();
      });
    });
  });
}

async function handleAction(action, element) {
  switch (action) {
    case "streak-explain":
      streakExplainOpen = true;
      render();
      break;
    case "streak-explain-close":
      streakExplainOpen = false;
      render();
      break;
    case "goto":
      streakExplainOpen = false;
      tab = element.dataset.tab;
      render();
      break;
    case "deck":
      deck = element.dataset.deck;
      if (tab === "belajar") startStudy(deck);
      else render();
      break;
    case "toggle-furigana":
      furigana = !furigana;
      render();
      break;
    case "start-study":
      startStudy(element.dataset.deck);
      break;
    case "flip":
      if (studyAdvancing) break;
      flipped = !flipped;
      render();
      break;
    case "skip":
      advanceStudy();
      break;
    case "mark": {
      if (studyAdvancing) break;
      const card = studyQueue[studyIndex];
      if (card) {
        markWord(card.id, element.dataset.status);
        studyStats[element.dataset.status] += 1;
      }
      advanceStudy();
      break;
    }
    case "speak":
      speak(element.dataset.text);
      break;
    case "list-status":
      listStatus = element.dataset.status;
      listLimit = 50;
      render();
      break;
    case "list-more":
      listLimit += 50;
      render();
      break;
    case "expand":
      expandedId = expandedId === element.dataset.id ? null : element.dataset.id;
      render();
      break;
    case "toggle-add":
      showAddForm = !showAddForm;
      render();
      break;
    case "mark-word":
      markWord(element.dataset.id, element.dataset.status);
      render();
      break;
    case "delete-word":
      snapshot.customWords = snapshot.customWords.filter(
        (word) => word.id !== element.dataset.id,
      );
      snapshot.progress = snapshot.progress.filter(
        (entry) => entry.wordId !== element.dataset.id,
      );
      saveLocal();
      render();
      break;
    case "quiz-kind":
      quizKind = element.dataset.kind;
      render();
      break;
    case "quiz-count":
      quizCount = Number(element.dataset.count);
      render();
      break;
    case "start-quiz":
      startQuiz();
      break;
    case "quiz-again":
      quizPhase = "atur";
      render();
      break;
    case "quiz-pick": {
      if (quizPicked !== null) break;
      const index = Number(element.dataset.index);
      quizPicked = index;
      const correct = index === quizQuestions[quizIndex].answerIndex;
      if (correct) quizScore += 1;
      markWord(quizQuestions[quizIndex].card.id, correct ? "hafal" : "belum");
      render();
      break;
    }
    case "quiz-next":
      quizIndex += 1;
      quizPicked = null;
      if (quizIndex >= quizQuestions.length) {
        snapshot.quiz.push({
          deck,
          total: quizQuestions.length,
          correct: quizScore,
          createdAt: new Date().toISOString(),
        });
        recordStudyDay(0);
        saveLocal();
      }
      render();
      break;
    case "auth-mode":
      authMode = element.dataset.mode;
      authError = "";
      authNotice = "";
      render();
      break;
    case "toggle-password": {
      showPassword = !showPassword;
      const form = element.closest("form");
      const values = form ? Object.fromEntries(new FormData(form)) : {};
      render();
      const nextForm = root.querySelector("form[data-form='auth']");
      if (nextForm) {
        for (const [name, value] of Object.entries(values)) {
          const input = nextForm.elements.namedItem(name);
          if (input) input.value = value;
        }
      }
      break;
    }
    case "google-sign-in":
      await runAuth(async () => {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        try {
          const credential = await signInWithPopup(auth, provider);
          return `Sudah masuk dengan Google sebagai ${credential.user.email}. Progresmu sedang disinkronkan.`;
        } catch (error) {
          if (
            error?.code === "auth/popup-blocked" ||
            error?.code === "auth/popup-closed-by-user" ||
            error?.code === "auth/cancelled-popup-request"
          ) {
            await signInWithRedirect(auth, provider);
            return "Mengalihkan ke Google...";
          }
          throw error;
        }
      });
      break;
    case "resend-verification":
      await runAuth(async () => {
        await sendEmailVerification(user);
        return "Email verifikasinya sudah dikirim ulang. Periksa kotak masukmu ya.";
      });
      break;
    case "sync-now":
      await syncOnLogin();
      render();
      break;
    case "sign-out":
      await runAuth(async () => {
        await pushCloud();
        const synced = syncState === "synced";
        await signOut(auth);
        if (synced) {
          // Progres akun sudah aman di cloud; perangkat ini kembali
          // bersih sebagai tamu.
          snapshot = emptySnapshot();
          try {
            window.localStorage.removeItem(LOCAL_KEY);
          } catch {
            // abaikan
          }
        }
        return "Sudah keluar. Progresmu tetap aman di akun ini.";
      });
      break;
  }
}

async function handleForm(form) {
  const data = Object.fromEntries(new FormData(form));
  if (form.dataset.form === "add-word") {
    snapshot.customWords.push({
      id: `custom-${crypto.randomUUID()}`,
      word: String(data.word).trim(),
      reading: String(data.reading).trim(),
      romaji: String(data.romaji ?? "").trim(),
      meaning: String(data.meaning).trim(),
      level: String(data.level),
      exampleJa: String(data.example ?? "").trim() || null,
      sortOrder: 100000 + snapshot.customWords.length,
    });
    showAddForm = false;
    saveLocal();
    render();
    return;
  }
  if (form.dataset.form === "daily-target") {
    const value = Number(data.target);
    if (Number.isInteger(value) && value >= 1 && value <= 200) {
      snapshot.dailyTarget = value;
      saveLocal();
      authNotice = `Target harianmu sekarang ${value} kartu.`;
      authError = "";
    } else {
      authError = "Target hariannya isi angka 1 sampai 200 ya.";
      authNotice = "";
    }
    render();
    return;
  }
  if (form.dataset.form === "auth") {
    const email = String(data.email ?? "").trim();
    const password = String(data.password ?? "");
    if (!email) {
      authError = "Alamat emailnya isi dulu ya.";
      render();
      return;
    }
    if (authMode !== "lupa" && password.length < 8) {
      authError = "Kata sandinya minimal 8 karakter ya.";
      render();
      return;
    }
    await runAuth(async () => {
      if (authMode === "daftar") {
        const credential = await createUserWithEmailAndPassword(auth, email, password);
        const displayName = String(data.displayName ?? "").trim();
        if (displayName) {
          await updateProfile(credential.user, { displayName });
        }
        await sendEmailVerification(credential.user);
        return `Akunmu sudah dibuat, ${credential.user.email}. Email verifikasi sudah dikirim, periksa kotak masukmu ya. Progresmu sedang disinkronkan.`;
      }
      if (authMode === "lupa") {
        await sendPasswordResetEmail(auth, email);
        authMode = "masuk";
        return "Tautan untuk mengganti kata sandi sudah dikirim ke emailmu. Periksa kotak masukmu ya.";
      }
      const credential = await signInWithEmailAndPassword(auth, email, password);
      return `Sudah masuk sebagai ${credential.user.email}. Progresmu sedang disinkronkan.`;
    });
  }
}

// ---------- Mulai ----------

async function init() {
  try {
    const response = await fetch("./vocab.json");
    vocab = await response.json();
  } catch {
    root.innerHTML = `<main class="loading"><p>Kosakatanya belum berhasil dimuat. Periksa koneksimu, lalu muat ulang ya.</p></main>`;
    return;
  }
  reconcileStreak();
  render();
  onAuthStateChanged(auth, (nextUser) => {
    const wasSignedIn = Boolean(user);
    user = nextUser;
    if (user) {
      void syncOnLogin();
    } else {
      syncState = "idle";
      syncMessage = "";
      if (wasSignedIn) {
        // Keluar akun: kembali ke progres tamu di perangkat ini.
        snapshot = loadLocalSnapshot();
      }
      render();
    }
  });
  window.setInterval(() => {
    if (user && document.visibilityState === "visible") void syncOnLogin();
  }, 60000);
  document.addEventListener("visibilitychange", () => {
    if (user && document.visibilityState === "hidden") void pushCloud();
  });
}

void init();
