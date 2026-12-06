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
  `CREATE TABLE IF NOT EXISTS meta_page_owner (
    page_id TEXT PRIMARY KEY,
    page_name TEXT,
    username TEXT NOT NULL,
    assigned_by TEXT NOT NULL,
    assigned_at INTEGER NOT NULL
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

// The admin and member sign-ins are shared by the team (UAs used them before they had their own accounts), so
// campaigns made with them belong to nobody in particular and stay open to everyone, like campaigns made elsewhere.
const sharedLogin = (env, username) => [env.DASHBOARD_ADMIN_EMAIL, env.DASHBOARD_MEMBER_EMAIL]
  .some(email => email && String(email).toLowerCase() === String(username || '').toLowerCase());

async function metaCreators(env, rows) {
  const ids = rows.map(row => row.id).filter(id => /^\d{5,32}$/.test(String(id || '')));
  if (!env.DB || !ids.length) return rows;
  try {
    const found = await userRows(env,
      `SELECT a.campaign_id, a.username, u.name FROM meta_activity a LEFT JOIN dashboard_users u ON u.username = a.username
       WHERE a.action = 'create' AND a.campaign_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const creators = new Map(found.map(row => [row.campaign_id, row]));
    return rows.map(row => {
      const creator = creators.get(row.id);
      if (!creator) return row;
      return { ...row, created_by: creator.name || creator.username, ...(!sharedLogin(env, creator.username) && { created_by_user: creator.username }) };
    });
  } catch {
    return rows;
  }
}

// Campaigns created from this dashboard (by a job or the create form) with a UA's own account belong to that UA:
// only they or an admin may change them. Campaigns made elsewhere (Ads Manager) or with a shared sign-in stay open.
async function metaCampaignGuard(env, user, campaignId) {
  if (!env.DB || !user || user.role === 'admin' || !/^\d{5,32}$/.test(String(campaignId || ''))) return;
  let row = null;
  try {
    [row] = await userRows(env, `SELECT a.username, u.name FROM meta_activity a LEFT JOIN dashboard_users u ON u.username = a.username
      WHERE a.action = 'create' AND a.campaign_id = ? ORDER BY a.created_at LIMIT 1`, String(campaignId));
  } catch {}
  if (row && row.username !== user.email && !sharedLogin(env, row.username)) {
    throw metaError(`Only ${row.name || row.username}, who created this campaign, or an admin can change it.`, 403);
  }
}

// Which apps each UA runs: the roster sheet's Username column (one or more dashboard usernames per app).
// A UA sees only those apps in UA Tracking and Campaigns; admins and the member sign-in see every app.
const ROSTER_SCOPE_TTL = 300000;
let rosterScopeCache = null, rosterScopePending = null;
const appKey = value => {
  const text = String(value ?? '').trim().toUpperCase();
  const match = text.match(/^V0*(\d{1,4})$/);
  return match ? 'V' + match[1].padStart(3, '0') : text;
};

