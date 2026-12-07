# Laporan Audit Android Studio Bangalimin

Tanggal pemeriksaan: 7 Desember 2026  
Checkpoint sumber final: `4e0d99813c7776cbe33bb2e793cc1358053366f5`  
Package Android: `space.manus.bangalimin.t115241805590890`

## Kesimpulan

Source utama, konfigurasi Expo, snapshot legacy, backend, native bridge, dan proses regenerasi Android telah diaudit dan diperbaiki pada jalur yang dapat dibuktikan di sesi ini. Temuan P0 pada endpoint `song-download` telah ditutup di source: jalur arbitrary-fetch dihapus, akses server-side diwajibkan, hostname harus exact dan HTTPS, DNS dipin ke alamat IPv4 publik, redirect ditolak, MIME/ukuran/timeout dibatasi, dan allowlist kosong fail-closed.

P1 pada song/provider path juga memiliki bukti test: principal provider, idempotency, retry, callback task binding, status `unknown`, private-DNS rejection, route provider Kie/SunoAPI, serta alias gateway diuji dengan mock. P1 yang masih terbuka adalah validasi integrasi production dan kebijakan kuota/identitas pada deployment nyata; test lokal tidak membuktikan deployment provider, akun berbayar, atau database production.

Jika empat tahap diberi bobot sama, progres deliverable adalah **75%**: Tahap 1 audit dan hardening source selesai, Tahap 2 pemeriksaan/paket source selesai, Tahap 3 regenerasi Android source/ZIP selesai, sedangkan Tahap 4 APK Dashboard, signing, instalasi, dan uji perangkat belum dilakukan. Status rilis bukan “siap instal”; status yang benar adalah **source Android siap diserahkan ke build Dashboard, APK belum tersedia**.

## Temuan prioritas

### P0 — arbitrary URL pada song-download — ditutup di source

Sebelumnya `legacy/backend/server.mjs` menerima query `url` dan langsung melakukan `fetch` ke URL pengguna. Secure provider proxy yang sudah ada tidak otomatis melindungi endpoint ini karena keduanya adalah route berbeda.

Perbaikan final:

- Handler baru berada di `legacy/backend/song-download-proxy.mjs`.
- Route `legacy/backend/server.mjs` mengikat endpoint melalui `gate(...)`, sehingga trial/lisensi harus lolos pemeriksaan server-side.
- `BPM_SONG_DOWNLOAD_HOSTS` wajib berisi hostname exact; wildcard, hostname kosong, HTTP, port, userinfo, hash, dan host lain ditolak.
- DNS hanya menerima IPv4 publik; loopback, private, link-local, reserved, multicast, dan metadata-network address ditolak.
- Transport memakai alamat DNS yang sudah dipin; redirect upstream ditolak tanpa diikuti.
- Timeout default 45 detik, batas default 50 MiB, pemeriksaan `Content-Length`, pemeriksaan MIME audio/video atau octet-stream, dan streaming cutoff diterapkan.
- Rate limit download adalah 30 request per 60 detik per identitas akses lokal. Allowlist kosong mengembalikan `503`, bukan membuka fallback.
- Test mock mencakup URL sah, HTTP/host/payload target tidak sah, DNS privat, redirect, HTML, respons oversized, dan allowlist kosong.

Bukti: `node --test legacy/tests/song-security/song-download-proxy.test.mjs` lulus **4/4**. Jangan menganggap ini sebagai uji CDN/provider production. Operator tetap harus mengisi hostname media resmi pada `BPM_SONG_DOWNLOAD_HOSTS` dan menjalankan satu uji media sah.

### P1 — provider proxy dan Song Maker — source contract lulus, production belum diverifikasi

`legacy/backend/secure-song-proxy.mjs` membatasi provider ke route exact pada `api.kie.ai` dan `api.sunoapi.org`, HTTPS, DNS publik, request/response limit, timeout, callback token, rate limit, SQLite idempotency, dan state `uncertain`. `legacy/backend/song-service.mjs` memisahkan provider Kie/SunoAPI, memvalidasi cover same-origin, menyimpan owner, dan tidak mengirim ulang operasi yang hasil upstream-nya belum pasti.

Test legacy Node terpisah lulus **45/45**. Cakupannya termasuk concurrent duplicate, explicit idempotency key, retry replay, unknown outcome setelah restart, private DNS, oversized body/response, callback task binding, provider endpoint generation, cover, route provider, serta empat test baru untuk download proxy.

Batas yang masih terbuka:

