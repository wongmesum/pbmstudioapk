# Hasil pemeriksaan Android — 5 Desember 2026

| Pemeriksaan | Hasil aktual |
|---|---|
| TypeScript `pnpm check` | Lolos, tanpa error tipe. |
| Unit test aplikasi mobile `pnpm test` | 42 lolos; 1 test integrasi logout starter dilewati. |
| Lint `pnpm lint` | Lolos, tanpa error lint. Ada warning tooling tentang format modul konfigurasi ESLint. |
| Versi dependensi `expo install --check` | Dependencies are up to date. |
| `expo-doctor` | 20/20 pemeriksaan lolos. |
| Expo Android prebuild | Sumber Gradle/manifest/activity berhasil digenerasikan pada salinan terpisah. Tidak menjalankan Gradle compile atau rilis. |
| Expo Android JS export `--no-bytecode` | Berhasil menghasilkan bundle JavaScript Android dan metadata. |
| Hermes bytecode export standar | Terhambat lingkungan: Cloud aarch64, compiler hermesc yang tersedia berarsitektur x86-64. Tidak mengubah aplikasi ke engine lain untuk melewati kendala. |
| Snapshot sumber | 197 berkas di `legacy/` identik SHA-256 dengan sumber yang ditransfer dari Windows. |
| HTTP API preview / Metro / snapshot / JS asli | HTTP 200; semua referensi aset lokal halaman utama ditemukan. |
| API backend snapshot pada preview | HTTP 503 dengan `preview_backend_not_connected`, sesuai desain. Backend produksi tidak dijalankan otomatis. |
| Halaman HTTPS studio produksi | HTTP 200 setelah pengalihan cookie migrasi. Ini bukan pengujian login atau fitur provider. |
| APK / signing / instalasi Android | **Belum dilakukan; tidak ada APK aktual.** Build APK personal adalah aksi pemilik di Dashboard Manus. |

## Perbaikan sebelum hasil final

Versi dependensi SDK diselaraskan, generic props WebView diperbaiki, dan reset modal dibuat tanpa efek state berantai. Test backend snapshot dipisahkan dari suite aplikasi mobile karena memerlukan runtime Node/server dan dependensi SQLite tersendiri; test backend tersebut tidak diklaim lolos.

Peninjauan read-only menemukan jalur WebView yang bisa membuka skema di luar allowlist, timer palsu pada navigasi SPA, ekspor lewat anchor terlepas, serta pembacaan file besar sebelum pemeriksaan ukuran. Implementasi final mengarahkan semua URL ke callback kebijakan, memperhitungkan status loading/progress, mengaitkan click anchor programatis, menggunakan streaming terbatas/timeout, dan menambahkan token acak main-frame. Ekspor bersamaan ditolak dengan pesan eksplisit, bukan disimpan dalam antrean base64 tidak terbatas. Sambungan OAuth provider yang memerlukan sesi admin harus dimulai ulang seluruhnya dari browser dan dicatat dalam panduan.

## Yang belum dibuktikan

Tidak ada ponsel yang terhubung. Izin mikrofon, pemilih file, penyimpanan SAF, cookie login/lisensi, migrasi identitas perangkat, render WASM/ASR lokal, provider AI, worker MCP audio, dan GPU belum diuji langsung di Android. Terdapat batas ekspor satu-per-satu hingga 32 MB. Tidak ada publikasi backend atau aplikasi ke internet melalui Manus pada sesi ini.

Keberhasilan 20/20 pemeriksaan Expo dan bundling JS **tidak menjamin** build APK rilis bebas error. Jalankan Android APK (Personal Use) dari checkpoint terbaru di Dashboard, lalu periksa hasil build dan lakukan uji instalasi pada perangkat sebelum menyatakan APK siap instal.

## Penyimpanan sumber dan aset besar

Pengiriman checkpoint awal ditolak remote dengan pesan `pack member exceeds aggregate working-memory limit`; tidak ada perubahan yang diterima pada main saat itu. Sumber lokal tetap utuh. Enam jalur model/WASM besar memiliki empat konten unik; konten tersebut disimpan di penyimpanan tahan lama dan hash/ukuran/alamatnya dicatat dalam `legacy/large-assets.json`. Git menyimpan kode dan manifest aset, sedangkan ZIP proyek tetap memuat seluruh 197 file sumber asli, termasuk model/WASM besar. Server preview memakai file lokal bila ada, atau proxy streaming same-origin dari alamat aset tetap tanpa meneruskan cookie/kredensial. `scripts/restore-large-assets.py` dapat memulihkan file dengan verifikasi SHA-256 setelah clone/reset.

Arsip sumber privat asal transfer: `studio-bangalimin-source.zip`, 121359730 byte, SHA-256 `24ee9e023a2663fa1bb51fb432ee091d87348ce93a01725f9379c1aa4f3016b4`. Handoff ID `hnd_sNGYiKlouZXK4AG4Rk3VKhTu`, kedaluwarsa 6 Desember 2026 pukul 17:22:33 UTC. Penerimaan arsip di Cloud terverifikasi ukuran dan SHA-256; metadata ini bukan tautan penyimpanan atau kredensial.
