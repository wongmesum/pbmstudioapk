# Pengujian E2E PostgreSQL untuk sync

Test E2E ada di `tests/sync.e2e.test.ts`. Test hanya aktif jika `TEST_DATABASE_URL` diatur. Test tidak memakai `DATABASE_URL`, sehingga URL production tidak boleh diberikan ke test.

## Opsi Docker

Pastikan Docker aktif, lalu jalankan PostgreSQL disposable:

```bash
docker run --name bangalimin-postgres-e2e \
  -e POSTGRES_USER=bangalimin_test \
  -e POSTGRES_PASSWORD=bangalimin_test \
  -e POSTGRES_DB=bangalimin_test \
  -p 55432:5432 \
  -d postgres:16
```

Tunggu database siap:

```bash
until docker exec bangalimin-postgres-e2e pg_isready \
  -U bangalimin_test -d bangalimin_test; do
  sleep 1
done
```

Jalankan test dengan URL container:

```bash
TEST_DATABASE_URL='postgresql://bangalimin_test:bangalimin_test@127.0.0.1:55432/bangalimin_test' \
  pnpm test -- tests/sync.e2e.test.ts
```

Test membuat baseline schema dari `drizzle/migrations-postgresql/0000_initial_offline_sync.sql`, memasukkan satu user test, menguji `sync.push`, `sync.pull`, dan pengulangan `operationId`. Data test dihapus pada akhir test.

Hapus container setelah selesai:

```bash
docker rm -f bangalimin-postgres-e2e
```

## Opsi database testing terpisah

Buat database PostgreSQL kosong khusus test, bukan database aplikasi production. Contoh dengan role yang sudah tersedia:

```bash
createdb -h 127.0.0.1 -U bangalimin_test bangalimin_sync_e2e
TEST_DATABASE_URL='postgresql://bangalimin_test:PASSWORD@127.0.0.1:5432/bangalimin_sync_e2e' \
  pnpm test -- tests/sync.e2e.test.ts
dropdb -h 127.0.0.1 -U bangalimin_test bangalimin_sync_e2e
```

Simpan password melalui environment secret atau prompt PostgreSQL. Jangan menaruh password di repository, shell history, log CI, atau output test.

Untuk CI, buat service PostgreSQL sementara pada job, set `TEST_DATABASE_URL` sebagai secret atau environment job, dan jalankan hanya file E2E. Jangan set `DATABASE_URL` production pada job test.

## Diagnostik

Jika test menampilkan satu skipped, `TEST_DATABASE_URL` belum tersedia. Jika muncul error `relation already exists`, gunakan database kosong atau hapus container lalu buat ulang. Jika test gagal pada koneksi, periksa port, user, database, dan aturan `pg_hba.conf` tanpa mencetak URL lengkap.

Test ini memvalidasi jalur database sync. Pengujian upload media memerlukan Forge storage yang dikonfigurasi pada environment test dan dapat ditambahkan sebagai tahap terpisah setelah endpoint storage test tersedia.