function csvRows(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') { field += '"'; index++; }
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

async function rosterScopes() {
  if (rosterScopeCache && Date.now() - rosterScopeCache.at < ROSTER_SCOPE_TTL) return rosterScopeCache.scopes;
  rosterScopePending ||= (async () => {
    await null; // the pending promise is set before any of this runs, so `finally` can clear it
    try {
      const response = await fetch(UA_ROSTER_URL, { headers: { accept: 'text/csv' }, signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const [head = [], ...rows] = csvRows(await response.text());
      const column = name => head.findIndex(cell => cell.trim().toLowerCase() === name);
      const code = column('mã app'), users = column('username'), link = column('link app');
      if (code < 0 || users < 0) throw new Error('The roster has no "Mã App" or "Username" column.');
      const scopes = new Map(), packages = new Map();
      for (const row of rows) {
        const app = appKey(row[code]);
        if (!app) continue;
        const store = String(row[link] || '').trim();
        let packageName = /^[a-z][\w]*(\.[a-z][\w]*)+$/i.test(store) ? store : '';
        try { packageName ||= new URL(store).searchParams.get('id') || ''; } catch {}
        if (packageName && !packages.has(packageName)) packages.set(packageName, app);
        for (const name of String(row[users] || '').split(/[,;\s]+/)) {
          const username = name.trim().toLowerCase();
          if (username) (scopes.get(username) || scopes.set(username, new Set()).get(username)).add(app);
        }
      }
      rosterScopeCache = { at: Date.now(), scopes, packages };
    } catch (error) {
      console.warn('UA roster read failed', String(error?.message || error).slice(0, 200));
      if (!rosterScopeCache) throw Object.assign(new Error("Couldn't read which apps are yours from the UA roster sheet. Try again in a minute."), { status: 503, roster: true });
      // Keep the last list and ask again in a minute.
      rosterScopeCache.at = Date.now() - ROSTER_SCOPE_TTL + 60000;
    } finally {
      rosterScopePending = null;
    }
    return rosterScopeCache.scopes;
  })();
  return rosterScopePending;
}

// null = every app (admin, member); otherwise the set of app codes (V004…) this UA runs.
async function userScope(env, user) {
  if (!user || user.role !== 'ua') return null;
  return (await rosterScopes()).get(String(user.email).toLowerCase()) || new Set();
}
// The app a Meta campaign belongs to: the Play Store package it promotes, looked up in the roster's "Link APP"
// column (read by userScope first), else the app code in its name.
function campaignAppCode(row) {
  const packageName = String(row?.app_package || '');
  return (packageName && rosterScopeCache?.packages?.get(packageName)) || metaCampaignAppCode(row?.name) || '';
}

// Pages an admin gave to one user: only that user (or an admin) may advertise with them, so nobody runs ads on
// a teammate's Page by mistake. A Page nobody was given stays open to everyone.
async function metaPageOwners(env) {
  if (!env.DB) return new Map();
  try {
    const rows = await userRows(env, `SELECT p.page_id, p.page_name, p.username, u.name FROM meta_page_owner p
      LEFT JOIN dashboard_users u ON u.username = p.username`);
    return new Map(rows.map(row => [String(row.page_id), row]));
  } catch {
    return new Map();
  }
}

async function metaPageTag(env, rows) {
  const owners = await metaPageOwners(env);
  if (!owners.size) return rows;
  return rows.map(row => {
    const owner = owners.get(String(row.id));
    return owner ? { ...row, owner: owner.username, owner_name: owner.name || owner.username } : row;
  });
}

async function metaPageGuard(env, user, pageIds) {
  if (!user || user.role === 'admin') return;
  const ids = [...new Set(pageIds.map(String).filter(id => /^\d{5,32}$/.test(id)))];
  if (!ids.length) return;
  const owners = await metaPageOwners(env);
  for (const id of ids) {
    const owner = owners.get(id);
    if (owner && owner.username !== user.email) {
      throw metaError(`Page ${owner.page_name || id} is assigned to ${owner.name || owner.username}. Pick another Page, or ask an admin.`, 403);
    }
  }
}

const PASSWORD_MIN = 8, PASSWORD_MAX = 128;
async function accountPasswordRoute(request, env, user) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (request.headers.get('origin') !== new URL(request.url).origin) return json({ error: 'Invalid request origin.' }, 403);
  if (user.role !== 'ua') return json({ error: "This account's password is set in the server settings. Ask the owner to change it." }, 409);
  if (!env.DB) return json({ error: 'UA accounts are not configured.' }, 409);
  try {
    const input = await usersBody(request);
    const current = String(input.current ?? ''), next = String(input.password ?? '');
    if (next.length < PASSWORD_MIN || next.length > PASSWORD_MAX) throw userError(`The new password needs ${PASSWORD_MIN} to ${PASSWORD_MAX} characters.`);
    if (next === current) throw userError('The new password is the same as the current one.');
    if (!await uaLogin(env, user.email, current)) throw userError('The current password is incorrect.', 403);
    const sealed = await sealedPassword(next);
    await userRun(env, 'UPDATE dashboard_users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE username = ?',
      sealed.hash, sealed.salt, Date.now(), user.email);
    return json({ ok: true });
  } catch (error) {
    return json({ error: error.status ? error.message : 'Unable to change the password.' }, error.status || 500);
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
  if (url.pathname === '/api/account/password') return accountPasswordRoute(request, env, user);
  if (url.pathname === '/api/page-owners' && request.method === 'GET') {
    const owners = await metaPageOwners(env);
    return json({ rows: [...owners.values()].map(row => ({ page_id: row.page_id, page_name: row.page_name || '', username: row.username, name: row.name || row.username })) });
  }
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
    if (url.pathname === '/api/page-owners') {
      const input = await usersBody(request);
      const pageId = String(input.pageId || '');
      if (!/^\d{5,32}$/.test(pageId)) throw userError('Invalid Page ID.');
      if (!input.username) {
        await userRun(env, 'DELETE FROM meta_page_owner WHERE page_id = ?', pageId);
        return json({ ok: true, page_id: pageId, username: '' });
      }
      const username = cleanUsername(input.username);
      if (!(await userRows(env, 'SELECT username FROM dashboard_users WHERE username = ?', username)).length) throw userError('Unknown username.', 404);
      const pageName = String(input.pageName || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
      await userRun(env, `INSERT INTO meta_page_owner (page_id, page_name, username, assigned_by, assigned_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (page_id) DO UPDATE SET page_name = excluded.page_name, username = excluded.username, assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at`,
        pageId, pageName, username, user.email, Date.now());
      return json({ ok: true, page_id: pageId, username });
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
