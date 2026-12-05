# Studio Bangalimin

Snapshot aplikasi yang berjalan di Studio Bangalimin, mencakup layanan backend, gateway, aset situs, integrasi MCP, dan render GPU beta.

Direktori `site/` berisi keluaran situs yang sudah dibangun. Kode sumber antarmuka asli yang belum dibundel tidak tersedia dalam paket VPS ini, sehingga snapshot ini bukan proyek sumber React yang dapat dibangun ulang dari awal.

- `backend/`: layanan aplikasi dan integrasi.
- `backend/gpu-beta/`: layanan render GPU untuk pengujian terbatas.
- `mcp-audio-worker/`: layanan pemrosesan audio lokal yang diperlukan fitur audio MCP.
- `site/`: halaman, bundel antarmuka, model, dan aset yang digunakan situs.
- `serve.mjs`: gateway untuk menyajikan situs dan meneruskan permintaan API.

Node.js 22 diperlukan. Dependensi backend untuk metadata dapat dipasang dengan `npm ci --prefix backend/metadata-deps`. Untuk menjalankan layanan diperlukan konfigurasi lingkungan dan data baru; kredensial, lisensi, akun pengguna, media pengguna, dan konfigurasi rahasia tidak disertakan di repository.

Render GPU dan integrasi penyedia eksternal membutuhkan konfigurasi akun masing-masing. Sebelum memasang di server lain, tinjau pengaturan domain, penyimpanan, autentikasi, dan proxy sesuai lingkungan tujuan.

## Pemulihan dan pengujian

Jalankan backend dan gateway sebagai dua proses Node.js. Tetapkan `BPM_ADMIN_USER`, `BPM_ADMIN_PASS` yang kuat, `BPM_DATA` pada direktori privat, `BPM_PORT` (default 8791), dan `BPM_FRONT_PORT` (default 8080). Sajikan melalui HTTPS dengan proxy yang sesuai. Konfigurasi awal dalam kode tidak boleh dipakai untuk akses publik.

Fitur audio MCP juga memerlukan worker terisolasi. Contoh untuk lingkungan Linux dengan Docker:

```sh
docker build -t studio-mcp-audio:local ./mcp-audio-worker
install -d -m 700 -o 1000 -g 1000 /var/lib/studio-bangalimin/mcp-audio
docker run -d --name studio-mcp-audio --restart unless-stopped \
  --network none --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --cap-drop ALL --security-opt no-new-privileges --memory 512m --cpus 1 --pids-limit 32 \
  -v /var/lib/studio-bangalimin/mcp-audio:/run/mcp:rw studio-mcp-audio:local
```

Backend harus dapat mengakses socket yang sama di `MCP_AUDIO_SOCKET`, misalnya `/var/lib/studio-bangalimin/mcp-audio/audio.sock`. Saat backend berjalan di container, pasang direktori yang sama pada kedua container dan atur path socket di dalam container backend.

Untuk memeriksa worker, jalankan `test-worker.mjs` dengan Node.js dan isi `MCP_TEST_SOCKET` serta `MCP_TEST_AUDIO` dengan path socket dan WAV uji berdurasi minimal satu detik. Tes ini menggunakan berkas uji, bukan kredensial atau media pengguna.

Salinan Git tidak memuat database lisensi, sesi, kunci penyedia, atau koneksi Higgsfield. Pulihkan data tersebut hanya dari cadangan privat yang tepercaya, lalu periksa izin file dan konfigurasi. Sejumlah alamat dan asal API dalam versi ini masih mengacu pada `studio.bangalimin.com`; pemasangan pada domain lain memerlukan penyesuaian dan uji ulang integrasi MCP serta GPU.

