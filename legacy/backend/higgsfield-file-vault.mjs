import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

// Linux server storage: protect both the key and encrypted credential record.
// Backups must preserve the key separately and exclude both files from web roots.
export async function createFileVault(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const keyPath = path.join(directory, 'higgsfield-admin.key');
  const dataPath = path.join(directory, 'higgsfield-admin.enc');
  const exists = async file => { try { await fs.access(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
  if (await exists(dataPath) && !(await exists(keyPath))) throw new Error('Encryption key missing for existing connection');
  let key;
  try {
    const handle = await fs.open(keyPath, 'wx', 0o600);
    try { key = randomBytes(32); await handle.writeFile(key); await handle.sync(); } finally { await handle.close(); }
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    key = await fs.readFile(keyPath);
  }
  if (key.length !== 32) throw new Error('Invalid Higgsfield encryption key');
  return {
    key,
    async save(data) {
      if (typeof data !== 'string' || data.length > 65536) throw new TypeError('Invalid encrypted record');
      const tmp = path.join(directory, `.higgsfield-${randomBytes(12).toString('hex')}.tmp`);
      try {
        const f = await fs.open(tmp, 'wx', 0o600);
        try { await f.writeFile(data, 'utf8'); await f.sync(); } finally { await f.close(); }
        await fs.rename(tmp, dataPath);
      } finally { await fs.unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    },
    async load() { try { return await fs.readFile(dataPath, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } },
    async remove() { try { await fs.unlink(dataPath); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  };
}