- Belum ada request ke provider berbayar atau akun production.
- Belum ada canary deployment dengan environment `BPM_SONG_DOWNLOAD_HOSTS`.
- Kebijakan trial `exportCounts` masih berada pada model identitas legacy berbasis device identifiers; deployment production perlu memastikan principal trial dan consume tidak dapat dipindahkan antar-alias perangkat.
- `sharedAllowance` memberi quota server-side untuk jalur AI shared, tetapi hasil production, persistence multi-instance, dan atomicity lintas process belum diuji pada deployment sebenarnya.

### P1 — routing dan alias gateway

`legacy/serve.mjs` menangani `/`, `/bangpay`, `/bangalimin`, trailing slash, migrasi cookie, redirect alias `/bangpay/...` ke `/bangalimin/...`, backend prefix, SPA fallback, dan direct-load path. `legacy/backend/song-http.mjs` memakai prefix `/bangalimin/api/mcp/...`; `song-service.mjs` memakai endpoint exact Kie/SunoAPI dan callback `/bangalimin/api/public/song-callback`.

Bukti ini bersifat structural dan mock-test. Direct load/refresh pada APK, cookie login, OAuth browser handoff, dan reverse proxy production masih harus diuji pada perangkat dan deployment HTTPS yang sebenarnya.

## Pemeriksaan otomatis yang dijalankan

- `pnpm install --frozen-lockfile`: berhasil; lockfile tidak berubah.
- `pnpm check`: berhasil.
- `pnpm test`: **42 passed, 1 skipped** (`auth.logout` starter integration skipped).
- `pnpm lint`: berhasil; hanya warning tooling `MODULE_TYPELESS_PACKAGE_JSON`.
- `pnpm build`: berhasil menghasilkan `dist/index.js`.
- `npx expo install --check`: `Dependencies are up to date`.
- `npx expo-doctor`: **20/20 checks passed**.
- Syntax check seluruh `legacy/backend`, `legacy/tests`, dan `scripts`: berhasil.
- `git diff --check`: berhasil.
- API managed port 3000: health response berhasil.
- Metro managed port 8081: HTTP 200 dan bundling web berhasil.
- Request preview ke backend snapshot tanpa konfigurasi legacy production mengembalikan `503` sesuai desain preview; ini bukan bukti backend production mati.
- Test legacy Node: **45 passed, 0 failed, 0 skipped**.

## Provenance dan paket Android

Source utama tetap `/home/ubuntu/bangalimin` dan branch `main` bersih serta sama dengan `origin/main` pada checkpoint final. Script baru `scripts/regenerate-android-package.sh` melakukan hal berikut:

1. Menolak working tree Git yang tidak bersih.
2. Menyalin source ke folder staging terpisah tanpa `.git`, `node_modules`, cache, `.env`, atau `dist`.
3. Menjalankan `scripts/restore-large-assets.py` dan memeriksa ukuran/SHA-256 keenam jalur aset besar.
4. Menjalankan `expo prebuild --platform android --no-install` pada staging, bukan mengubah source managed.
5. Membandingkan lockfile, konfigurasi, bridge, shell, dan backend terhadap source. Perubahan `scripts.android`/`scripts.ios` yang memang dinormalisasi Expo adalah satu-satunya pengecualian.
6. Menulis `build-manifest.json`, handoff Dashboard, ZIP, dan file SHA-256.
7. Menyatakan secara eksplisit bahwa APK tidak dibuild, tidak ditandatangani, tidak diinstal, dan tidak diuji perangkat.

Artefak final:

- Source staging dan generated Android: `/home/ubuntu/studio-bangalimin-android-4e0d99813c77/source`
- ZIP: `/home/ubuntu/studio-bangalimin-android-4e0d99813c77/android-source-4e0d99813c77.zip`
- Hash file: `/home/ubuntu/studio-bangalimin-android-4e0d99813c77/android-source-4e0d99813c77.zip.sha256`
- SHA-256 ZIP: `68b7e985df52497df9d7346a32592dfd1084a1a664b4d4b5ba33b06f603be595`
- Manifest: `/home/ubuntu/studio-bangalimin-android-4e0d99813c77/build-manifest.json`
- Ukuran ZIP: sekitar 119 MB.

## Status APK dan Tahap 4

Belum ada file `.apk`. Build final harus dilakukan dari Dashboard Manus pada checkpoint `4e0d99813c7776cbe33bb2e793cc1358053366f5`, pilih **Android APK (Personal Use)**. Jangan memasukkan Expo token atau provider key ke chat atau repository. Setelah Dashboard menghasilkan APK, catat versi, waktu build, SHA-256 APK, dan URL server HTTPS yang dipakai.

