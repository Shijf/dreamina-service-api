import { randomBytes } from 'node:crypto';
import { loadAccounts, saveAccount } from './db.js';
import type { UserRecord } from './users.js';

export interface AccountRecord {
  id: string;
  userId: string;
  name: string;
  profile: string;
  isDefault: boolean;
  createdAt: string;
  jimengUserId?: string;
  displayName?: string;
}

export class AccountStore {
  private accounts = new Map<string, AccountRecord>();

  async load(): Promise<void> {
    this.accounts.clear();
    for (const account of await loadAccounts()) this.accounts.set(account.id, account);
  }

  listByUser(userId: string): AccountRecord[] {
    return Array.from(this.accounts.values())
      .filter((account) => account.userId === userId)
      .sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.createdAt.localeCompare(right.createdAt));
  }

  get(id: string): AccountRecord | undefined {
    return this.accounts.get(id);
  }

  listAll(): AccountRecord[] {
    return Array.from(this.accounts.values());
  }

  findByJimengUserId(jimengUserId: string): AccountRecord | undefined {
    return Array.from(this.accounts.values()).find((account) => account.jimengUserId === jimengUserId);
  }

  hasProfile(profile: string): boolean {
    return Array.from(this.accounts.values()).some((account) => account.profile === profile);
  }

  async save(account: AccountRecord): Promise<void> {
    this.accounts.set(account.id, account);
    await saveAccount(account);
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
      for (const account of this.listByUser(user.id)) {
        account.isDefault = false;
        await saveAccount(account);
      }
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
    await saveAccount(account);
    return account;
  }

  async setDefault(userId: string, accountId: string): Promise<AccountRecord | null> {
    const target = this.accounts.get(accountId);
    if (!target || target.userId !== userId) return null;
    for (const account of this.listByUser(userId)) {
      account.isDefault = account.id === accountId;
      await saveAccount(account);
    }
    return target;
  }
}
