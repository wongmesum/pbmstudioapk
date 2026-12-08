# Kontrak sinkronisasi offline-first

Status dokumen: usulan untuk ditinjau. Dokumen ini tidak mengaktifkan endpoint, tidak mengubah database production, dan tidak mengubah perilaku aplikasi.

## Tujuan dan batasan

Aplikasi Android menyimpan draft dan metadata media secara lokal. Outbox hanya berisi operasi metadata. Sinkronisasi akun baru boleh diaktifkan setelah kontrak ini disetujui dan implementasi server diuji.

Bytes media tidak dikirim melalui endpoint operasi ini. Upload media memerlukan alur terpisah dengan URL upload sementara, batas ukuran, pemeriksaan tipe file, dan kebijakan retensi.

## Endpoint yang diusulkan

Gunakan satu endpoint tRPC terautentikasi di bawah router `sync`:

- `sync.push`: menerima batch operasi pending dan mengembalikan hasil per operasi.
- `sync.pull`: mengambil perubahan server sejak cursor terakhir perangkat.
- `sync.ack`: opsional jika server memakai pengiriman dan acknowledgement terpisah.

Implementasi awal dapat memakai `sync.push` dan `sync.pull` dalam satu versi kontrak. Versi endpoint harus dinaikkan ketika bentuk operasi atau aturan konflik berubah.

Semua procedure harus memakai `protectedProcedure`. Identitas pengguna diambil dari sesi server, bukan dari `userId` yang dikirim klien. Server harus menolak operasi yang mencoba mengakses entity milik pengguna lain.

## Bentuk operasi push

```json
{
  "deviceId": "device-local-id",
  "cursor": "opaque-server-cursor-or-null",
  "operations": [
    {
      "operationId": "draft.upsert-<unique-value>",
      "type": "draft.upsert",
      "entityId": "draft-local-id",
      "baseVersion": 3,
      "payload": {
        "title": "Judul",
        "body": "Isi draft",
        "updatedAt": "2026-12-08T00:00:00.000Z"
      },
      "createdAt": "2026-12-08T00:00:00.000Z"
    }
  ]
}
```

Jenis operasi yang direncanakan:

- `draft.upsert`
- `draft.delete`
- `media.register`
- `media.delete`

`entityId` harus stabil di perangkat dan unik dalam ruang pengguna. `operationId` harus unik per operasi dan dipertahankan ketika request diulang. Payload yang diterima server harus divalidasi dengan schema ketat; field tambahan tidak boleh diam-diam dipercaya.

Respons mengembalikan hasil untuk setiap operasi:

```json
{
  "accepted": ["operation-id"],
  "alreadyApplied": ["operation-id"],
  "conflicts": [
    {
      "operationId": "operation-id",
      "entityId": "draft-local-id",
      "serverVersion": 4,
      "serverSnapshot": {}
    }
  ],
  "rejected": [
    {
      "operationId": "operation-id",
      "code": "VALIDATION_ERROR"
    }
  ],
  "nextCursor": "opaque-server-cursor"
}
```

## Idempotensi dan urutan penerapan

Server menyimpan setiap `operationId` yang sudah diproses dalam ruang pengguna. Pengulangan request dengan payload yang sama mengembalikan `alreadyApplied` tanpa menulis perubahan kedua kali.

Jika `operationId` yang sama datang dengan payload berbeda, server menolak operasi sebagai `OPERATION_REUSE` dan mencatat kejadian untuk audit. Server menerapkan operasi dalam transaksi per batch atau per operasi dengan hasil yang konsisten; satu operasi gagal tidak boleh menghapus catatan operasi yang sudah berhasil.

Urutan utama ditentukan oleh versi entity dan `baseVersion`, bukan jam perangkat. `createdAt` hanya metadata audit karena jam perangkat dapat salah.

## Aturan konflik awal

Versi pertama memakai optimistic concurrency:

1. `baseVersion` sama dengan versi server: operasi dapat diterapkan.
2. `baseVersion` lebih lama dari versi server: server mengembalikan konflik dan snapshot server.
3. `baseVersion` tidak valid atau hilang pada operasi yang memerlukan versi: operasi ditolak.
4. Klien tidak boleh menimpa konflik secara otomatis.

UI dapat menawarkan pilihan mempertahankan salinan lokal sebagai draft baru atau menerima versi server. Aturan merge per-field ditunda sampai kebutuhan produk disepakati.

Delete adalah tombstone, bukan penghapusan langsung. Tombstone menyimpan `deletedAt` dan `version` agar perangkat yang lama tidak dapat menghidupkan kembali entity tanpa resolusi konflik. Retensi tombstone harus ditentukan sebelum `sync.pull` memakai cursor jangka panjang.

## Tabel server yang diusulkan

Nama tabel mengikuti konvensi Drizzle yang sudah dipakai proyek, tetapi belum boleh dibuat sebelum migration review:

- `offline_drafts`: `id`, `userId`, `entityId`, `title`, `body`, `version`, `deletedAt`, `createdAt`, `updatedAt` dengan unique `(userId, entityId)`.
- `offline_media`: `id`, `userId`, `entityId`, `name`, `mimeType`, `size`, `storageKey` nullable, `version`, `deletedAt`, `createdAt`, `updatedAt` dengan unique `(userId, entityId)`.
- `sync_operations`: `id`, `userId`, `operationId`, `deviceId`, `type`, `entityId`, `requestHash`, `result`, `createdAt` dengan unique `(userId, operationId)`.
- `sync_cursors`: `id`, `userId`, `deviceId`, `cursor`, `updatedAt` dengan unique `(userId, deviceId)` jika cursor disimpan server-side.

Foreign key, index, ukuran payload, dan retensi `sync_operations` harus ditinjau bersama konfigurasi database yang sebenarnya. Jangan menambahkan `userId` dari request body sebagai dasar otorisasi.

## Keamanan dan operasional

Batasi ukuran batch, ukuran setiap payload, jumlah request per perangkat, dan laju retry. Log hanya identifier teknis dan kode hasil; jangan log isi draft, cookie, token, atau bytes media.

Validasi MIME type dan ukuran media di endpoint upload terpisah. `storageKey` harus server-generated. URL upload harus berumur pendek dan terikat pada `userId`, `entityId`, ukuran, serta tipe yang diizinkan.

Tambahkan metrik untuk accepted, already-applied, conflict, rejected, dan retry. Sediakan correlation ID tanpa memasukkan data pribadi ke log.

## Kriteria penerimaan sebelum implementasi

- Kontrak payload dan response disetujui.
- Auth session dan ownership check diuji.
- Idempotensi diuji untuk retry dan payload berbeda dengan `operationId` sama.
- Konflik versi, tombstone, dan pemulihan delete diuji.
- Batas batch dan payload diuji.
- Migration diuji pada database non-production dan memiliki rencana rollback.
- Sync klien tetap disabled sampai endpoint production dan migration lulus pengujian.
