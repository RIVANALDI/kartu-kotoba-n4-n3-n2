# Kartu Kotoba N4 N3 N2

Web belajar kosakata bahasa Jepang tingkat JLPT N4, N3, dan N2 dengan arti
berbahasa Indonesia. Ada flashcard bolak-balik, daftar kata, kuis, progres,
api beruntun (streak), bekukan, target harian, dan kata buatan sendiri.
Progres memakai Leitner box 0 sampai 6 (interval jatuh tempo 0, 1, 2, 4, 8,
16, 30 hari): Belum hafal turun 1 box, Ragu naik 1, Hafal naik 2, dan kata
benar-benar hafal hanya bila box minimal 5.

Repository ini **private** dan berisi versi mandiri yang bisa dideploy ke
Firebase Hosting. Progres pengguna tidak disimpan di repository ini.

## Akun dan sinkronisasi

Login memakai **Firebase Authentication**:

- Masuk dengan Google
- Daftar dan masuk dengan email dan kata sandi
- Verifikasi email setelah daftar, bisa dikirim ulang dari tab Akun
- Lupa kata sandi lewat tautan email
- Profil, target harian, dan keluar akun di tab Akun

Progres hafalan, kata sulit, kata buatan sendiri, hari belajar, streak,
bekukan, target harian, dan hasil kuis disinkronkan per UID ke Cloud
Firestore di `users/{uid}/sync/snapshot`. Masuk dengan akun yang sama di
ponsel dan laptop menampilkan progres yang sama. Progres tamu di perangkat
digabung ke akun saat pertama kali masuk, dan penggabungan tidak menimpa
data yang lebih baru.

Aturan Firestore di `firestore.rules` hanya mengizinkan pemilik akun
membaca dan menulis datanya sendiri:

```text
match /users/{uid} {
  allow read, write: if request.auth != null && request.auth.uid == uid;
  match /sync/{document} {
    allow read, write: if request.auth != null && request.auth.uid == uid;
  }
}
```

## Menjalankan lokal

Tidak ada langkah build. Sajikan folder `public/` dengan server statis apa
pun, misalnya:

```bash
npx serve public
```

Login Google hanya bekerja dari domain yang terdaftar di Firebase
Authentication, bagian **Authorized domains**. Untuk pengembangan lokal,
`localhost` biasanya sudah terdaftar.

## Deploy ke Firebase Hosting

Proyek Firebase-nya `kartu-kotoba` (paket gratis Spark), Authentication
Google dan Email/Password aktif, Firestore di region `asia-southeast2`.

```bash
npm install -g firebase-tools
firebase login
firebase deploy --only firestore:rules,hosting
```

Perintah itu menerapkan aturan Firestore dan mengunggah folder `public/`.
Setelah deploy pertama, tambahkan domain hosting-nya (misalnya
`kartu-kotoba.web.app`) ke **Authorized domains** di Firebase Authentication
supaya login Google tidak ditolak. Domain `*.web.app` dan
`*.firebaseapp.com` milik proyek sendiri biasanya sudah otomatis terdaftar.

## Keamanan repository

- Konfigurasi web Firebase di `public/app.js` adalah identifier publik,
  bukan rahasia. Keamanan data dijaga Authentication dan aturan Firestore.
- Jangan pernah commit service account, private key, berkas `.env`, token,
  database pengguna (`app.db`), progres pribadi, atau email pribadi.
  `.gitignore` sudah menutup pola-pola itu.
- `public/vocab.json` hanya berisi dataset kosakata publik dan arti bahasa
  Indonesianya, tanpa progres dan tanpa kata buatan pengguna.

## Sumber dan atribusi

- Daftar kata, cara baca, romaji, jenis kata, dan contoh kalimat dari
  [OpenJLPT](https://github.com/evanclan/OpenJLPT), berdasarkan JMdict dan
  Tatoeba, lisensi CC BY-SA 4.0. Total 4.067 kata: N4 630, N3 1.659,
  N2 1.778.
- Arti bahasa Indonesia dan terjemahan contoh kalimat diterjemahkan dan
  diaudit untuk aplikasi ini.
- Level JLPT adalah perkiraan komunitas (daftar Jonathan Waller), bukan
  daftar resmi JLPT, karena JLPT tidak menerbitkan daftar kata resmi.
- Font [Noto Sans JP](https://fonts.google.com/noto/specimen/Noto+Sans+JP)
  dari Google Fonts, lisensi SIL Open Font License 1.1.
- Urutan goresan kanji pada versi Muse berasal dari
  [KanjiVG](http://kanjivg.tagaini.net), lisensi CC BY-SA 3.0.
