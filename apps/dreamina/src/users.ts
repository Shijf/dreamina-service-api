import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { deleteApiKeys, loadApiKeys, loadUsers, saveApiKey, saveUser, type ApiKeyRecord } from './db.js';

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
  private keys: ApiKeyRecord[] = [];

  async load(): Promise<void> {
    this.users.clear();
    for (const user of await loadUsers()) this.users.set(user.id, user);
    this.keys = await loadApiKeys();
    for (const user of this.users.values()) {
      if (this.keys.some((key) => key.userId === user.id && key.apiKeyHash === user.apiKeyHash)) continue;
      await this.rememberKey(user.id, user.apiKeyHash, user.apiKeyPrefix);
    }
  }

  list(): PublicUser[] {
    return Array.from(this.users.values()).map(publicUser);
  }

  get(id: string): UserRecord | undefined {
    return this.users.get(id);
  }

  findByApiKey(apiKey: string): UserRecord | undefined {
    const hashed = hashKey(apiKey);
    const matched = this.keys.find((key) => safeEqual(key.apiKeyHash, hashed));
    if (matched) {
      const user = this.users.get(matched.userId);
      return user && !user.disabled ? user : undefined;
    }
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
    await saveUser(user);
    await this.rememberKey(user.id, user.apiKeyHash, user.apiKeyPrefix);
    return { user, apiKey };
  }

  async addKey(id: string): Promise<{ user: UserRecord; apiKey: string } | null> {
    const user = this.users.get(id);
    if (!user || user.disabled) return null;
    const apiKey = createApiKey();
    user.apiKeyHash = hashKey(apiKey);
    user.apiKeyPrefix = apiKey.slice(0, 10);
    await saveUser(user);
    await this.rememberKey(user.id, user.apiKeyHash, user.apiKeyPrefix);
    return { user, apiKey };
  }

  async ensureBootstrap(name: string, apiKey: string, profile: string): Promise<UserRecord> {
    const existing = Array.from(this.users.values()).find((user) => user.profile === profile);
    if (existing) {
      existing.disabled = false;
      existing.name = name;
      const hashed = hashKey(apiKey);
      if (!this.keys.some((key) => key.userId === existing.id && safeEqual(key.apiKeyHash, hashed))) {
        existing.apiKeyHash = hashed;
        existing.apiKeyPrefix = apiKey.slice(0, 10);
        await this.rememberKey(existing.id, hashed, existing.apiKeyPrefix);
      }
      await saveUser(existing);
      return existing;
    }
    const created = await this.create(name, apiKey, profile);
    return created.user;
  }

  async rotate(id: string): Promise<{ user: UserRecord; apiKey: string } | null> {
    const user = this.users.get(id);
    if (!user) return null;
    await deleteApiKeys(id);
    this.keys = this.keys.filter((key) => key.userId !== id);
    const apiKey = createApiKey();
    user.apiKeyHash = hashKey(apiKey);
    user.apiKeyPrefix = apiKey.slice(0, 10);
    await saveUser(user);
    await this.rememberKey(user.id, user.apiKeyHash, user.apiKeyPrefix);
    return { user, apiKey };
  }

  async disable(id: string): Promise<UserRecord | null> {
    const user = this.users.get(id);
    if (!user) return null;
    user.disabled = true;
    await saveUser(user);
    return user;
  }

  async enable(id: string): Promise<{ user: UserRecord; apiKey: string } | null> {
    const user = this.users.get(id);
    if (!user) return null;
    user.disabled = false;
    await saveUser(user);
    return this.rotate(id);
  }

  hasProfile(profile: string): boolean {
    return Array.from(this.users.values()).some((user) => user.profile === profile);
  }

  private async rememberKey(userId: string, apiKeyHash: string, apiKeyPrefix: string): Promise<void> {
    const key: ApiKeyRecord = {
      id: `k${randomBytes(8).toString('hex')}`,
      userId,
      apiKeyHash,
      apiKeyPrefix,
      createdAt: new Date().toISOString(),
    };
    this.keys.push(key);
    await saveApiKey(key);
  }
}

export function adminTokenMatches(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  return safeEqual(hashKey(provided), hashKey(expected));
}
