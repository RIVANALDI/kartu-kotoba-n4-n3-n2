# Kartu Kotoba N4 N3 N2

Web belajar kosakata bahasa Jepang tingkat JLPT N4, N3, dan N2 dengan arti
berbahasa Indonesia. Ada flashcard bolak-balik, daftar kata, kuis, progres,
api beruntun (streak), Freeze otomatis, target harian, dan kata buatan
sendiri.

Progres memakai Leitner box 0 sampai 6 dengan interval jatuh tempo
0, 1, 2, 4, 8, 16, dan 30 hari:

- Belum hafal turun 1 box dan jatuh tempo sekarang.
- Ragu naik 1 box.
- Hafal naik 2 box.
- Kata benar-benar hafal hanya bila box minimal 5.

## Tanpa akun, progres lokal

Versi ini tidak memakai akun dan tidak ada login. Progres hafalan, kata
sulit, kata buatan sendiri, hari belajar, streak, Freeze, target harian,
dan hasil kuis disimpan lokal di browser yang dipakai lewat
`localStorage`. Progres tidak dikirim ke server dan tidak ikut tersimpan
di repository ini.

Karena progresnya lokal, browser atau perangkat lain punya progresnya
sendiri. Menghapus data situs di browser juga menghapus progres lokalnya.

Target harian bisa diubah dari tab **Progres**.

## GitHub Pages

Struktur repository siap disajikan GitHub Pages dari branch `main`, folder
`/docs`:

```text
.
├── README.md
├── .gitignore
└── docs/
    ├── index.html
    ├── app.js
    ├── styles.css
    ├── vocab.json
    ├── manifest.webmanifest
    ├── sw.js
    ├── icon.svg
    └── icon-maskable.svg
```

Versi ini juga PWA: ada `manifest.webmanifest` dan service worker
(`sw.js`) yang menyimpan app shell beserta `vocab.json` di cache, jadi
aplikasinya bisa diinstal dari browser (misalnya Brave atau Chrome di
Android lewat menu **Install app** / **Tambahkan ke layar utama**) dan
tetap bisa dibuka offline setelah kunjungan pertama. Progres tetap
lokal di browser, termasuk di aplikasi yang terinstal.

Semua path di `docs/index.html` dan `docs/app.js` bersifat relatif, jadi
situs bekerja dari subpath repository. Setelah GitHub Pages diaktifkan
dengan sumber branch `main` dan folder `/docs`, alamatnya:

https://rivanaldi.github.io/kartu-kotoba-n4-n3-n2/

## Menjalankan lokal

Tidak ada langkah build. Sajikan folder `docs/` dengan server statis apa
pun, misalnya:

```bash
npx serve docs
```

Lalu buka alamat lokal yang ditampilkan server tersebut.

## Keamanan repository

- Jangan pernah commit service account, private key, berkas `.env`, token,
  database pengguna (`app.db`), progres pribadi, atau email pribadi.
  `.gitignore` sudah menutup pola-pola itu.
- `docs/vocab.json` hanya berisi dataset kosakata publik dan arti bahasa
  Indonesianya, tanpa progres dan tanpa kata buatan pengguna.
- Tidak ada konfigurasi layanan akun atau database cloud di repository ini.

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
