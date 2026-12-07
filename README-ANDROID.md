# Studio Bangalimin Android

Proyek Android ini memakai Expo / React Native dan WebView untuk mempertahankan aplikasi Studio Bangalimin yang sudah ada. Identitas paket: `space.manus.bangalimin.t115241805590890`. Kode dan snapshot situs asli disimpan di proyek Manus-managed.

## Status APK

**Belum ada APK yang dihasilkan atau ditandatangani.** Pada jalur Manus-managed, build rilis Android dilakukan oleh pemilik melalui Dashboard Manus, bukan terminal sesi Cloud. Kode yang lolos pemeriksaan bukan bukti APK berhasil dibuild atau berjalan di ponsel.

Di Dashboard proyek **Studio Bangalimin Android**, buka bagian build aplikasi, pilih **Android APK (Personal Use)**, hubungkan akun Expo jika diminta melalui form Dashboard, lalu jalankan build dari checkpoint terbaru. Jangan mengirim token Expo melalui chat. Setelah build berhasil, unduh `.apk` dari hasil build. Untuk Google Play gunakan AAB, bukan APK personal.

Untuk instalasi, pindahkan APK ke ponsel Android, buka berkasnya, izinkan pemasangan dari sumber tersebut jika Android meminta, lalu pilih Instal. Periksa identitas aplikasi. Jika memperbarui aplikasi sebelumnya, tanda tangan harus sama; jangan menghapus aplikasi lama hanya untuk melewati konflik tanpa mencadangkan data terlebih dahulu.

## Perilaku aplikasi

Aplikasi native membuka `https://studio.bangalimin.com/bangalimin/`. Tombol **Atur** memungkinkan alamat deployment HTTPS lain. Koneksi tidak menerima HTTP, kredensial di URL, query, atau fragmen. Cookie login/lisensi tetap dikelola situs di WebView dan tidak digantikan dengan akun contoh. Tidak ada lisensi, sandi admin, database pengguna, atau kunci provider yang disisipkan ke bundle aplikasi baru.

Tombol kembali Android dan tombol **Kembali** mengikuti riwayat halaman. Tautan di luar origin studio dibuka lewat aplikasi sistem, bukan diberi akses ke bridge penyimpanan. Tombol **Browser** membuka halaman awal studio di browser; sesi browser dan WebView bisa berbeda sehingga login ulang mungkin diperlukan.

Aktivasi lisensi atau identitas perangkat dapat diminta ulang pada WebView baru. Sambungan OAuth provider eksternal, termasuk hubungkan/reconnect Higgsfield, adalah **browser-only**: buka halaman admin di browser, login, lalu mulai ulang seluruh alur sambungan dari browser itu. Memindahkan alur yang sudah dimulai di WebView ke browser tidak membawa sesi admin. Sambungan provider yang sudah tersimpan di server tetap dipakai oleh backend.

Unggahan memakai input berkas situs dan pemilih Android bawaan WebView. Saat fitur rekam memerlukan mikrofon, WebView meminta izin Android; penolakan izin tidak dilewati. Kamera tidak diaktifkan karena bukan kebutuhan konversi ini. Beberapa input dengan atribut capture mungkin perlu memilih berkas yang sudah ada.

Ekspor melalui tautan `download`, blob, dan data URL dijembatani ke pemilih folder Android. Pilih folder yang diizinkan Android. Jembatan ekspor membaca respons secara bertahap sampai **32 MB**, membatalkan respons yang lebih besar, dan membatasi pengambilan berkas sampai 45 detik. Ekspor dilakukan **satu per satu**; ekspor massal tidak didukung dan berkas berikutnya ditolak dengan pemberitahuan agar diekspor ulang. Untuk ekspor besar gunakan browser. WebView harus mendukung Fetch response streams; jika tidak, aplikasi meminta pembaruan Android System WebView atau penggunaan browser. Tautan langsung dengan header attachment juga dapat memakai downloader Android bawaan; kompatibilitas tetap perlu diuji pada perangkat.

## Snapshot dan backend

