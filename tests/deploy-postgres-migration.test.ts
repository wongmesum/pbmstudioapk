import { chmod, mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const script = join(root, "scripts/deploy-postgres-migration.sh");

async function runMigration(env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn("bash", [script], { cwd: root, env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function fakePostgresTools() {
  const dir = await mkdtemp(join(tmpdir(), "bangalimin-migration-test-"));
  const log = join(dir, "calls.log");
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "psql"), `#!/usr/bin/env bash\nprintf 'psql %s\\n' "$*" >> "${log}"\nprintf 'testdb / testuser / PostgreSQL target verified\\n'\n`);
  await writeFile(join(bin, "pg_dump"), `#!/usr/bin/env bash\nprintf 'pg_dump %s\\n' "$*" >> "${log}"\nexit 99\n`);
  await chmod(join(bin, "psql"), 0o755);
  await chmod(join(bin, "pg_dump"), 0o755);
  return { bin, log };
}

describe("deploy-postgres-migration dry-run", () => {
  it("verifies the target without running SQL or creating a backup", async () => {
    const tools = await fakePostgresTools();
    const result = await runMigration({
      PATH: `${tools.bin}:${process.env.PATH ?? ""}`,
      DATABASE_URL: "postgresql://test.invalid/testdb",
      BACKUP_DIR: join(tools.bin, "backups"),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("DRY RUN");
    expect(result.stdout).not.toContain("Applying migration");
    const calls = await readFile(tools.log, "utf8");
    expect(calls).toContain("psql");
    expect(calls).not.toContain("pg_dump");
  });

  it("refuses APPLY=1 without the exact production confirmation", async () => {
    const tools = await fakePostgresTools();
    const result = await runMigration({
      PATH: `${tools.bin}:${process.env.PATH ?? ""}`,
      DATABASE_URL: "postgresql://test.invalid/testdb",
      APPLY: "1",
      BACKUP_DIR: join(tools.bin, "backups"),
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("CONFIRM_PRODUCTION_MIGRATION=YES");
    const calls = await readFile(tools.log, "utf8").catch(() => "");
    expect(calls).not.toContain("pg_dump");
  });
});
