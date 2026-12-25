#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const HOST = process.env.INVIGILATOR_HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.INVIGILATOR_DATA_DIR || path.join(__dirname, 'server-data'));
const DB_PATH = path.join(DATA_DIR, 'invigilator.sqlite');
const SESSION_COOKIE = 'invigilator_session';
const SESSION_DAYS = 30;
const PASSWORD_ITERATIONS = 310000;
const MAX_BODY_BYTES = 50 * 1024 * 1024;
const DATA_KEYS = new Set([
  'invigilator_diary_brand_v6',
  'invigilator_diary_exams_v6',
  'invigilator_diary_viewMode_v6',
  'gcu_student_db',
  'gcu_access_keys',
  'gcu_folders'
]);
const RIGHT_KEYS = new Set([
  'delete_exam', 'edit_branding', 'access_master_storage', 'use_folder_actions',
  'export_word', 'print_all', 'undo', 'view_absentees', 'view_room',
  'view_accesskeys', 'view_database', 'manage_users'
]);

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY COLLATE NOCASE,
    role TEXT NOT NULL CHECK(role IN ('admin','user')),
    rights_json TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_iterations INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    username TEXT NOT NULL COLLATE NOCASE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_data (
    username TEXT NOT NULL COLLATE NOCASE,
    data_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (username, data_key)
  );
  CREATE TABLE IF NOT EXISTS shared_data (
    data_key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
  );
`);
for (const [table, column] of [['user_data', 'revision'], ['shared_data', 'revision']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(info => info.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 1`);
  }
}

const randomToken = (size = 32) => crypto.randomBytes(size).toString('base64url');
const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');
const hashPassword = (password, salt, iterations = PASSWORD_ITERATIONS) =>
  crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('hex');
const safeEqual = (left, right) => {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  const password = randomToken(18);
  const salt = randomToken(16);
  db.prepare(`INSERT INTO users (username, role, rights_json, password_salt, password_hash, password_iterations)
    VALUES (?, 'admin', '{}', ?, ?, ?)`).run('MohanRaj', salt, hashPassword(password, salt), PASSWORD_ITERATIONS);
  console.log(`First-run admin password for MohanRaj: ${password}`);
  console.log('Save this password now. It will not be shown again.');
}

function json(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    ...extraHeaders
  });
  res.end(payload);
}