`legacy/` berisi salinan snapshot asli: situs, bundel, model, backend, gateway, dan worker audio. Situs dalam snapshot adalah keluaran build; kode React sebelum bundling tidak disertakan dalam sumber awal. Preview web menampilkan snapshot tersebut melalui API preview; endpoint backend snapshot mengembalikan pesan kebutuhan backend produksi, bukan data palsu.

ZIP proyek memuat semua model/WASM asli. Karena batas Git pada aset besar, checkpoint menyimpan manifest `legacy/large-assets.json` dan URL penyimpanan tahan lama untuk enam jalur aset besar, bukan byte aset tersebut di Git. Server preview memakai file lokal atau mengambilnya melalui proxy streaming same-origin bila belum tersedia. Untuk memulihkan file setelah clone/reset Cloud, jalankan `python3 scripts/restore-large-assets.py`; skrip memeriksa ukuran/SHA-256 dan tidak menimpa file yang berbeda.

Endpoint `song-download` tidak lagi mengambil URL arbitrary. Endpoint memerlukan akses trial/lisensi yang lolos gate server, `BPM_SONG_DOWNLOAD_HOSTS` berisi hostname HTTPS exact (dipisahkan koma), DNS hanya boleh mengarah ke IP publik, redirect ditolak, dan respons audio/video dibatasi timeout serta ukuran. Jika allowlist kosong, endpoint sengaja mengembalikan `503`. Konfigurasi CDN media produksi dan satu uji media yang sah masih harus dilakukan oleh operator; test mock lokal bukan bukti provider produksi.

APK merupakan aplikasi studio **online**, bukan port backend Node.js atau worker GPU ke Android. Login/lisensi, provider AI, MCP audio, dan render GPU memerlukan server asli serta konfigurasi provider yang valid. Backend asli tidak dipublikasikan atau diaktifkan otomatis di Cloud. Fitur render/ASR lokal bergantung pada kemampuan WebView, WASM, dan RAM ponsel; ketersediaan halaman bukan jaminan setiap fitur desktop kompatibel dengan Android.

## Struktur dan pengembangan

`app/` berisi navigasi Expo. `components/studio/` berisi shell native, panel server, dan preview web. `lib/studio-*` berisi validasi keamanan, bridge ekspor, serta penyimpanan Android. `server/studio-preview.ts` menyajikan snapshot tanpa mengubah server/OAuth starter. `assets/images/` memuat ikon yang berasal dari favicon asli.

Pulihkan dependensi dengan versi pnpm yang tercatat di `package.json` dan lockfile (`pnpm install --frozen-lockfile`). Pemeriksaan: `pnpm check`, `pnpm test`, `pnpm lint`, `npx expo install --check`, dan `npx expo-doctor`. Layanan preview terkelola memakai Metro 8081 dan API 3000. Build APK rilis tetap melalui Dashboard Manus.

Untuk meregenerasi paket Android dari checkpoint yang bersih, jalankan `scripts/regenerate-android-package.sh`. Skrip menolak working tree kotor, menyalin source utama, memulihkan dan memverifikasi aset besar, menjalankan Expo prebuild pada salinan, membandingkan file provenance penting, menulis manifest hash, dan membuat ZIP. Skrip tidak menjalankan Gradle/Dashboard dan tidak menghasilkan APK.

Paket unduhan juga menyertakan folder `android/` yang digenerasikan melalui Expo prebuild pada salinan terpisah, tanpa mengubah proyek terkelola. Folder tersebut berisi sumber Gradle, manifest, dan activity Android; **bukan APK** dan belum dikompilasi dengan Gradle. Android SDK diperlukan jika mengembangkan sumber native secara mandiri. Kode terkelola di Dashboard tetap merupakan sumber utama untuk build Manus.

## Batasan verifikasi

Pemeriksaan TypeScript, unit test, kompatibilitas Expo, bundling JavaScript, dan HTTP preview dapat dilakukan pada sesi ini. Tidak ada ponsel Android yang terhubung; instalasi APK, izin mikrofon aktual, pemilih berkas, penyimpanan ke folder, sesi lisensi, dan semua fitur provider belum diverifikasi pada perangkat. File laporan pemeriksaan akan menyatakan hasil aktual, termasuk kendala yang tersisa. Permintaan 'tanpa error' tidak dapat dijamin sebelum build rilis dan pengujian perangkat selesai.
