const USER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS dashboard_users (
    username TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_login_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS meta_activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    username TEXT NOT NULL,
    action TEXT NOT NULL,
    account_id TEXT NOT NULL,
    object_type TEXT NOT NULL,
    object_id TEXT NOT NULL,
    campaign_id TEXT,
    detail TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS meta_activity_campaign ON meta_activity (campaign_id, action)',
  'CREATE INDEX IF NOT EXISTS meta_activity_user ON meta_activity (username, created_at)',
  'CREATE INDEX IF NOT EXISTS meta_activity_time ON meta_activity (created_at)'
];
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const PASSWORD_ITERATIONS = 100000;
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const UA_CACHE_MS = 30000;
const userEncoder = new TextEncoder();
const uaAccountCache = new Map();
let userSchemaReady = null;
const userError = (message, status = 400) => Object.assign(new Error(message), { status });

async function userSchema(db) {
  if (!userSchemaReady) {
    userSchemaReady = db.batch(USER_SCHEMA.map(sql => db.prepare(sql))).catch(error => {
      userSchemaReady = null;
      throw error;
    });
  }
  return userSchemaReady;
}

async function userRows(env, sql, ...args) {
  await userSchema(env.DB);
  return (await env.DB.prepare(sql).bind(...args).all()).results || [];
}

async function userRun(env, sql, ...args) {
  await userSchema(env.DB);
  return env.DB.prepare(sql).bind(...args).run();
}

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', userEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PASSWORD_ITERATIONS }, key, 256);
  return base64url(new Uint8Array(bits));
}

function sameText(left, right) {
  let difference = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function generatedPassword(length = 14) {
  const limit = 256 - (256 % PASSWORD_ALPHABET.length);
  let password = '';
  while (password.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < limit && password.length < length) password += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
    }
  }
  return password;
}

async function sealedPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { hash: await passwordHash(password, salt), salt: base64url(salt) };
}

function cleanUsername(value) {
  const username = String(value ?? '').trim().toLowerCase();
  if (!USERNAME_PATTERN.test(username)) {
    throw userError('Username: 2–32 lowercase letters, numbers, dot, dash or underscore, without accents (for example ducanh).');
  }
  return username;
}

function cleanName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 80) throw userError('Enter a display name of up to 80 characters.');
  return name;
}

async function uaLogin(env, username, password) {
  if (!env.DB || !USERNAME_PATTERN.test(username)) return null;
  const [user] = await userRows(env, 'SELECT username, name, password_hash, password_salt, active FROM dashboard_users WHERE username = ?', username);
  const hash = await passwordHash(password, user ? fromBase64url(user.password_salt) : new Uint8Array(16));
  if (!user || !Number(user.active) || !sameText(hash, user.password_hash)) return null;
  await userRun(env, 'UPDATE dashboard_users SET last_login_at = ? WHERE username = ?', Date.now(), username);
  uaAccountCache.delete(username);
  return { username: user.username, name: user.name };
}

async function uaAccount(env, username) {
  if (!env.DB) return null;
  const cached = uaAccountCache.get(username);
  if (cached && cached.until > Date.now()) return cached.account;
  const [user] = await userRows(env, 'SELECT name, active FROM dashboard_users WHERE username = ?', username);
  const account = user ? { name: user.name, active: Boolean(Number(user.active)) } : null;
  if (uaAccountCache.size > 500) uaAccountCache.clear();
  uaAccountCache.set(username, { account, until: Date.now() + UA_CACHE_MS });
  return account;
}

async function metaLog(env, user, entry) {
  if (!env.DB || !user) return;
  try {
    await userRun(env,
      'INSERT INTO meta_activity (created_at, username, action, account_id, object_type, object_id, campaign_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      Date.now(), user.email, entry.action, entry.account, entry.type, String(entry.id), entry.campaign ? String(entry.campaign) : null,
      JSON.stringify(entry.detail || {}).slice(0, 2000));
  } catch {}
}