function sendError(res, status, message) {
  json(res, status, { error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body is too large.'), { status: 413 }));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { reject(Object.assign(new Error('Invalid JSON request.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function cookieValue(req, name) {
  const cookies = (req.headers.cookie || '').split(';');
  for (const entry of cookies) {
    const index = entry.indexOf('=');
    if (index < 0) continue;
    if (entry.slice(0, index).trim() === name) return decodeURIComponent(entry.slice(index + 1).trim());
  }
  return '';
}

function currentUser(req) {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token) return null;
  const session = db.prepare('SELECT username FROM sessions WHERE token_hash = ? AND expires_at > ?')
    .get(hashToken(token), Date.now());
  return session ? db.prepare('SELECT username, role, rights_json, password_hash FROM users WHERE username = ?')
    .get(session.username) : null;
}

function publicUser(user) {
  return {
    username: user.username,
    role: user.role,
    rights: JSON.parse(user.rights_json || '{}'),
    passwordSet: !!user.password_hash
  };
}

function userData(username) {
  const rows = db.prepare('SELECT data_key, value_json FROM user_data WHERE username = ?').all(username);
  return Object.fromEntries(rows.map(row => [row.data_key, JSON.parse(row.value_json)]));
}

function userRevisions(username) {
  return Object.fromEntries(db.prepare('SELECT data_key, revision FROM user_data WHERE username = ?')
    .all(username).map(row => [row.data_key, row.revision]));
}

function sharedRevisions() {
  return Object.fromEntries(db.prepare('SELECT data_key, revision FROM shared_data')
    .all().map(row => [row.data_key, row.revision]));
}

function pageFor(req) {
  const signedInUser = currentUser(req);
  const users = db.prepare('SELECT username, role, rights_json, password_hash FROM users ORDER BY username COLLATE NOCASE')
    .all().map(publicUser);
  let data = {};
  let revisions = {};
  if (signedInUser) {
    data = userData(signedInUser.username);
    revisions = Object.fromEntries(Object.keys(data).map(key => [key, { [signedInUser.username]: userRevisions(signedInUser.username)[key] || 0 }]));
    if (signedInUser.role === 'admin') {
      const allUsers = db.prepare('SELECT username FROM users UNION SELECT DISTINCT username FROM user_data').all();
      for (const key of ['invigilator_diary_exams_v6', 'gcu_folders']) {
        data[key] = allUsers.flatMap(account => userData(account.username)[key] || []);
        revisions[key] = Object.fromEntries(allUsers.map(account => [account.username, userRevisions(account.username)[key] || 0]));
      }
    }
    const rights = JSON.parse(signedInUser.rights_json || '{}');
    const shared = db.prepare('SELECT data_key, value_json FROM shared_data').all();
    for (const row of shared) {
      if (row.data_key === 'gcu_student_db' && signedInUser.role !== 'admin' && !rights.view_database) continue;
      if (row.data_key === 'gcu_access_keys' && signedInUser.role !== 'admin' && !rights.view_accesskeys) continue;
      data[row.data_key] = JSON.parse(row.value_json);
    }
    const currentSharedRevisions = sharedRevisions();
    for (const key of ['invigilator_diary_brand_v6', 'gcu_student_db', 'gcu_access_keys']) {
      if (Object.prototype.hasOwnProperty.call(data, key)) revisions[key] = { __shared__: currentSharedRevisions[key] || 0 };
    }
  }
  const bootstrap = {
    remote: true,
    authenticated: !!signedInUser,
    currentUser: signedInUser ? signedInUser.username : null,
    users,
    data,
    revisions
  };
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const insertion = `<script>window.__INVIGILATOR_BOOTSTRAP__=${JSON.stringify(bootstrap).replace(/</g, '\\u003c')};</script>\n`;
  const scriptIndex = html.lastIndexOf('<script>');
  const page = scriptIndex < 0 ? html : html.slice(0, scriptIndex) + insertion + html.slice(scriptIndex);
  return page;
}

const attempts = new Map();
function allowLoginAttempt(req, username) {
  const forwardedFor = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const address = forwardedFor || req.socket.remoteAddress || 'unknown';
  const key = `${address}:${String(username || '').toLowerCase()}`;
  const now = Date.now();
  const prior = attempts.get(key) || { count: 0, until: now };
  if (prior.until < now) { prior.count = 0; prior.until = now + 15 * 60 * 1000; }
  prior.count++;
  attempts.set(key, prior);
  return prior.count <= 12;
}

function ensureSameOrigin(req) {
  if (process.env.NODE_ENV !== 'production') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'https:' && parsed.host === req.headers.host;
  } catch {
    return false;
  }
}

function sanitizeRights(rights) {
  const clean = {};
  for (const key of RIGHT_KEYS) clean[key] = !!rights?.[key];
  return clean;
}

function canManageUsers(user) {
  return user.role === 'admin' || !!JSON.parse(user.rights_json || '{}').manage_users;
}

function upsertUserData(username, key, value) {
  db.prepare(`INSERT INTO user_data (username, data_key, value_json, updated_at, revision) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(username, data_key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at, revision=user_data.revision+1`)
    .run(username, key, JSON.stringify(value), new Date().toISOString());
}

function setOwner(record, username) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return;
  if (!record.owner) record.owner = username;
}

function splitOwnedValue(value, username) {
  if (!Array.isArray(value)) throw Object.assign(new Error('Expected a list.'), { status: 400 });
  const grouped = new Map();
  for (const record of value) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    const owner = String(record.owner || username);
    setOwner(record, owner);
    if (!grouped.has(owner)) grouped.set(owner, []);
    grouped.get(owner).push(record);
  }
  return grouped;
}