Sebelum menyebut APK siap instal, lakukan minimal:

- cold start, direct URL `/bangalimin/`, trailing slash, refresh, back/forward;
- login/lisensi, cookie, aktivasi ulang, logout, dan OAuth yang dimulai dari browser eksternal;
- mikrofon allow/deny/revoke dan input file single/multiple/cancel;
- playback gesture, WebCodecs/WASM/fallback, render lokal, RAM, dan Android System WebView;
- SAF save sukses/cancel/write failure/disk penuh, nama/MIME, attachment, dan file tepat di bawah/di atas 32 MiB;
- timeout 45 detik, jaringan lambat, batch/export satu-per-satu, dan authenticated attachment;
- validasi mandiri bahwa file ada, ukuran masuk akal, MIME/ekstensi benar, dan audio/video dapat diputar.

## Daftar fitur P2 yang harus dibatasi pada Android

### 1. Songmaker — `retain with limitation`

UI tetap boleh ditampilkan, tetapi tombol **Buat lagu** harus disabled sampai lisensi aktif dan provider key milik pengguna terhubung. Tampilkan label: “Memerlukan lisensi dan API key provider; status provider belum diverifikasi di Android.” Jangan retry otomatis ketika status `tidak_diketahui`; arahkan pengguna ke riwayat.

Re-enable penuh setelah provider Kie/SunoAPI production diuji, callback/polling sukses, hasil audio dan cover tersimpan, serta retry/unknown diuji pada perangkat.

### 2. AI Bangalimin image/video — `label belum tersedia` bila key tidak ada, `retain with limitation` bila key ada

Jangan menampilkan seolah-olah generator shared selalu aktif. Jika Gemini shared tidak dikonfigurasi atau key personal kosong, tombol generate disabled dengan pesan “AI shared belum tersedia; tambahkan API key yang sah.” Untuk Android, hasil besar harus memakai export bridge dan diberi peringatan batas 32 MiB/45 detik; image/video yang melewati batas diarahkan ke browser.

Re-enable penuh setelah key, quota, polling video, MIME, memory, dan penyimpanan hasil diuji pada perangkat.

### 3. Studio Audio — `retain with limitation`

Editor lokal boleh dibuka, tetapi labelkan “Membutuhkan Web Audio/WASM dan RAM perangkat; export besar gunakan browser.” Disable operasi yang membutuhkan buffer di atas batas memori yang terukur, jangan membentuk base64 besar tanpa cutoff, dan tampilkan error yang dapat dipulihkan.

Re-enable penuh setelah playback, seek, codec, export, memory pressure, dan file hasil diuji pada beberapa Android WebView.

### 4. Voice Over — `retain with limitation`; voice clone — `disable`

TTS/ASR dengan provider key valid dapat tetap ditawarkan. Fitur voice clone harus disabled dan diberi label “Voice clone belum tersedia pada provider yang terpasang”; backend saat ini memang mengembalikan status belum tersedia untuk mode clone. Batasi hasil dan ekspor mengikuti bridge Android.

Re-enable clone setelah provider, consent flow, upload audio, MIME, retention, dan uji perangkat tersedia.

### 5. Murotal — `retain with limitation`

Editor dapat dibuka sebagai fitur lokal, tetapi labelkan ketergantungan pada model ONNX/WASM, RAM, dan aset besar. Jika aset model belum terpulihkan atau WebView tidak mendukung fitur, tampilkan “Model lokal belum tersedia; gunakan browser” dan jangan membuat halaman kosong atau crash.

Re-enable penuh setelah keenam aset tervalidasi pada build runtime, transkripsi/render, Arabic font, playback, dan export diuji pada perangkat.

### 6. Metadata — `retain with limitation`

Metadata lokal dapat dipakai pada file yang bisa dibaca browser. Batch besar dan export massal harus disabled di Android atau diproses satu-per-satu dengan indikator progress. Jangan menampilkan “tersimpan” sebelum SAF mengonfirmasi write.

Re-enable batch setelah pengujian ukuran file, tag preservation, MIME, cancel, disk penuh, dan multi-file selesai.

### 7. Album — `disable` pada Android untuk export massal

