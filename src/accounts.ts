import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { UserRecord } from './users.js';

export interface AccountRecord {
  id: string;
  userId: string;
  name: string;
  profile: string;
  isDefault: boolean;
  createdAt: string;
}

export class AccountStore {
  private accounts = new Map<string, AccountRecord>();
  private file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'accounts.json');
  }

  async load(): Promise<void> {
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8')) as AccountRecord[];
      for (const account of saved) this.accounts.set(account.id, account);
    } catch {
      // 首次启动还没有即梦账号
    }
  }

  async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(Array.from(this.accounts.values()), null, 2));
  }

  listByUser(userId: string): AccountRecord[] {
    return Array.from(this.accounts.values())
      .filter((account) => account.userId === userId)
      .sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.createdAt.localeCompare(right.createdAt));
  }

  get(id: string): AccountRecord | undefined {
    return this.accounts.get(id);
  }

  defaultFor(userId: string): AccountRecord | undefined {
    const items = this.listByUser(userId);
    return items.find((account) => account.isDefault) || items[0];
  }

  async ensureDefault(user: UserRecord): Promise<AccountRecord> {
    const existing = this.defaultFor(user.id);
    if (existing) return existing;
    return this.create(user, '默认即梦账号', user.profile, true);
  }

  async create(user: UserRecord, name: string, profile?: string, isDefault = false): Promise<AccountRecord> {
    const id = `a${randomBytes(6).toString('hex')}`;
    if (isDefault) {
      for (const account of this.listByUser(user.id)) account.isDefault = false;
    }
    const account: AccountRecord = {
      id,
      userId: user.id,
      name: name.trim() || id,
      profile: profile || id,
      isDefault: isDefault || this.listByUser(user.id).length === 0,
      createdAt: new Date().toISOString(),
    };
    this.accounts.set(account.id, account);
    await this.persist();
    return account;
  }

  async setDefault(userId: string, accountId: string): Promise<AccountRecord | null> {
    const target = this.accounts.get(accountId);
    if (!target || target.userId !== userId) return null;
    for (const account of this.listByUser(userId)) account.isDefault = account.id === accountId;
    await this.persist();
    return target;
  }
}