async function metaCreators(env, rows) {
  const ids = rows.map(row => row.id).filter(id => /^\d{5,32}$/.test(String(id || '')));
  if (!env.DB || !ids.length) return rows;
  try {
    const found = await userRows(env,
      `SELECT a.campaign_id, a.username, u.name FROM meta_activity a LEFT JOIN dashboard_users u ON u.username = a.username
       WHERE a.action = 'create' AND a.campaign_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const creators = new Map(found.map(row => [row.campaign_id, row.name || row.username]));
    return rows.map(row => creators.has(row.id) ? { ...row, created_by: creators.get(row.id) } : row);
  } catch {
    return rows;
  }
}

async function usersBody(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw userError('Expected a JSON request.', 415);
  const source = await request.text();
  if (source.length > 4000) throw userError('Request too large.', 413);
  try {
    const data = JSON.parse(source);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw userError('Invalid request.');
  }
}

async function usersRoute(request, env, user) {
  const url = new URL(request.url);
  if (user.role !== 'admin') return json({ error: 'Admin access required.' }, 403);
  if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);
  if (!env.DB) return json({ error: 'Bind a D1 database as DB to manage UA accounts.' }, 409);
  try {
    if (url.pathname === '/api/meta-activity' && request.method === 'GET') {
      const username = url.searchParams.get('username') || '';
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 500);
      const rows = await userRows(env,
        `SELECT a.id, a.created_at, a.username, u.name, a.action, a.account_id, a.object_type, a.object_id, a.campaign_id, a.detail
         FROM meta_activity a LEFT JOIN dashboard_users u ON u.username = a.username
         ${username ? 'WHERE a.username = ?' : ''} ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
        ...(username ? [username] : []), limit);
      return json({ rows: rows.map(row => ({ ...row, detail: JSON.parse(row.detail || '{}') })) });
    }
    if (url.pathname !== '/api/users') return json({ error: 'Not found.' }, 404);
    if (request.method === 'GET') {
      return json({ users: await userRows(env, 'SELECT username, name, active, created_at, last_login_at FROM dashboard_users ORDER BY name COLLATE NOCASE') });
    }
    const input = await usersBody(request);
    const username = cleanUsername(input.username);
    uaAccountCache.delete(username);
    if (input.action === 'create') {
      const name = cleanName(input.name);
      if ((await userRows(env, 'SELECT username FROM dashboard_users WHERE username = ?', username)).length) {
        throw userError('This username already exists.', 409);
      }
      const password = generatedPassword();
      const sealed = await sealedPassword(password);
      const now = Date.now();
      await userRun(env,
        'INSERT INTO dashboard_users (username, name, password_hash, password_salt, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
        username, name, sealed.hash, sealed.salt, now, now);
      return json({ username, name, password }, 201);
    }
    if (!(await userRows(env, 'SELECT username FROM dashboard_users WHERE username = ?', username)).length) {
      throw userError('Unknown username.', 404);
    }
    if (input.action === 'reset') {
      const password = generatedPassword();
      const sealed = await sealedPassword(password);
      await userRun(env, 'UPDATE dashboard_users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE username = ?',
        sealed.hash, sealed.salt, Date.now(), username);
      return json({ username, password });
    }
    if (input.action === 'active') {
      if (typeof input.active !== 'boolean') throw userError('Choose whether the account is active.');
      await userRun(env, 'UPDATE dashboard_users SET active = ?, updated_at = ? WHERE username = ?', input.active ? 1 : 0, Date.now(), username);
      return json({ username, active: input.active });
    }
    if (input.action === 'rename') {
      const name = cleanName(input.name);
      await userRun(env, 'UPDATE dashboard_users SET name = ?, updated_at = ? WHERE username = ?', name, Date.now(), username);
      return json({ username, name });
    }
    throw userError('Unknown action.');
  } catch (error) {
    return json({ error: error.status ? error.message : 'Unable to update UA accounts.' }, error.status || 500);
  }
}