Menu boleh terlihat sebagai roadmap, tetapi tombol export harus disabled dengan label “Album export massal belum tersedia di Android; gunakan browser/desktop.” Alasannya adalah kombinasi hingga 50 lagu/50 visual, loop, buffer besar, dan batas bridge 32 MiB. Jangan memulai pekerjaan parsial lalu mengklaim berhasil.

Re-enable setelah worker/render strategy Android, batas memory, background behavior, dan output besar memiliki implementasi serta test perangkat.

### 8. Smart YouTube — `retain with limitation`

Pertahankan hanya analisis data publik channel/video. Tampilkan “Memerlukan YouTube Data API key; subscriber hidden, watch time, dan status monetisasi tidak tersedia melalui API publik.” Jangan mengklaim jam tonton atau status monetisasi.

Re-enable penuh setelah key admin, quota, URL channel validation, error quota, dan hasil statistik diuji production-safe.

### 9. Suno Downloader — `retain with limitation`; generic song-download — `label belum tersedia` sampai allowlist terisi

Suno public media route yang memakai UUID dan hostname tetap dapat ditampilkan dengan label “Hanya lagu publik yang masih menyediakan media; video/audio dapat tidak tersedia.” Endpoint generic `song-download` harus menampilkan “Unduhan media belum tersedia pada server ini” bila `BPM_SONG_DOWNLOAD_HOSTS` kosong; jangan mengaktifkan arbitrary URL.

Re-enable generic download hanya setelah hostname CDN resmi exact dikonfigurasi, DNS publik lulus, satu media pendek milik pengguna diuji, dan status/MIME/byte/filename dicatat.

### 10. Video Editor — `retain with limitation`

Editor lokal dapat dibuka, tetapi disable export yang diperkirakan melewati 32 MiB atau 45 detik fetch. Tampilkan rekomendasi browser untuk project panjang, banyak layer, atau WASM/codec yang tidak tersedia. Object URL harus dibersihkan dan hasil tidak boleh dianggap tersimpan sebelum SAF acknowledgment.

Re-enable penuh setelah render 16:9/9:16, audio, subtitle, codec, memory, timeout, dan export boundary diuji pada perangkat.

### 11. Admin/Auth — `label belum tersedia` untuk admin di WebView, `retain with limitation` untuk login studio

Login/lisensi studio tetap dapat digunakan melalui WebView dan cookie situs. Alur admin/provider OAuth/Higgsfield harus diberi label “Buka di browser eksternal”; jangan memindahkan state login dari WebView ke browser dan menganggap sesi sama. Jangan menanam admin password atau provider key di APK.

Re-enable alur admin native hanya setelah sesi browser/WebView, redirect URI, cookie, revoke, dan logout diuji sesuai deployment sebenarnya.

### 12. GPU/MCP — `disable` pada Android native

Render GPU, rental GPU, socket MCP audio, dan worker server tidak boleh dijanjikan sebagai kemampuan offline APK. Menu sebaiknya disabled atau diberi label “Memerlukan backend/GPU/MCP server; tidak berjalan lokal di Android.” Jika server tersedia, tampilkan status koneksi dan jangan menyamakan halaman yang terbuka dengan job yang berhasil.

Re-enable hanya setelah backend production, authentication, quota, private output transfer, dan satu job terotorisasi diuji.

### 13. Android storage/export — `retain with limitation`

SAF tetap menjadi jalur resmi, tetapi UI wajib menyatakan export satu-per-satu, cutoff 32 MiB, timeout 45 detik, dan fallback browser untuk hasil besar. Cancel, permission revoke, write failure, disk penuh, dan Fetch stream unsupported harus menghasilkan pesan jelas, bukan sukses palsu.

Re-enable tanpa label batas hanya setelah APK aktual terinstal dan seluruh acceptance test Tahap 4 lulus pada emulator serta minimal satu perangkat fisik.

## Urutan tindak lanjut

1. Isi `BPM_SONG_DOWNLOAD_HOSTS` dengan hostname media CDN exact yang benar dan jalankan satu canary media yang sah.
2. Pastikan quota trial/consume pada deployment production memakai principal server-side yang tidak dapat diganti hanya dengan alias device.
3. Jalankan build **Android APK (Personal Use)** pada Dashboard dari checkpoint final.
4. Catat APK SHA-256 dan lakukan acceptance test emulator/perangkat.
5. Terapkan disable/label P2 di UI sesuai daftar di atas sebelum publikasi luas.
6. Hanya setelah APK, server, provider, dan perangkat lulus bersama, ubah status dari “belum diverifikasi” menjadi “siap untuk kombinasi environment tersebut”.
