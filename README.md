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

## Progres lokal dan akun email

Tanpa masuk pun aplikasi bisa dipakai penuh. Progres hafalan, kata
sulit, kata buatan sendiri, hari belajar, streak, Freeze, target harian,
dan hasil kuis disimpan lokal di browser yang dipakai lewat
`localStorage`.

Bila masuk dengan email lewat tombol **Masuk** atau tab **Akun**
(Supabase Auth, daftar langsung masuk tanpa konfirmasi email, lupa
kata sandi tetap lewat tautan email), snapshot
progres disinkronkan ke tabel `kotoba_progress` yang dilindungi Row
Level Security per pengguna. Saat pertama masuk, progres lokal dan
progres di akun digabung tanpa membuang salah satunya, jadi progres
lama tidak hilang. Keluar dari akun tidak menghapus progres lokal.
Soal yang dijawab lewat chat Muse dengan pilihan hafal atau belum
juga masuk ke snapshot akun yang sama, lalu tampil di versi web ini
setelah sinkronisasi berikutnya.

Freeze tersedia 3 kali per minggu kalender Minggu sampai Sabtu dan
angkanya menunjukkan sisa: 3/3, lalu 2/3, 1/3, dan 0/3 bila habis.
Hari terlewat hanya dibekukan bila sisa minggu itu cukup menutup
seluruh celah, jadi Freeze tidak terpakai sementara streak tetap
putus. Api merah berarti sudah belajar, api biru berarti hari itu
terlindungi Freeze, dan api abu-abu berarti streak hari itu belum
dinyalakan.

Tampilan dan perilaku versi ini sama persis dengan versi Muse karena
memakai bundle client yang sama (`docs/bundle.js` dan `docs/styles.css`);
`docs/app.js` hanya mengganti lapisan datanya menjadi lokal plus
sinkronisasi Supabase.

Target harian bisa diubah dari tab **Progres**.

Di desktop ada shortcut keyboard: **Spasi** bolak-balik kartu,
**panah kanan/kiri** kartu berikutnya/sebelumnya, **1** belum hafal,
**2** masih ragu, **3** sudah hafal, **R** dengarkan, **D** detail.
Di kuis, **1 sampai 4** memilih jawaban dan **Enter** lanjut.
Shortcut tidak jalan saat mengetik di form login atau pencarian.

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
    ├── bundle.js
    ├── styles.css
    ├── vocab.json
    ├── manifest.webmanifest
    ├── sw.js
    ├── icon-192.png
    ├── icon-512.png
    ├── icon-maskable-512.png
    ├── icon.svg
    └── icon-maskable.svg
```

Versi ini juga PWA: ada `manifest.webmanifest` dan service worker
(`sw.js`) yang menyimpan app shell beserta `vocab.json` di cache, jadi
aplikasinya bisa diinstal dari browser (misalnya Brave atau Chrome di
Android lewat menu **Install app** / **Tambahkan ke layar utama**) dan
tetap bisa dibuka offline setelah kunjungan pertama, termasuk di
aplikasi yang terinstal. Ikonnya memakai logo gelembung 言 yang lurus dan simetris, sama dengan header, dalam format
PNG 192x192, 512x512, dan maskable 512x512 (plus SVG sebagai cadangan).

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
- Kunci Supabase di bundle client adalah publishable key yang memang
  aman untuk client dan dibatasi Row Level Security. Secret key dan
  service_role key tidak pernah masuk repository ini.

## Sumber dan atribusi

- Daftar kata, cara baca, romaji, jenis kata, dan contoh kalimat dari
  [OpenJLPT](https://github.com/evanclan/OpenJLPT) 0.3.0 data
  29 September 2026, commit `0d1d3410bec9`, berdasarkan daftar
  Jonathan Waller, JMdict, KANJIDIC2, dan Tatoeba, lisensi
  CC BY-SA 4.0. Setelah audit klasifikasi, totalnya 3.807 kata:
  N4 483, N3 1.569, N2 1.755.
- Audit klasifikasi 19 Desember 2026 memakai daftar
  [LearnFromX](https://learnfromx.com/jlpt-vocabulary-list) versi
  20 November 2026, commit `d997fb515c68`, lisensi CC BY-SA 4.0.
  Kata yang daftar itu tempatkan di N5 atau N1 dikeluarkan dari
  daftar belajar, termasuk 115 kata dari N4 lama, 105 dari N3 lama,
  dan 40 dari N2 lama. Progres kata yang dikeluarkan tidak dihapus
  dari snapshot akun. Selain itu 45 kata dipindah naik levelnya
  karena daftar audit atau level Waller asli menempatkannya lebih
  sulit daripada label lama: 28 kata N4 ke N3 seperti 案内, 運転,
  運動, 計画, 経験, 出席, 準備, 承知, 食事, 相談, 複雑, 放送,
  輸出, 輸入; 4 kata N4 ke N2 yaitu 再来月, 再来週, すっと,
  引き出す; dan 13 kata N3 ke N2 seperti 管理, 関連, 議員, 機能,
  攻撃, 事態, 状況, 販売, 評価. Kata tidak diturunkan ke deck yang
  lebih mudah, supaya deck mudah tidak tercampur kata yang terasa
  lebih sulit. Progres tetap menempel pada id kata.
- Arti bahasa Indonesia dan terjemahan contoh kalimat diterjemahkan dan
  diaudit untuk aplikasi ini.
- Level JLPT adalah perkiraan komunitas (daftar Jonathan Waller), bukan
  daftar resmi JLPT, karena JLPT tidak menerbitkan daftar kata resmi.
- Font [Noto Sans JP](https://fonts.google.com/noto/specimen/Noto+Sans+JP)
  dari Google Fonts, lisensi SIL Open Font License 1.1.
- Urutan goresan kanji berasal dari
  [KanjiVG](http://kanjivg.tagaini.net) commit
  `9b39713b8901dbd8ac7fc69d27935168e3e44553` tanggal
  28 November 2026, lisensi CC BY-SA 3.0.
