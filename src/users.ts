import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface UserRecord {
  id: string;
  name: string;
  profile: string;
  apiKeyHash: string;
  apiKeyPrefix: string;
  disabled: boolean;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  name: string;
  profile: string;
  apiKeyPrefix: string;
  disabled: boolean;
  createdAt: string;
}

function hashKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function createApiKey(): string {
  return `dsk_${randomBytes(24).toString('hex')}`;
}

export function publicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    name: user.name,
    profile: user.profile,
    apiKeyPrefix: user.apiKeyPrefix,
    disabled: user.disabled,
    createdAt: user.createdAt,
  };
}

export class UserStore {
  private users = new Map<string, UserRecord>();
  private file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'users.json');
  }

  async load(): Promise<void> {
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8')) as UserRecord[];
      for (const user of saved) this.users.set(user.id, user);
    } catch {
      // 首次启动还没有用户
    }
  }

  async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(Array.from(this.users.values()), null, 2));
  }

  list(): PublicUser[] {
    return Array.from(this.users.values()).map(publicUser);
  }

  get(id: string): UserRecord | undefined {
    return this.users.get(id);
  }

  findByApiKey(apiKey: string): UserRecord | undefined {
    const hashed = hashKey(apiKey);
    for (const user of this.users.values()) {
      if (!user.disabled && safeEqual(user.apiKeyHash, hashed)) return user;
    }
    return undefined;
  }

  async create(name: string, apiKey = createApiKey(), profile?: string): Promise<{ user: UserRecord; apiKey: string }> {
    const id = `u${randomBytes(6).toString('hex')}`;
    const user: UserRecord = {
      id,
      name: name.trim() || id,
      profile: profile || id,
      apiKeyHash: hashKey(apiKey),
      apiKeyPrefix: apiKey.slice(0, 10),
      disabled: false,
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    await this.persist();
    return { user, apiKey };
  }

  async ensureBootstrap(name: string, apiKey: string, profile: string): Promise<UserRecord> {
    const existing = Array.from(this.users.values()).find((user) => user.profile === profile);
    if (existing) {
      existing.apiKeyHash = hashKey(apiKey);
      existing.apiKeyPrefix = apiKey.slice(0, 10);
      existing.disabled = false;
      existing.name = name;
      await this.persist();
      return existing;
    }
    const created = await this.create(name, apiKey, profile);
    return created.user;
  }

  async rotate(id: string): Promise<{ user: UserRecord; apiKey: string } | null> {
    const user = this.users.get(id);
    if (!user) return null;
    const apiKey = createApiKey();
    user.apiKeyHash = hashKey(apiKey);
    user.apiKeyPrefix = apiKey.slice(0, 10);
    await this.persist();
    return { user, apiKey };
  }

  async disable(id: string): Promise<UserRecord | null> {
    const user = this.users.get(id);
    if (!user) return null;
    user.disabled = true;
    await this.persist();
    return user;
  }
}

export function adminTokenMatches(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  return safeEqual(hashKey(provided), hashKey(expected));
}