function saveBackup() {
  const backupDir = path.join(DATA_DIR, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const file = path.join(backupDir, `invigilator-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  for (const name of fs.readdirSync(backupDir).sort().slice(0, -30)) {
    fs.rmSync(path.join(backupDir, name), { force: true });
  }
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const page = pageFor(req);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin'
    });
    res.end(page);
    return;
  }

  if (url.pathname === '/api/login' && req.method === 'POST') {
    if (!ensureSameOrigin(req)) return sendError(res, 403, 'Invalid request origin.');
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!allowLoginAttempt(req, username)) return sendError(res, 429, 'Too many sign-in attempts. Try again later.');
    if (password.length > 1024) return sendError(res, 400, 'Password is too long.');
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user || !password || !safeEqual(hashPassword(password, user.password_salt, user.password_iterations), user.password_hash)) {
      return sendError(res, 401, 'Incorrect username or password.');
    }
    const token = randomToken();
    const expiresAt = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
    db.prepare('INSERT INTO sessions (token_hash, username, expires_at) VALUES (?, ?, ?)').run(hashToken(token), user.username, expiresAt);
    return json(res, 200, { username: user.username }, {
      'Set-Cookie': `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${SESSION_DAYS * 24 * 60 * 60}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`
    });
  }

  if (url.pathname === '/api/logout' && req.method === 'POST') {
    if (!ensureSameOrigin(req)) return sendError(res, 403, 'Invalid request origin.');
    const token = cookieValue(req, SESSION_COOKIE);
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    return json(res, 200, { ok: true }, {
      'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`
    });
  }

  const user = currentUser(req);
  if (!user) return sendError(res, 401, 'Sign in required.');

  if (url.pathname === '/api/storage' && req.method === 'PUT') {
    if (!ensureSameOrigin(req)) return sendError(res, 403, 'Invalid request origin.');
    const body = await readBody(req);
    if (!DATA_KEYS.has(body.key)) return sendError(res, 400, 'Unsupported storage key.');
    if (!Object.prototype.hasOwnProperty.call(body, 'value')) return sendError(res, 400, 'Missing storage value.');
    const value = JSON.stringify(body.value);
    if (Buffer.byteLength(value) > MAX_BODY_BYTES) return sendError(res, 413, 'Stored value is too large.');
    if (body.key === 'gcu_student_db' && user.role !== 'admin' && !JSON.parse(user.rights_json || '{}').view_database) return sendError(res, 403, 'Student database permission required.');
    if (body.key === 'gcu_access_keys' && user.role !== 'admin' && !JSON.parse(user.rights_json || '{}').view_accesskeys) return sendError(res, 403, 'Access keys permission required.');
    if (['gcu_student_db', 'gcu_access_keys', 'invigilator_diary_brand_v6'].includes(body.key)) {
      const revision = db.prepare('SELECT revision FROM shared_data WHERE data_key = ?').get(body.key)?.revision || 0;
      if (Number(body.expected?.__shared__ || 0) !== revision) return sendError(res, 409, 'This shared data changed on another device. Reload before saving.');
      db.prepare(`INSERT INTO shared_data (data_key, value_json, updated_at, revision) VALUES (?, ?, ?, 1)
        ON CONFLICT(data_key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at, revision=shared_data.revision+1`)
        .run(body.key, value, new Date().toISOString());
      return json(res, 200, { ok: true, revisions: { __shared__: revision + 1 } });
    } else if (user.role === 'admin' && ['invigilator_diary_exams_v6', 'gcu_folders'].includes(body.key)) {
      const grouped = splitOwnedValue(body.value, user.username);
      const accounts = db.prepare('SELECT username FROM users UNION SELECT DISTINCT username FROM user_data').all();
      for (const account of accounts) {
        const revision = userRevisions(account.username)[body.key] || 0;
        if (Number(body.expected?.[account.username] || 0) !== revision) return sendError(res, 409, 'User data changed on another device. Reload before saving.');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const account of accounts) {
          upsertUserData(account.username, body.key, grouped.get(account.username) || []);
        }
        for (const [owner, records] of grouped) {
          if (!accounts.some(account => account.username.toLowerCase() === owner.toLowerCase())) {
            upsertUserData(user.username, body.key, [...(userData(user.username)[body.key] || []), ...records]);
          }
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      const revisions = Object.fromEntries(accounts.map(account => [account.username, (userRevisions(account.username)[body.key] || 0)]));
      return json(res, 200, { ok: true, revisions });
    } else if (['invigilator_diary_exams_v6', 'gcu_folders'].includes(body.key)) {
      const grouped = splitOwnedValue(body.value, user.username);
      const ownRecords = grouped.get(user.username) || [];
      const revision = userRevisions(user.username)[body.key] || 0;
      if (Number(body.expected?.[user.username] || 0) !== revision) return sendError(res, 409, 'Your data changed on another device. Reload before saving.');
      upsertUserData(user.username, body.key, ownRecords);
      return json(res, 200, { ok: true, revisions: { [user.username]: revision + 1 } });
    } else {
      const revision = userRevisions(user.username)[body.key] || 0;
      if (Number(body.expected?.[user.username] || 0) !== revision) return sendError(res, 409, 'Your data changed on another device. Reload before saving.');
      upsertUserData(user.username, body.key, body.value);
      return json(res, 200, { ok: true, revisions: { [user.username]: revision + 1 } });
    }
  }

  if (url.pathname === '/api/users' && req.method === 'PUT') {
    if (!ensureSameOrigin(req)) return sendError(res, 403, 'Invalid request origin.');
    if (!canManageUsers(user)) return sendError(res, 403, 'User management permission required.');
    const body = await readBody(req);
    if (!Array.isArray(body.users) || body.users.length > 200) return sendError(res, 400, 'Invalid user list.');
    const unique = new Set();
    const clean = body.users.map(item => {
      const username = String(item.username || '').trim();
      if (!username || username.length > 60 || /[\u0000-\u001f]/.test(username)) throw Object.assign(new Error('Invalid username.'), { status: 400 });
      const normalized = username.toLowerCase();
      if (unique.has(normalized)) throw Object.assign(new Error('Duplicate username.'), { status: 400 });
      unique.add(normalized);
      return { username, role: item.role === 'admin' ? 'admin' : 'user', rights: sanitizeRights(item.rights) };
    });
    if (!unique.has('mohanraj') || !clean.some(item => item.username.toLowerCase() === 'mohanraj' && item.role === 'admin')) {
      return sendError(res, 400, 'The MohanRaj admin account must remain an administrator.');
    }
    const admins = clean.filter(item => item.role === 'admin').length;
    if (admins === 0) return sendError(res, 400, 'At least one administrator is required.');

    const transaction = db.prepare('SELECT username, password_salt, password_hash, password_iterations FROM users');
    const oldUsers = new Map(transaction.all().map(existing => [existing.username.toLowerCase(), existing]));
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM users');
      const insert = db.prepare(`INSERT INTO users (username, role, rights_json, password_salt, password_hash, password_iterations)
        VALUES (?, ?, ?, ?, ?, ?)`);
      for (const item of clean) {
        const old = oldUsers.get(item.username.toLowerCase());
        insert.run(item.username, item.role, JSON.stringify(item.rights), old?.password_salt || '', old?.password_hash || '', old?.password_iterations || PASSWORD_ITERATIONS);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return json(res, 200, { users: clean });
  }

  if (url.pathname === '/api/users/password' && req.method === 'PUT') {
    if (!ensureSameOrigin(req)) return sendError(res, 403, 'Invalid request origin.');
    if (!canManageUsers(user)) return sendError(res, 403, 'User management permission required.');
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (password.length < 6 || password.length > 1024) return sendError(res, 400, 'Password must be at least 6 characters.');
    const salt = randomToken(16);
    const result = db.prepare(`UPDATE users SET password_salt=?, password_hash=?, password_iterations=? WHERE username=?`)
      .run(salt, hashPassword(password, salt), PASSWORD_ITERATIONS, username);
    if (result.changes !== 1) return sendError(res, 404, 'User not found.');
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/migration' && req.method === 'POST') {
    if (!ensureSameOrigin(req)) return sendError(res, 403, 'Invalid request origin.');
    if (user.role !== 'admin') return sendError(res, 403, 'Administrator access required.');
    const backup = await readBody(req);
    if (backup.__type !== 'invigilator_account_backup' || backup.__version !== 1 || !backup.data || typeof backup.data !== 'object') {
      return sendError(res, 400, 'Unsupported account backup.');
    }
    const target = db.prepare('SELECT username FROM users WHERE username = ?').get(String(backup.username || ''));
    if (!target) return sendError(res, 404, 'Create this user before importing their backup.');
    const data = backup.data;
    const prepared = [];
    for (const key of ['invigilator_diary_exams_v6', 'gcu_folders']) {
      if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
      if (!Array.isArray(data[key])) return sendError(res, 400, `Invalid ${key} backup data.`);
      const records = data[key];
      const setTreeOwner = (record, owner) => {
        if (!record || typeof record !== 'object') return;
        record.owner = owner;
        if (Array.isArray(record.exams)) record.exams.forEach(exam => setTreeOwner(exam, owner));
        if (Array.isArray(record.subFolders)) record.subFolders.forEach(folder => setTreeOwner(folder, owner));
      };
      records.forEach(record => setTreeOwner(record, target.username));
      prepared.push([target.username, key, records]);
    }
    if (Object.prototype.hasOwnProperty.call(data, 'invigilator_diary_viewMode_v6')) {
      prepared.push([target.username, 'invigilator_diary_viewMode_v6', data.invigilator_diary_viewMode_v6]);
    }
    const sharedKeys = ['invigilator_diary_brand_v6', 'gcu_student_db', 'gcu_access_keys'];
    if (target.username.toLowerCase() !== 'mohanraj' && sharedKeys.some(key => Object.prototype.hasOwnProperty.call(data, key))) {
      return sendError(res, 400, 'Shared settings can only be imported from the MohanRaj backup.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [username, key, value] of prepared) upsertUserData(username, key, value);
      for (const key of sharedKeys) {
        if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
        db.prepare(`INSERT INTO shared_data (data_key, value_json, updated_at) VALUES (?, ?, ?)
          ON CONFLICT(data_key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`)
          .run(key, JSON.stringify(data[key]), new Date().toISOString());
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return json(res, 200, { ok: true });
  }

  return sendError(res, 404, 'Not found.');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error('[server]', error);
    if (!res.headersSent) sendError(res, error.status || 500, error.status ? error.message : 'Server error.');
    else res.destroy();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Invigilator server listening on http://${HOST}:${PORT}`);
  console.log(`Data and backups are stored in: ${DATA_DIR}`);
  try { saveBackup(); }
  catch (error) { console.error('[backup] initial backup failed:', error.message); }
});

setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  try { saveBackup(); }
  catch (error) { console.error('[backup] failed:', error.message); }
}, 24 * 60 * 60 * 1000).unref();

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
