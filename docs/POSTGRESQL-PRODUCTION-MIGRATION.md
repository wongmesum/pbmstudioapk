# Menjalankan migrasi PostgreSQL production

Migrasi awal ini hanya cocok untuk database PostgreSQL baru atau database yang sudah disiapkan untuk cutover. Migrasi MySQL lama tidak dapat dijalankan langsung pada PostgreSQL. Jangan menjalankan langkah production dari laptop tanpa backup dan persetujuan perubahan.

## Prasyarat

Siapkan hal berikut sebelum maintenance window:

- PostgreSQL 14 atau lebih baru.
- `psql` dengan versi yang kompatibel.
- Backup yang sudah diuji untuk database target.
- `DATABASE_URL` production yang disimpan sebagai secret environment, bukan di file atau command history.
- Persetujuan untuk membuat tabel `users`, `offline_drafts`, `offline_media`, `sync_operations`, dan `sync_cursors`.
- Konfigurasi storage Forge untuk upload media.

Gunakan database staging lebih dulu. Jalankan [0000_initial_offline_sync.sql](../drizzle/migrations-postgresql/0000_initial_offline_sync.sql) pada staging kosong dan jalankan E2E dengan `TEST_DATABASE_URL`.

## Verifikasi target tanpa menampilkan secret

```bash
test -n "$DATABASE_URL" || { echo "DATABASE_URL belum diatur"; exit 1; }
case "$DATABASE_URL" in
  postgres://*|postgresql://*) echo "Target PostgreSQL terdeteksi" ;;
  *) echo "DATABASE_URL bukan PostgreSQL"; exit 1 ;;
esac
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc 'select current_database(), current_user, version();'
```

Periksa nama database dan user dari output. Jangan mencetak nilai `DATABASE_URL`.

## Backup dan dry review

Buat backup custom format sebelum perubahan:

```bash
pg_dump "$DATABASE_URL" --format=custom --file="backup-before-offline-sync-$(date +%Y%m%d%H%M%S).dump"
```

Tinjau SQL dan pastikan database target benar:

```bash
sed -n '1,260p' drizzle/migrations-postgresql/0000_initial_offline_sync.sql
```

## Menjalankan baseline pada database kosong

Jalankan dalam satu transaksi dari direktori repository:

```bash
psql "$DATABASE_URL" \
  -X \
  -v ON_ERROR_STOP=1 \
  --single-transaction \
  --file=drizzle/migrations-postgresql/0000_initial_offline_sync.sql
```

File ini bukan bagian dari journal MySQL lama. Setelah baseline disetujui, buat journal Drizzle PostgreSQL pada branch migrasi yang ditetapkan dan jangan mencampurnya dengan `drizzle/0000_elite_eternals.sql`.

## Verifikasi setelah migrasi

```bash
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 <<'SQL'
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('users', 'offline_drafts', 'offline_media', 'sync_operations', 'sync_cursors')
ORDER BY table_name;

SELECT indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('offline_drafts', 'offline_media', 'sync_operations', 'sync_cursors')
ORDER BY indexname;
SQL
```

Deploy server setelah schema tersedia. Set `DATABASE_URL`, `BUILT_IN_FORGE_API_URL`, dan `BUILT_IN_FORGE_API_KEY` melalui secret manager. Jalankan health check, login dengan akun test, lalu uji `sync.push`, `sync.pull`, presigned upload, dan verifikasi ukuran media.

## Rollback

Hentikan worker sync dan upload sebelum rollback. Simpan dump sebelum migrasi dan log hasil deployment. Karena tabel memiliki foreign key dan enum, rollback otomatis tidak disediakan oleh draft ini. Pulihkan database dari backup yang sudah diverifikasi atau gunakan migration rollback yang ditinjau khusus untuk data production.

Jangan menghapus tabel sync atau tombstone untuk memperbaiki konflik. Tombstone adalah data sinkronisasi dan harus dibersihkan hanya melalui kebijakan retensi yang disetujui.
