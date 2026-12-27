import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

let key: Buffer | null = null;

export async function loadTokenKey(dataDir: string): Promise<void> {
  const file = path.join(dataDir, 'token.key');
  try {
    const saved = (await fs.readFile(file, 'utf8')).trim();
    if (/^[0-9a-f]{64}$/.test(saved)) {
      key = Buffer.from(saved, 'hex');
      return;
    }
  } catch {
    // 还没有密钥时新建
  }
  const created = randomBytes(32);
  await fs.writeFile(file, created.toString('hex'), { mode: 0o600 });
  key = created;
}

function currentKey(): Buffer {
  if (!key) throw new Error('Token 加密密钥还没有准备好');
  return key;
}

export function fingerprintToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function encryptToken(token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', currentKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function decryptToken(payload: string): string {
  const raw = Buffer.from(payload, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const encrypted = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', currentKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
