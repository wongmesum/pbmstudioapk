# Pengujian E2E PostgreSQL untuk sync

Test E2E ada di `tests/sync.e2e.test.ts`. Test hanya aktif jika `TEST_DATABASE_URL` diatur. Test tidak memakai `DATABASE_URL`, sehingga URL production tidak boleh diberikan ke test.

## Opsi Docker

Jika Docker tersedia, jalankan PostgreSQL disposable:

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

## Tanpa Docker: database PostgreSQL eksternal

Gunakan instance PostgreSQL testing terpisah yang kosong dan disposable. Instance ini dapat berada pada VPS, managed PostgreSQL, atau komputer lain, tetapi harus memakai database dan role khusus testing. Jangan gunakan database aplikasi, staging yang berisi data penting, atau production. Test menjalankan baseline SQL dan dapat membuat atau menghapus tabel sync.

Contoh ketika role dan database dibuat oleh administrator:

```bash
export TEST_DATABASE_URL='postgresql://bangalimin_test:PASSWORD@db-test.example.com:5432/bangalimin_sync_e2e?sslmode=require'
pnpm test -- tests/sync.e2e.test.ts
```

Contoh membuat database lokal dengan utilitas PostgreSQL:

```bash
createdb -h 127.0.0.1 -U bangalimin_test bangalimin_sync_e2e
TEST_DATABASE_URL='postgresql://bangalimin_test:PASSWORD@127.0.0.1:5432/bangalimin_sync_e2e' \
  pnpm test -- tests/sync.e2e.test.ts
dropdb -h 127.0.0.1 -U bangalimin_test bangalimin_sync_e2e
```

Syarat dan hygiene:

- Pastikan database kosong atau khusus untuk test sebelum mulai. Jangan berbagi database ini dengan developer atau job lain secara bersamaan.
- Simpan password melalui environment secret, `.pgpass` dengan permission yang benar, atau prompt PostgreSQL. Jangan menaruh password di repository, shell history, URL issue, log CI, atau output test.
- Ambil backup hanya bila kebijakan lingkungan mewajibkannya; simpan backup di lokasi aman dan hapus backup/database test setelah retensi selesai.
- Setelah test, hapus database disposable atau reset instance tersebut. Jika test terhenti sebelum cleanup, lakukan cleanup manual dan periksa tabel yang dibuat.
- Jangan pernah mengatur `TEST_DATABASE_URL` atau `DATABASE_URL` ke production. Periksa hostname dan nama database sebelum menjalankan command.

Untuk CI, gunakan secret atau environment job yang hanya berisi URL database testing, batasi network access ke job, lalu jalankan hanya file E2E:

```bash
TEST_DATABASE_URL="$TEST_DATABASE_URL" pnpm test -- tests/sync.e2e.test.ts
```

## Diagnostik

Jika test menampilkan skipped, `TEST_DATABASE_URL` belum tersedia. Jika muncul error `relation already exists`, gunakan database kosong atau hapus/reset database test. Jika test gagal pada koneksi, periksa port, user, database, TLS, dan aturan `pg_hba.conf` tanpa mencetak URL lengkap.

Test ini memvalidasi jalur database sync. Pengujian upload media memerlukan Forge storage yang dikonfigurasi pada environment test dan dapat ditambahkan sebagai tahap terpisah setelah endpoint storage test tersedia.
