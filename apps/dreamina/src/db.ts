import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';
import { envValue } from './env.js';
import type { AccountRecord } from './accounts.js';
import type { JobRecord, StoredAsset } from './generate.js';
import type { UserRecord } from './users.js';

export type DbDriver = 'mysql' | 'sqlite';

type SqlValue = string | number | null;

interface SqlClient {
  driver: DbDriver;
  exec(sql: string, params?: SqlValue[]): Promise<void>;
  query<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
}

let client: SqlClient | null = null;
let driver: DbDriver = 'sqlite';
let mysqlDatabase = '';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mysqlConfig(): mysql.ConnectionOptions | null {
  const url = envValue('DREAMINA_DATABASE_URL') || envValue('DATABASE_URL');
  if (url.startsWith('mysql://')) {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 3306),
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
    };
  }
  const host = envValue('DREAMINA_MYSQL_HOST');
  if (!host) return null;
  return {
    host,
    port: Number(envValue('DREAMINA_MYSQL_PORT') || 3306),
    user: envValue('DREAMINA_MYSQL_USER') || 'dreamina',
    password: envValue('DREAMINA_MYSQL_PASSWORD'),
    database: envValue('DREAMINA_MYSQL_DATABASE') || 'dreamina',
  };
}

function sqliteClient(file: string): SqlClient {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  return {
    driver: 'sqlite',
    async exec(sql, params = []) {
      db.prepare(sql).run(...params);
    },
    async query<T>(sql: string, params: SqlValue[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
  };
}

async function mysqlClient(config: mysql.ConnectionOptions): Promise<SqlClient> {
  const pool = mysql.createPool({
    ...config,
    waitForConnections: true,
    connectionLimit: 8,
    charset: 'utf8mb4',
  });
  await pool.query('SELECT 1');
  return {
    driver: 'mysql',
    async exec(sql, params = []) {
      await pool.execute(sql, params);
    },
    async query<T>(sql: string, params: SqlValue[] = []) {
      const [rows] = await pool.query(sql, params);
      return rows as T[];
    },
  };
}

async function connectMysql(config: mysql.ConnectionOptions): Promise<SqlClient> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 15; attempt++) {
    try {
      return await mysqlClient(config);
    } catch (err) {
      lastError = err;
      await sleep(2000);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('MySQL 连接失败');
}

export async function openDatabase(dataDir: string): Promise<DbDriver> {
  await fs.mkdir(dataDir, { recursive: true });
  const config = mysqlConfig();
  if (config) {
    try {
      client = await connectMysql(config);
      driver = 'mysql';
      mysqlDatabase = String(config.database || '');
      await ensureSchema();
      return driver;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`MySQL 暂时不可用，改用 SQLite 继续提供服务：${message}`);
    }
  }
  const sqlitePath = envValue('DREAMINA_SQLITE_PATH') || path.join(dataDir, 'dreamina.sqlite');
  await fs.mkdir(path.dirname(sqlitePath), { recursive: true });
  client = sqliteClient(sqlitePath);
  driver = 'sqlite';
  await ensureSchema();
  return driver;
}

export function dbDriver(): DbDriver {
  return driver;
}

function db(): SqlClient {
  if (!client) throw new Error('数据库还没有初始化');
  return client;
}

async function ensureSchema(): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      name VARCHAR(191) NOT NULL,
      profile VARCHAR(64) NOT NULL,
      api_key_hash VARCHAR(64) NOT NULL,
      api_key_prefix VARCHAR(16) NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0,
      created_at VARCHAR(40) NOT NULL,
      UNIQUE (profile)
    )`,
    `CREATE TABLE IF NOT EXISTS accounts (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      user_id VARCHAR(32) NOT NULL,
      name VARCHAR(191) NOT NULL,
      profile VARCHAR(64) NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at VARCHAR(40) NOT NULL,
      jimeng_user_id VARCHAR(64),
      display_name VARCHAR(191)
    )`,
    `CREATE TABLE IF NOT EXISTS jobs (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      user_id VARCHAR(32) NOT NULL,
      account_id VARCHAR(32),
      kind VARCHAR(16) NOT NULL,
      status VARCHAR(32) NOT NULL,
      model VARCHAR(64),
      submit_id VARCHAR(64),
      project_id VARCHAR(64),
      error TEXT,
      minimum_credit_ceiling INTEGER,
      ceiling INTEGER,
      request_json TEXT,
      files_json TEXT,
      created_at VARCHAR(40) NOT NULL,
      updated_at VARCHAR(40) NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS assets (
      asset_id VARCHAR(64) NOT NULL PRIMARY KEY,
      user_id VARCHAR(32) NOT NULL,
      account_id VARCHAR(32),
      resource_id VARCHAR(64) NOT NULL,
      project_id VARCHAR(64) NOT NULL,
      media_type VARCHAR(16) NOT NULL,
      file_path TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS meta (
      meta_key VARCHAR(64) NOT NULL PRIMARY KEY,
      meta_value TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS api_keys (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      user_id VARCHAR(32) NOT NULL,
      api_key_hash VARCHAR(64) NOT NULL,
      api_key_prefix VARCHAR(16) NOT NULL,
      created_at VARCHAR(40) NOT NULL
    )`,
  ];
  for (const sql of statements) await db().exec(sql);
  await ensureColumn('accounts', 'jimeng_user_id', 'VARCHAR(64)');
  await ensureColumn('accounts', 'display_name', 'VARCHAR(191)');
}

async function columnNames(table: string): Promise<Set<string>> {
  if (db().driver === 'mysql') {
    const rows = await db().query<{ COLUMN_NAME: string }>(
      'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [mysqlDatabase, table]
    );
    return new Set(rows.map((row) => row.COLUMN_NAME));
  }
  const rows = await db().query<{ name: string }>(`PRAGMA table_info(${table})`);
  return new Set(rows.map((row) => row.name));
}

async function ensureColumn(table: string, column: string, ddl: string): Promise<void> {
  const names = await columnNames(table);
  if (names.has(column)) return;
  await db().exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

async function upsert(table: string, key: string, columns: string[], values: SqlValue[]): Promise<void> {
  const placeholders = columns.map(() => '?').join(', ');
  if (db().driver === 'mysql') {
    const updates = columns.filter((column) => column !== key).map((column) => `${column} = VALUES(${column})`).join(', ');
    await db().exec(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updates}`,
      values
    );
    return;
  }
  const updates = columns.filter((column) => column !== key).map((column) => `${column} = excluded.${column}`).join(', ');
  await db().exec(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders}) ON CONFLICT(${key}) DO UPDATE SET ${updates}`,
    values
  );
}

export async function loadUsers(): Promise<UserRecord[]> {
  const rows = await db().query<{
    id: string;
    name: string;
    profile: string;
    api_key_hash: string;
    api_key_prefix: string;
    disabled: number;
    created_at: string;
  }>('SELECT id, name, profile, api_key_hash, api_key_prefix, disabled, created_at FROM users');
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    profile: row.profile,
    apiKeyHash: row.api_key_hash,
    apiKeyPrefix: row.api_key_prefix,
    disabled: Number(row.disabled) === 1,
    createdAt: row.created_at,
  }));
}

export interface ApiKeyRecord {
  id: string;
  userId: string;
  apiKeyHash: string;
  apiKeyPrefix: string;
  createdAt: string;
}

export async function loadApiKeys(): Promise<ApiKeyRecord[]> {
  const rows = await db().query<{
    id: string;
    user_id: string;
    api_key_hash: string;
    api_key_prefix: string;
    created_at: string;
  }>('SELECT id, user_id, api_key_hash, api_key_prefix, created_at FROM api_keys');
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    apiKeyHash: row.api_key_hash,
    apiKeyPrefix: row.api_key_prefix,
    createdAt: row.created_at,
  }));
}

export async function saveApiKey(key: ApiKeyRecord): Promise<void> {
  await upsert(
    'api_keys',
    'id',
    ['id', 'user_id', 'api_key_hash', 'api_key_prefix', 'created_at'],
    [key.id, key.userId, key.apiKeyHash, key.apiKeyPrefix, key.createdAt]
  );
}

export async function deleteApiKeys(userId: string): Promise<void> {
  await db().exec('DELETE FROM api_keys WHERE user_id = ?', [userId]);
}

export async function saveUser(user: UserRecord): Promise<void> {
  await upsert(
    'users',
    'id',
    ['id', 'name', 'profile', 'api_key_hash', 'api_key_prefix', 'disabled', 'created_at'],
    [user.id, user.name, user.profile, user.apiKeyHash, user.apiKeyPrefix, user.disabled ? 1 : 0, user.createdAt]
  );
}

export async function loadAccounts(): Promise<AccountRecord[]> {
  const rows = await db().query<{
    id: string;
    user_id: string;
    name: string;
    profile: string;
    is_default: number;
    created_at: string;
    jimeng_user_id: string | null;
    display_name: string | null;
  }>('SELECT id, user_id, name, profile, is_default, created_at, jimeng_user_id, display_name FROM accounts');
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    name: row.name,
    profile: row.profile,
    isDefault: Number(row.is_default) === 1,
    createdAt: row.created_at,
    jimengUserId: row.jimeng_user_id || undefined,
    displayName: row.display_name || undefined,
  }));
}

export async function saveAccount(account: AccountRecord): Promise<void> {
  await upsert(
    'accounts',
    'id',
    ['id', 'user_id', 'name', 'profile', 'is_default', 'created_at', 'jimeng_user_id', 'display_name'],
    [
      account.id,
      account.userId,
      account.name,
      account.profile,
      account.isDefault ? 1 : 0,
      account.createdAt,
      account.jimengUserId || null,
      account.displayName || null,
    ]
  );
}

export async function loadJobs(): Promise<JobRecord[]> {
  const rows = await db().query<{
    id: string;
    user_id: string;
    account_id: string | null;
    kind: JobRecord['kind'];
    status: JobRecord['status'];
    model: string | null;
    submit_id: string | null;
    project_id: string | null;
    error: string | null;
    minimum_credit_ceiling: number | null;
    ceiling: number | null;
    request_json: string | null;
    files_json: string | null;
    created_at: string;
    updated_at: string;
  }>('SELECT * FROM jobs');
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    accountId: row.account_id || undefined,
    kind: row.kind,
    status: row.status,
    model: row.model || undefined,
    submitId: row.submit_id || undefined,
    projectId: row.project_id || undefined,
    error: row.error || undefined,
    minimumCreditCeiling: row.minimum_credit_ceiling ?? undefined,
    ceiling: row.ceiling ?? undefined,
    request: row.request_json ? JSON.parse(row.request_json) as JobRecord['request'] : undefined,
    files: row.files_json ? JSON.parse(row.files_json) as JobRecord['files'] : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function saveJob(job: JobRecord): Promise<void> {
  await upsert(
    'jobs',
    'id',
    [
      'id', 'user_id', 'account_id', 'kind', 'status', 'model', 'submit_id', 'project_id', 'error',
      'minimum_credit_ceiling', 'ceiling', 'request_json', 'files_json', 'created_at', 'updated_at',
    ],
    [
      job.id,
      job.userId,
      job.accountId || null,
      job.kind,
      job.status,
      job.model || null,
      job.submitId || null,
      job.projectId || null,
      job.error || null,
      job.minimumCreditCeiling ?? null,
      job.ceiling ?? null,
      job.request ? JSON.stringify(job.request) : null,
      JSON.stringify(job.files || []),
      job.createdAt,
      job.updatedAt,
    ]
  );
}

export async function loadAssets(): Promise<StoredAsset[]> {
  const rows = await db().query<{
    asset_id: string;
    user_id: string;
    account_id: string | null;
    resource_id: string;
    project_id: string;
    media_type: string;
    file_path: string;
  }>('SELECT asset_id, user_id, account_id, resource_id, project_id, media_type, file_path FROM assets');
  return rows.map((row) => ({
    assetId: row.asset_id,
    userId: row.user_id,
    accountId: row.account_id || undefined,
    resourceId: row.resource_id,
    projectId: row.project_id,
    mediaType: row.media_type,
    filePath: row.file_path,
  }));
}

export async function saveAsset(asset: StoredAsset): Promise<void> {
  await upsert(
    'assets',
    'asset_id',
    ['asset_id', 'user_id', 'account_id', 'resource_id', 'project_id', 'media_type', 'file_path'],
    [asset.assetId, asset.userId, asset.accountId || null, asset.resourceId, asset.projectId, asset.mediaType, asset.filePath]
  );
}

async function readJsonFile<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export async function migrateLegacyFiles(dataDir: string): Promise<void> {
  const marker = await db().query<{ meta_value: string }>('SELECT meta_value FROM meta WHERE meta_key = ?', ['legacy_migrated']);
  if (marker[0]?.meta_value === '1') return;

  const users = await loadUsers();
  if (users.length === 0) {
    const saved = await readJsonFile<UserRecord[]>(path.join(dataDir, 'users.json'));
    for (const user of saved || []) await saveUser(user);
  }

  const accounts = await loadAccounts();
  if (accounts.length === 0) {
    const saved = await readJsonFile<AccountRecord[]>(path.join(dataDir, 'accounts.json'));
    for (const account of saved || []) await saveAccount(account);
  }

  const jobs = await loadJobs();
  if (jobs.length === 0) {
    const jobDir = path.join(dataDir, 'jobs');
    try {
      for (const name of await fs.readdir(jobDir)) {
        if (!name.endsWith('.json')) continue;
        const job = await readJsonFile<JobRecord>(path.join(jobDir, name));
        if (job?.id) await saveJob(job);
      }
    } catch {
      // 还没有旧任务文件
    }
  }

  const assets = await loadAssets();
  if (assets.length === 0) {
    const saved = await readJsonFile<StoredAsset[]>(path.join(dataDir, 'assets.json'));
    for (const asset of saved || []) await saveAsset(asset);
  }

  await upsert('meta', 'meta_key', ['meta_key', 'meta_value'], ['legacy_migrated', '1']);
}
