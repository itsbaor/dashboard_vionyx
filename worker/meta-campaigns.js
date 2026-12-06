const META_GRAPH = 'https://graph.facebook.com/v27.0/';
const META_COOKIE = '__Secure-vionyx_meta';
const META_AGE = 28800;
// App Secret signing. With META_APP_SECRET set, every Graph call carries appsecret_proof =
// HMAC-SHA256(token, App Secret). Once the app turns on "Require App Secret", a leaked token is
// useless without the secret. A token issued by another app (another BM's) fails the proof:
// it is remembered for the life of the worker and sent unsigned, so it keeps working.
let metaAppSecret = '';
const metaProofs = new Map(), metaForeign = new Set();
function metaUseSecret(env) { metaAppSecret = String(env?.META_APP_SECRET || '').trim(); }
// One token for every Business Manager: META_TOKEN, when set, stands in for META_MANAGE_TOKEN, META_SPEND_TOKEN and
// META_EXTRA_TOKENS. Those stay as they are, so deleting META_TOKEN goes back to them.
function metaSingleToken(env) {
  const token = String(env?.META_TOKEN || '').trim();
  return token ? { ...env, META_MANAGE_TOKEN: token, META_SPEND_TOKEN: token, META_EXTRA_TOKENS: '' } : env;
}
async function metaProof(token) {
  if (!metaAppSecret || !token || metaForeign.has(token)) return '';
  const cached = metaProofs.get(token);
  if (cached?.secret === metaAppSecret) return cached.proof;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(metaAppSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token)));
  const proof = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  if (metaProofs.size > 500) metaProofs.clear();
  metaProofs.set(token, { secret: metaAppSecret, proof });
  return proof;
}
const metaProofRejected = error => /appsecret_proof/i.test(String(error?.message || ''));
// fetch() for graph.facebook.com: signs the call, and if Meta says the proof does not match this
// token (another app's token), marks the token and sends the same call once more unsigned.
async function metaFetch(token, url, init) {
  const proof = await metaProof(token);
  if (proof) url.searchParams.set('appsecret_proof', proof);
  const response = await fetch(url, init);
  if (!proof || response.ok) return response;
  const payload = await response.clone().json().catch(() => ({}));
  if (!metaProofRejected(payload.error)) return response;
  metaForeign.add(token);
  url.searchParams.delete('appsecret_proof');
  return fetch(url, init);
}
// Which configured tokens the App Secret signs (this app) and which belong to another app.
// Labels only: no token or secret ever leaves the worker.
async function metaSecretCheck(env) {
  metaUseSecret(env);
  const tokens = (env.META_TOKEN ? [['META_TOKEN', env.META_MANAGE_TOKEN]] : [['META_MANAGE_TOKEN', env.META_MANAGE_TOKEN], ['META_SPEND_TOKEN', env.META_SPEND_TOKEN],
    ...metaExtraTokens(env).map((token, index) => ['META_EXTRA_TOKENS #' + (index + 1), token])]).filter(([, token]) => token);
  const seen = new Map(), rows = [];
  for (const [name, token] of tokens) {
    if (seen.has(token)) { rows.push({ name, result: 'same token as ' + seen.get(token) }); continue; }
    seen.set(token, name);
    if (!metaAppSecret) { rows.push({ name, result: 'not signed: META_APP_SECRET is not set' }); continue; }
    if (metaForeign.has(token)) { rows.push({ name, result: 'another app: sent unsigned' }); continue; }
    const url = new URL('me', META_GRAPH);
    url.searchParams.set('fields', 'id');
    url.searchParams.set('appsecret_proof', await metaProof(token));
    try {
      const response = await fetch(url, { headers: { authorization: 'Bearer ' + token, accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok && metaProofRejected(payload.error)) metaForeign.add(token);
      rows.push({ name, result: response.ok && payload.id ? 'signed: this app' : metaProofRejected(payload.error) ? 'another app: sent unsigned' : 'Meta error ' + (payload.error?.code || response.status) });
    } catch { rows.push({ name, result: 'Meta unreachable' }); }
  }
  // The Meta app each token was issued through: its App Secret is the one that signs that token.
  await Promise.all(rows.map(async row => {
    const token = tokens.find(([name]) => name === row.name)?.[1];
    if (!token || row.result.startsWith('same token')) return;
    try {
      const response = await metaFetch(token, new URL('app?fields=id,name', META_GRAPH), { headers: { authorization: 'Bearer ' + token, accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
      const app = await response.json().catch(() => ({}));
      if (response.ok && metaId(app.id)) row.app = { id: app.id, name: String(app.name || '').slice(0, 120) };
      else row.app_error = String(app.error?.message || 'HTTP ' + response.status).replaceAll(token, '[redacted]').slice(0, 200);
      // Same call without a proof: Meta refuses it only when the app has "Require App Secret" on.
      const bare = await fetch(new URL('me?fields=id', META_GRAPH), { headers: { authorization: 'Bearer ' + token, accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
      const answer = await bare.json().catch(() => ({}));
      row.require_app_secret = bare.ok && answer.id ? false : metaProofRejected(answer.error) ? true : 'unknown: ' + String(answer.error?.message || bare.status).replaceAll(token, '[redacted]').slice(0, 120);
    } catch {}
    // What the token may do and how many ad accounts it reaches (a fresh list, not the cached one).
    try {
      const granted = await metaGraph(token, 'me/permissions');
      row.permissions = (granted.data || []).filter(item => item.status === 'granted').map(item => String(item.permission)).filter(name => /^(ads_|business_)/.test(name)).sort();
    } catch (error) { row.permissions_error = String(error.message || error).replaceAll(token, '[redacted]').slice(0, 160); }
    try {
      const listed = await metaAllAccounts(token, true, false);
      row.ad_accounts = { total: listed.length, active: listed.filter(account => Number(account.account_status) === 1).length };
    } catch (error) { row.ad_accounts_error = String(error.message || error).replaceAll(token, '[redacted]').slice(0, 160); }
  }));
  return { secret_set: Boolean(metaAppSecret), tokens: rows };
}
const metaEncoder = new TextEncoder();
const metaError = (message, status = 400) => Object.assign(new Error(message), { status });
const metaId = value => /^\d{5,32}$/.test(String(value ?? '')) ? String(value) : '';
const metaList = value => Array.isArray(value) ? [...new Set(value.map(String))] : [];

function metaCookie(value, age = META_AGE) {
  return `${META_COOKIE}=${value}; Path=/api/meta; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;
}

function requestCookie(request, name) {
  return request.headers.get('cookie')?.split(';').map(item => item.trim())
    .find(item => item.startsWith(name + '='))?.slice(name.length + 1) || '';
}

async function metaKey(env) {
  const bytes = await crypto.subtle.digest('SHA-256', metaEncoder.encode('vionyx/meta/v1\0' + env.AUTH_SESSION_SECRET));
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function sealMeta(request, env, session) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = metaEncoder.encode(requestCookie(request, 'vionyx_session'));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData },
    await metaKey(env), metaEncoder.encode(JSON.stringify(session)));
  return base64url(iv) + '.' + base64url(new Uint8Array(ciphertext));
}

async function readMeta(request, env) {
  try {
    const [iv, ciphertext] = requestCookie(request, META_COOKIE).split('.');
    if (!iv || !ciphertext) return null;
    const additionalData = metaEncoder.encode(requestCookie(request, 'vionyx_session'));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64url(iv), additionalData },
      await metaKey(env), fromBase64url(ciphertext));
    const session = JSON.parse(new TextDecoder().decode(plain));
    return session.expires > Date.now() ? session : null;
  } catch {
    return null;
  }
}

const META_THROTTLE_HINTS = {
  4: `Meta (#4): the Meta app behind this token hit its hourly API limit, which is shared by everyone using that app. Wait about an hour and try again, or create a new token with your company's own app selected under Meta App instead of the default "Graph API Explorer".`,
  17: 'Meta (#17): this Meta account is making too many API calls. Wait a few minutes and try again.',
  32: 'Meta (#32): Meta is rate-limiting API calls for this Page. Wait a few minutes and try again.',
  613: 'Meta (#613): API calls are coming in too fast. Wait a few minutes and try again.'
};

// Meta reports how much of each rate limit is used in response headers. They say which access tier the app
// has, and how long a throttled ad account has to wait, so a copy waits exactly that long instead of guessing.
let metaLastUsage = null, metaLogDb = null, metaLogReady = null;
function metaUsage(headers) {
  const read = name => { try { return JSON.parse(headers.get(name) || 'null'); } catch { return null; } };
  const account = read('x-ad-account-usage'), business = read('x-business-use-case-usage'), app = read('x-app-usage');
  // Keyed by the object the limit belongs to: the ad account (its number) for ads_management.
  const cases = business ? Object.entries(business).flatMap(([key, list]) => (Array.isArray(list) ? list : []).filter(Boolean).map(item => ({ ...item, key }))) : [];
  const regainMinutes = Math.max(0, ...cases.map(item => Number(item.estimated_time_to_regain_access) || 0));
  const usage = {
    tier: account?.ads_api_access_tier || '',
    account_pct: Number(account?.acc_id_util_pct) || 0,
    reset_seconds: Number(account?.reset_time_duration) || 0,
    business: cases.map(item => ({ key: item.key, type: item.type, calls: item.call_count, cpu: item.total_cputime, time: item.total_time, regain_minutes: item.estimated_time_to_regain_access, tier: item.ads_api_access_tier })),
    app: app ? { calls: app.call_count, cpu: app.total_cputime, time: app.total_time } : null,
    regain_seconds: regainMinutes * 60
  };
  return account || business || app ? usage : null;
}
async function metaLogError(entry) {
  if (!metaLogDb) return;
  try {
    metaLogReady ||= metaLogDb.prepare('CREATE TABLE IF NOT EXISTS meta_error_log (at INTEGER NOT NULL, path TEXT, code INTEGER, subcode INTEGER, message TEXT, usage TEXT)').run();
    await metaLogReady;
    await metaLogDb.prepare('INSERT INTO meta_error_log (at, path, code, subcode, message, usage) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(Date.now(), entry.path, entry.code ?? null, entry.subcode ?? null, String(entry.message || '').slice(0, 300), JSON.stringify(entry.usage || null)).run();
    if (Math.random() < 0.05) await metaLogDb.prepare('DELETE FROM meta_error_log WHERE at < ?').bind(Date.now() - 7 * 86400000).run();
  } catch {
    metaLogReady = null;
  }
}
// Calls on an ad account count against that account's large Meta limit. Any other call (a Page, a video read by
// its ID, me) counts against the app's hourly limit: about 200 calls for a system-user token. Optional calls of
// that kind are skipped while the app is near its limit, so the calls that create campaigns keep working.
// The level Meta reports is shared by every worker instance through D1.
const META_APP_SOFT = 70, META_APP_BLOCK = 15 * 60000;
let metaApp = { pct: 0, at: 0, blocked: 0 }, metaAppRead = 0, metaAppSaved = null;
async function metaAppFlags() {
  await metaLogDb.prepare('CREATE TABLE IF NOT EXISTS meta_flags (key TEXT PRIMARY KEY, value TEXT NOT NULL)').run();
}
async function metaAppState() {
  if (metaLogDb && Date.now() - metaAppRead > 30000) {
    metaAppRead = Date.now();
    try {
      await metaAppFlags();
      const row = await metaLogDb.prepare("SELECT value FROM meta_flags WHERE key = 'app_usage'").first();
      const shared = row ? JSON.parse(row.value) : null;
      if (shared?.at > metaApp.at) metaApp = { ...metaApp, pct: shared.pct, at: shared.at };
      if (shared?.blocked > metaApp.blocked) metaApp.blocked = shared.blocked;
    } catch {}
  }
  return metaApp;
}
async function metaAppBusy() {
  const state = await metaAppState(), now = Date.now();
  return now < state.blocked || (now - state.at < META_APP_BLOCK && state.pct >= META_APP_SOFT);
}
async function metaAppNote(pct, blocked = 0) {
  const now = Date.now();
  metaApp = { pct: Number(pct) || 0, at: now, blocked: Math.max(metaApp.blocked, blocked) };
  // Saved when the level moves by 10 points or the app gets blocked, not on every call.
  if (!metaLogDb || (metaAppSaved && !blocked && Math.abs(metaAppSaved.pct - metaApp.pct) < 10 && now - metaAppSaved.at < 300000)) return;
  metaAppSaved = { ...metaApp };
  try {
    await metaAppFlags();
    await metaLogDb.prepare("INSERT OR REPLACE INTO meta_flags (key, value) VALUES ('app_usage', ?)").bind(JSON.stringify(metaApp)).run();
  } catch {}
}
function metaAppPublic() {
  const now = Date.now();
  return { pct: now - metaApp.at < 3600000 ? metaApp.pct : null, at: metaApp.at || null, blocked_until: metaApp.blocked > now ? metaApp.blocked : null };
}
function metaThrottle(message, usage) {
  const wait = Math.max(usage?.regain_seconds || 0, usage?.reset_seconds || 0);
  const error = metaError(message + (wait ? ` Meta allows retries again in about ${Math.ceil(wait / 60)} min.` : ''), 429);
  error.retryAfter = Math.min(3600, Math.max(30, wait || 60));
  return error;
}

// Each ad account has an hourly call limit (ads_management: 300 + 40 per active ad while the app is in Meta's
// development tier). Every answer says how much of it is used, so background jobs stop calling an account at
// META_ACCOUNT_SOFT % and come back later: they wait instead of piling up rate-limit errors, which Meta also
// counts against the app (the error rate decides the app's access tier). Shared by worker instances via D1.
const META_ACCOUNT_SOFT = 85, META_ACCOUNT_PAUSE = 5 * 60000, META_ACCOUNT_BLOCKED = 10 * 60000;
const metaAccountBusy = new Map();
async function metaAccountMark(account, until, pct) {
  const id = 'act_' + String(account).replace(/^act_/, '');
  if ((metaAccountBusy.get(id)?.until || 0) >= until) return;
  metaAccountBusy.set(id, { until, pct: Math.round(pct) });
  if (!metaLogDb) return;
  try {
    await metaAppFlags();
    await metaLogDb.prepare('INSERT OR REPLACE INTO meta_flags (key, value) VALUES (?, ?)').bind('busy:' + id, JSON.stringify({ until, pct: Math.round(pct) })).run();
  } catch {}
}
async function metaAccountNote(path, usage, throttled = false) {
  const now = Date.now(), own = /(?:^|\/)(act_\d+)/.exec(String(path))?.[1] || '';
  const cases = (usage?.business || []).filter(item => !item.type || item.type === 'ads_management');
  for (const item of cases) {
    const key = /^\d{5,32}$/.test(String(item.key || '')) ? item.key : cases.length === 1 && own ? own : '';
    if (!key) continue;
    const pct = Math.max(Number(item.calls) || 0, Number(item.cpu) || 0, Number(item.time) || 0);
    const regain = (Number(item.regain_minutes) || 0) * 60000;
    if (regain > 0 || pct >= 100) await metaAccountMark(key, now + Math.max(regain, META_ACCOUNT_BLOCKED), pct);
    else if (pct >= META_ACCOUNT_SOFT) await metaAccountMark(key, now + META_ACCOUNT_PAUSE, pct);
  }
  if (own && (usage?.account_pct || 0) >= META_ACCOUNT_SOFT) await metaAccountMark(own, now + META_ACCOUNT_PAUSE, usage.account_pct);
  if (own && throttled) await metaAccountMark(own, now + Math.max(META_ACCOUNT_BLOCKED, (usage?.regain_seconds || 0) * 1000), 100);
}
/** Milliseconds until jobs may call this ad account (or anything, when the app itself is blocked) again. */
function metaAccountWaitMs(account) {
  const now = Date.now();
  return Math.max(0, (metaAccountBusy.get(account)?.until || 0) - now, metaApp.blocked - now);
}
/** Same, after reading what other worker instances saw (D1). */
async function metaAccountWait(account) {
  if (metaLogDb) {
    try {
      await metaAppFlags();
      const row = await metaLogDb.prepare('SELECT value FROM meta_flags WHERE key = ?').bind('busy:' + account).first();
      const shared = row ? JSON.parse(row.value) : null;
      if (shared?.until > (metaAccountBusy.get(account)?.until || 0)) metaAccountBusy.set(account, shared);
    } catch {}
    await metaAppState();
  }
  return metaAccountWaitMs(account);
}
function metaAccountPct(account) { return metaAccountBusy.get(account)?.pct ?? null; }

async function metaGraph(token, path, { params = {}, body, timeout = 15000 } = {}) {
  const url = new URL(path, META_GRAPH);
  url.search = new URLSearchParams(params);
  const headers = { authorization: 'Bearer ' + token, accept: 'application/json' };
  if (body) headers['content-type'] = 'application/x-www-form-urlencoded';
  let response;
  try {
    response = await metaFetch(token, url, {
      // Workers with older compatibility settings reject redirect: 'error'.
      method: body ? 'POST' : 'GET', headers, redirect: 'manual',
      body: body && new URLSearchParams(Object.entries(body).map(([key, value]) =>
        [key, typeof value === 'object' ? JSON.stringify(value) : String(value)])),
      signal: AbortSignal.timeout(timeout)
    });
  } catch {
    throw metaError(body
      ? 'Could not reach Meta. Check the item in Ads Manager before resubmitting this change.'
      : 'Could not reach Meta. Wait a moment and try again.', 502);
  }
  if (response.status >= 300 && response.status < 400) {
    throw metaError('Meta returned an unexpected redirect. Try again later.', 502);
  }
  const payload = await response.json().catch(() => ({}));
  const usage = metaUsage(response.headers);
  if (usage) metaLastUsage = usage;
  if (usage?.app) await metaAppNote(usage.app.calls, payload.error?.code === 4 ? Date.now() + META_APP_BLOCK : 0);
  else if (payload.error?.code === 4) await metaAppNote(100, Date.now() + META_APP_BLOCK);
  await metaAccountNote(path, usage, [80000, 80003, 80004, 80014, 17, 613].includes(Number(payload.error?.code)));
  if (!response.ok || payload.error || !Object.keys(payload).length) {
    const error = payload.error || {};
    const message = String(error.message || '').replaceAll(token, '[redacted]').slice(0, 300);
    console.warn('Meta error', JSON.stringify({ path: url.pathname, http: response.status, code: error.code, subcode: error.error_subcode, type: error.type, message }));
    await metaLogError({ path: url.pathname.replace(/^\/v[\d.]+\//, '') + (body?.file_url ? ' (file_url)' : body?.upload_phase ? ` (${body.upload_phase})` : ''), code: error.code, subcode: error.error_subcode, message, usage });
    const throttled = META_THROTTLE_HINTS[error.code] || (error.code === 80004 && 'Meta (#80004): this ad account is being rate-limited. Wait a few minutes and try again.');
    if (throttled) throw metaThrottle(throttled, usage);
    const detail = String(error.error_user_msg || error.message || 'Meta rejected this request.')
      .replaceAll(token, '[redacted]').slice(0, 450);
    throw metaError(detail + (error.error_subcode ? ` (Meta ${error.error_subcode})` : ''),
      error.code === 190 ? 401 : response.status === 429 ? 429 : response.status >= 500 ? 502 : 400);
  }
  return payload;
}

async function metaGraphUpload(token, path, file) {
  const url = new URL(path, META_GRAPH);
  const body = new FormData();
  body.append(file.type.startsWith('video/') ? 'source' : 'filename', new Blob([await file.arrayBuffer()], { type: file.type }), file.name || 'upload');
  let response;
  try {
    response = await metaFetch(token, url, { method: 'POST', headers: { authorization: 'Bearer ' + token, accept: 'application/json' }, body, redirect: 'manual', signal: AbortSignal.timeout(60000) });
  } catch {
    throw metaError('Could not upload this file to Meta. Check the asset in Ads Manager before retrying.', 502);
  }
  if (response.status >= 300 && response.status < 400) throw metaError('Meta returned an unexpected upload redirect.', 502);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.error) {
    const error = payload.error || {};
    const detail = String(error.error_user_msg || error.message || 'Meta rejected this upload.').replaceAll(token, '[redacted]').slice(0, 450);
    throw metaError(detail, error.code === 190 ? 401 : response.status === 429 ? 429 : response.status >= 500 ? 502 : 400);
  }
  return payload;
}

const metaVideoRow = video => {
  const state = String(video?.status?.video_status || '');
  return { id: String(video?.id || ''), title: video?.title || '', thumb: video?.picture || '', length: Number(video?.length) || 0, state: state || 'unknown', ready: state === 'ready' };
};
// Graph v26 dropped the ?ids= batch read, so each video is read on its own, 5 at a time.
// A failed read is not a failed video: only Meta's own status 'error' marks a video as failed.
async function metaVideoStatus(token, ids, fields = 'status,picture,length,thumbnails{uri,is_preferred}') {
  const rows = [];
  for (let start = 0; start < ids.length; start += 5) {
    rows.push(...await Promise.all(ids.slice(start, start + 5).map(async id => {
      try {
        const video = await metaGraph(token, id, { params: { fields } });
        return { ...metaVideoRow({ ...video, id }), thumbnails: video?.thumbnails?.data || [] };
      } catch (error) {
        if ([401, 429, 503].includes(error.status)) throw error;
        return { ...metaVideoRow({ id, status: { video_status: 'unreadable' } }), error: error.message, thumbnails: [] };
      }
    })));
  }
  return rows;
}
// Polling many videos: one read of the account's newest videos covers most of them, so Meta's rate limit is not hit.
// Reading a video by its own ID counts against the app-wide Meta limit (about 200 calls an hour for a system user);
// reading the ad account's video list counts against that account's much larger limit. So the list comes first.
async function metaVideosFromAccount(token, account, ids, fields, pages = 4, accept = () => true) {
  const found = new Map();
  let after = '';
  for (let page = 0; page < pages && found.size < ids.length; page++) {
    const batch = await metaEdge(token, account + '/advideos', fields, after);
    for (const video of batch.rows) if (ids.includes(String(video.id)) && accept(video)) found.set(String(video.id), video);
    if (!batch.next) break;
    after = batch.next;
  }
  return found;
}
async function metaVideoPoll(token, account, ids) {
  const found = new Map([...await metaVideosFromAccount(token, account, ids, 'id,picture,length,status')].map(([id, video]) => [id, metaVideoRow(video)]));
  const rest = await metaAppBusy() ? [] : ids.filter(id => !found.has(id)).slice(0, 2);
  for (const video of await metaVideoStatus(token, rest, 'status,picture,length')) found.set(video.id, (({ thumbnails, ...row }) => row)(video));
  return ids.filter(id => found.has(id)).map(id => found.get(id));
}
// Videos must be processed before an ad can use them; each video's preferred Meta thumbnail is used unless one image was chosen for all.
async function metaVideoThumbnails(token, spec, account) {
  const listed = account ? await metaVideosFromAccount(token, account, spec.videos, 'id,picture,length,status,thumbnails{uri,is_preferred}', 4, video => video.thumbnails?.data?.length).catch(() => new Map()) : new Map();
  const fromList = [...listed.values()].map(video => ({ ...metaVideoRow(video), thumbnails: video.thumbnails.data }));
  const videos = fromList.concat(await metaVideoStatus(token, spec.videos.filter(id => !listed.has(String(id)))));
  const failed = videos.filter(video => video.state === 'error'), waiting = videos.filter(video => !video.ready && video.state !== 'error');
  if (failed.length) throw metaError(`Meta could not process ${failed.length} video${failed.length === 1 ? '' : 's'} (${failed.map(video => video.id).join(', ')}). Remove ${failed.length === 1 ? 'it' : 'them'} from this ad, or upload the file again.`, 409);
  if (waiting.length) throw metaError(`${waiting.length} video${waiting.length === 1 ? ' is' : 's are'} still processing on Meta. Try again in a few minutes.`, 409);
  for (const creative of spec.creatives) {
    const data = creative.object_story_spec.video_data;
    if (data.image_hash) continue;
    const video = videos.find(item => item.id === data.video_id);
    const uri = (video.thumbnails.find(item => item.is_preferred) || video.thumbnails[0])?.uri || video.thumb;
    if (!uri) throw metaError(`Video ${data.video_id} has no thumbnail yet. Choose a thumbnail image.`, 409);
    data.image_url = uri;
  }
}

// The Pages the token can use (me/accounts) cost calls of the app's small hourly limit, so the list is kept in
// D1 for 6 hours and shared by everyone using that token. Near the limit an older list is used rather than none.
const META_PAGES_TTL = 6 * 3600000, metaPagesMemo = new Map();
async function metaTokenPages(token, refresh = false) {
  const key = 'pages:' + await metaTeamKey(token);
  let cached = metaPagesMemo.get(key) || null;
  if (metaLogDb && !(cached && !refresh && Date.now() - cached.at < META_PAGES_TTL)) {
    try {
      await metaAppFlags();
      const row = await metaLogDb.prepare('SELECT value FROM meta_flags WHERE key = ?').bind(key).first();
      const stored = row ? JSON.parse(row.value) : null;
      if (stored && stored.at > (cached?.at || 0)) cached = stored;
    } catch {}
  }
  if (cached && ((!refresh && Date.now() - cached.at < META_PAGES_TTL) || await metaAppBusy())) return cached.rows;
  try {
    const rows = [];
    let after = '';
    for (let page = 0; page < 10; page++) {
      const batch = await metaEdge(token, 'me/accounts', 'id,name', after);
      rows.push(...batch.rows.map(row => ({ id: String(row.id), name: row.name || '' })));
      if (!batch.next) break;
      after = batch.next;
    }
    const fresh = { at: Date.now(), rows };
    metaPagesMemo.set(key, fresh);
    if (metaLogDb) await metaLogDb.prepare('INSERT OR REPLACE INTO meta_flags (key, value) VALUES (?, ?)').bind(key, JSON.stringify(fresh)).run().catch(() => {});
    return rows;
  } catch (error) {
    if (cached) return cached.rows;
    throw error;
  }
}
// The Pages one ad account can run ads for: the account's own list (its own Meta limit) plus the token's Pages.
async function metaAccountPages(token, account, refresh = false) {
  const own = [];
  let after = '';
  for (let page = 0; page < 3; page++) {
    const batch = await metaEdge(token, account + '/promote_pages', 'id,name', after);
    own.push(...batch.rows.map(row => ({ id: String(row.id), name: row.name || '' })));
    if (!batch.next) break;
    after = batch.next;
  }
  const shared = await metaTokenPages(token, refresh).catch(error => { if (own.length) return []; throw error; });
  const seen = new Set();
  return [...own, ...shared].filter(row => !seen.has(row.id) && seen.add(row.id));
}
async function metaPromotePages(token, account) {
  return new Set((await metaAccountPages(token, account)).map(row => row.id));
}
// A Page the account cannot list is read by its ID only while the app has room (some Business setups grant a
// Page without listing it); otherwise the reason is given straight away.
async function metaPageCheck(token, account, pageId, pages) {
  if (pages.has(String(pageId))) return;
  if (await metaAppBusy()) throw metaError(`Page ${pageId} is not one of the Pages ad account ${account} can advertise for. Pick another Page, or give the ad account access to it in Business Settings.`, 400);
  await metaGraph(token, String(pageId), { params: { fields: 'id' } });
}
async function metaEdge(token, path, fields, after = '') {
  const params = { fields, limit: 100 };
  if (after) params.after = after;
  const result = await metaGraph(token, path, { params });
  return { rows: result.data || [], next: result.paging?.next ? result.paging.cursors?.after || '' : '' };
}

async function metaBody(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw metaError('Expected a JSON request.', 415);
  }
  if (Number(request.headers.get('content-length') || 0) > 20000) throw metaError('Request too large.', 413);
  const source = await request.text();
  if (source.length > 20000) throw metaError('Request too large.', 413);
  try {
    const data = JSON.parse(source);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw metaError('Invalid request.');
  }
}

function metaText(value, max, label, optional = false) {
  const text = String(value ?? '').trim();
  if ((!text && !optional) || text.length > max) throw metaError(`Check ${label} (maximum ${max} characters).`);
  return text;
}

function metaDate(value, label) {
  if (!value) return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw metaError(`Check ${label}.`);
  }
  return value;
}

function metaAmount(value, label) {
  if (!/^\d{1,12}$/.test(String(value ?? '')) || Number(value) <= 0) throw metaError(`Check ${label}.`);
  return String(Number(value));
}

const META_GOALS = new Set(['APP_INSTALLS', 'OFFSITE_CONVERSIONS', 'VALUE', 'LINK_CLICKS']);
const META_EVENTS = new Set(['PURCHASE', 'COMPLETE_REGISTRATION', 'START_TRIAL', 'SUBSCRIBE', 'CONTENT_VIEW', 'AD_IMPRESSION']);
const META_PLACEMENTS = new Set(['facebook', 'instagram', 'audience_network', 'messenger']);
const META_CATEGORY = new Set(['CREDIT', 'EMPLOYMENT', 'HOUSING', 'ISSUES_ELECTIONS_POLITICS', 'FINANCIAL_PRODUCTS_SERVICES']);
const META_FIELDS = {
  campaign: 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,account_id',
  adset: 'id,name,status,effective_status,optimization_goal,daily_budget,lifetime_budget,bid_amount,bid_strategy,start_time,end_time,targeting,account_id,campaign_id',
  ad: 'id,name,status,effective_status,account_id,adset_id,campaign_id'
};

async function metaAccount(token, account) {
  if (!/^act_\d{5,32}$/.test(account || '')) throw metaError('Select a Meta ad account.');
  const data = await metaGraph(token, account, { params: { fields: 'id,account_status,currency' } });
  if (data.id !== account || Number(data.account_status) !== 1) throw metaError('This ad account is unavailable or disabled.', 403);
  return data;
}

async function metaEntity(token, account, id, type) {
  if (!metaId(id) || !Object.hasOwn(META_FIELDS, type)) throw metaError('Select a campaign item.');
  const entity = await metaGraph(token, id, { params: { fields: META_FIELDS[type] } });
  if ('act_' + entity.account_id !== account) throw metaError('This item belongs to another account.', 403);
  return entity;
}

const META_PACKAGE = /^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/;

function metaAndroidApp(app) {
  if (!metaId(app?.id)) return null;
  let packageName = '';
  try { packageName = new URL(app.object_store_urls?.google_play || '').searchParams.get('id') || ''; } catch {}
  if (!META_PACKAGE.test(packageName)) return null;
  return {
    id: String(app.id), name: String(app.name || app.id).slice(0, 200), package: packageName,
    storeUrl: 'https://play.google.com/store/apps/details?id=' + packageName
  };
}

function metaCampaignSpec(form) {
  const name = metaText(form.name, 200, 'campaign name');
  const adsetName = metaText(form.adsetName, 200, 'ad set name', true) || name;
  const adName = metaText(form.adName, 200, 'ad name', true);
  // Each ad is named after its media file (as in the library), so a winning ad can be found again by file.
  const fileNames = Array.isArray(form.creativeNames) ? form.creativeNames.map(item => String(item ?? '').trim().slice(0, 200)) : [];
  // A name typed for one ad (in the builder tree) wins over the ad set's ad name and the file name.
  const ownNames = Array.isArray(form.adNames) ? form.adNames.map(item => String(item ?? '').trim().slice(0, 200)) : [];
  const nameAt = (index, total) => ownNames[index] || (adName ? (total > 1 ? `${adName} | ${index + 1}` : adName) : fileNames[index] || (total > 1 ? `${name} | ${index + 1}` : name));
  const goal = String(form.goal);
  const appId = metaId(form.appId);
  if (!appId || !META_GOALS.has(goal)) throw metaError('Select an app and a supported performance goal.');
  let store;
  try { store = new URL(form.storeUrl); } catch { throw metaError('Enter a valid Google Play URL.'); }
  if (store.origin !== 'https://play.google.com' || store.pathname !== '/store/apps/details'
    || !META_PACKAGE.test(store.searchParams.get('id') || '')) {
    throw metaError('Enter a Google Play app details URL.');
  }
  const countries = metaList(form.countries).map(item => item.toUpperCase());
  const excludedCountries = metaList(form.excludedCountries === undefined ? ['SG', 'TW'] : form.excludedCountries).map(item => item.toUpperCase());
  if (countries.length > 70 || excludedCountries.length > 70 || [...countries, ...excludedCountries].some(item => !/^[A-Z]{2}$/.test(item))) {
    throw metaError('Enter ISO country codes such as VN, US or GB.');
  }
  const min = Number(form.ageMin), max = Number(form.ageMax);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 18 || max > 65 || max < min) {
    throw metaError('Choose an age range between 18 and 65.');
  }
  const placements = metaList(form.placements);
  if (placements.some(item => !META_PLACEMENTS.has(item))) throw metaError('Invalid placement.');
  const categories = metaList(form.categories);
  if (categories.some(item => !META_CATEGORY.has(item))) throw metaError('Invalid special ad category.');
  const gender = String(form.gender || '');
  if (!['', '1', '2'].includes(gender)) throw metaError('Invalid gender targeting.');
  const locales = metaList(form.locales).map(Number);
  if (locales.length > 50 || locales.some(item => !Number.isInteger(item) || item <= 0)) throw metaError('Invalid language selection.');
  const targeting = {
    geo_locations: countries.length ? { countries } : { country_groups: ['worldwide'] },
    ...(excludedCountries.length && { excluded_geo_locations: { countries: excludedCountries } }),
    age_min: min, age_max: max, user_os: ['Android'], device_platforms: ['mobile'],
    ...(gender && { genders: [Number(gender)] }),
    ...(locales.length && { locales }),
    ...(placements.length && { publisher_platforms: placements }),
    ...(form.advantageAudience === true && { targeting_automation: { advantage_audience: 1 } })
  };
  const start = metaDate(form.start, 'start time'), end = metaDate(form.end, 'end time');
  if (end && Date.parse(end) <= Math.max(Date.now(), start ? Date.parse(start) : 0)) {
    throw metaError('End time must follow the start time and be in the future.');
  }
  if (!['adset', 'campaign'].includes(form.budgetLevel) || !['daily_budget', 'lifetime_budget'].includes(form.budgetType)) {
    throw metaError('Select a supported budget type.');
  }
  if (form.budgetType === 'lifetime_budget' && !end) throw metaError('Set an end time for lifetime budget.');
  const budget = { [form.budgetType]: metaAmount(form.budget, 'budget') };
  const strategy = String(form.bidStrategy);
  if (!['LOWEST_COST_WITHOUT_CAP', 'LOWEST_COST_WITH_BID_CAP', 'LOWEST_COST_WITH_MIN_ROAS'].includes(strategy)) throw metaError('Select a supported bid strategy.');
  if (strategy === 'LOWEST_COST_WITH_MIN_ROAS' && goal !== 'VALUE') throw metaError('Minimum ROAS requires the Target ROAS (value) goal.');
  if (strategy === 'LOWEST_COST_WITH_BID_CAP' && goal === 'VALUE') throw metaError('Bid cap is not available with the value goal. Use Highest value or Minimum ROAS.');
  if (form.budgetLevel === 'campaign' && strategy !== 'LOWEST_COST_WITHOUT_CAP') throw metaError('Use ad set budget for bid cap or minimum ROAS.');
  const targetRoas = strategy === 'LOWEST_COST_WITH_MIN_ROAS' ? Number(form.targetRoas) : 0;
  if (strategy === 'LOWEST_COST_WITH_MIN_ROAS' && (!Number.isFinite(targetRoas) || targetRoas < 0.1 || targetRoas > 100)) throw metaError('Enter a minimum ROAS between 0.1x and 100x.');
  const promoted = { application_id: appId, object_store_url: store.toString() };
  if (goal === 'OFFSITE_CONVERSIONS' || goal === 'VALUE') {
    if (!META_EVENTS.has(form.event)) throw metaError('Select an app event.');
    promoted.custom_event_type = form.event;
  }
  const campaign = { name, objective: 'OUTCOME_APP_PROMOTION', status: 'PAUSED', special_ad_categories: categories };
  if (categories.length && countries.length) campaign.special_ad_category_country = countries;
  if (form.budgetLevel === 'campaign') Object.assign(campaign, budget, { bid_strategy: strategy });
  else campaign.is_adset_budget_sharing_enabled = false;
  const adset = {
    name: adsetName, status: 'ACTIVE', destination_type: 'APP', billing_event: 'IMPRESSIONS',
    optimization_goal: goal, promoted_object: promoted, targeting,
    ...(start && { start_time: start }), ...(end && { end_time: end })
  };
  if (form.budgetLevel === 'adset') Object.assign(adset, budget, { bid_strategy: strategy });
  if (strategy === 'LOWEST_COST_WITH_BID_CAP') adset.bid_amount = metaAmount(form.bid, 'bid cap');
  if (strategy === 'LOWEST_COST_WITH_MIN_ROAS') adset.bid_constraints = { roas_average_floor: Math.round(targetRoas * 10000) };
  const beneficiary = metaText(form.beneficiary, 200, 'beneficiary', true);
  const payer = metaText(form.payer, 200, 'payer', true);
  if (beneficiary) adset.dsa_beneficiary = beneficiary;
  if (payer) adset.dsa_payor = payer;
  const clickWindow = Number(form.clickWindow || 0);
  const viewWindow = Number(form.viewWindow || 0);
  if (![0, 1, 7].includes(clickWindow) || ![0, 1].includes(viewWindow)) throw metaError('Invalid attribution window.');
  if (clickWindow) {
    adset.attribution_spec = [{ event_type: 'CLICK_THROUGH', window_days: clickWindow }];
    if (viewWindow) adset.attribution_spec.push({ event_type: 'VIEW_THROUGH', window_days: viewWindow });
  }
  const creativeId = metaId(form.creativeId);
  let creatives = [];
  if (form.media === 'existing' && !creativeId) throw metaError('Select an existing creative.');
  if (form.media !== 'existing') {
    const pageId = metaId(form.pageId);
    if (!pageId) throw metaError('Select a Facebook Page.');
    if (form.instagramId && !metaId(form.instagramId)) throw metaError('Invalid Instagram user ID.');
    const message = metaText(form.message, 2000, 'primary text');
    const headline = metaText(form.headline, 250, 'headline', true);
    const description = metaText(form.description, 250, 'description', true);
    const callToAction = { type: 'INSTALL_MOBILE_APP', value: { link: store.toString() } };
    const story = { page_id: pageId, ...(form.instagramId && { instagram_user_id: String(form.instagramId) }) };
    if (form.media === 'video') {
      const videos = metaList(form.videoIds).map(metaId);
      const imageHash = String(form.thumbnailHash || '');
      if (!videos.length || videos.length > 50 || videos.some(video => !video)) throw metaError('Select between 1 and 50 videos.');
      if (imageHash && !/^[a-f0-9]{16,64}$/i.test(imageHash)) throw metaError('Choose a valid thumbnail image.');
      creatives = videos.map((video, index) => ({ name: nameAt(index, videos.length), object_story_spec: { ...story, video_data: { video_id: video, ...(imageHash && { image_hash: imageHash }), message, ...(headline && { title: headline }), link_description: description, call_to_action: callToAction } } }));
    } else if (form.media === 'image') {
      const hashes = metaList(form.imageHashes).filter(hash => /^[a-f0-9]{16,64}$/i.test(hash));
      if (!hashes.length || hashes.length > 50) throw metaError('Select between 1 and 50 image assets.');
      creatives = hashes.map((hash, index) => ({ name: nameAt(index, hashes.length), object_story_spec: { ...story, link_data: { image_hash: hash, link: store.toString(), message, ...(headline && { name: headline }), description, call_to_action: callToAction } } }));
    } else throw metaError('Select a creative format.');
  }
  return { campaign, adset, adName: adName || name, nameAt, creatives, creativeId: form.media === 'existing' ? creativeId : '', videos: form.media === 'video' ? metaList(form.videoIds).map(metaId) : [] };
}

// Runs fn over items with at most `limit` in flight; results keep the input order. Every started call is
// awaited before the first error is thrown, so `created` lists everything that reached Meta.
async function metaPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0, failure = null;
  const worker = async () => {
    while (next < items.length && !failure) {
      const index = next++;
      try { results[index] = await fn(items[index], index); } catch (error) { failure ||= error; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure;
  return results;
}

// --- Campaigns screen: every campaign the team token can reach, across all ad accounts ---------------------
// Accounts are listed once (30 min). Live campaigns come from each account's /campaigns edge through Graph batch
// requests (50 per call), which count against each ad account's own limit rather than the app's hourly limit.
const META_LIVE_STATUSES = ['ACTIVE', 'IN_PROCESS', 'WITH_ISSUES'];
const META_OVERVIEW_FIELDS = 'id,name,status,effective_status,daily_budget,lifetime_budget,bid_strategy,account_id,created_time,promoted_object,'
  + 'adsets.limit(25){id,name,status,effective_status,daily_budget,lifetime_budget,bid_strategy,bid_amount,promoted_object}';
// Enough of a campaign to tell which app it promotes (see metaPromotedPackage).
const META_APP_FIELDS = 'id,name,account_id,promoted_object,adsets.limit(5){promoted_object}';
// The Play Store package a campaign promotes: Meta keeps it on the ad sets (on the campaign itself for Advantage+ app campaigns).
function metaPromotedPackage(item) {
  for (const object of [item?.promoted_object, ...(item?.adsets?.data || []).map(set => set?.promoted_object)]) {
    let packageName = '';
    try { packageName = new URL(object?.object_store_url || '').searchParams.get('id') || ''; } catch {}
    if (META_PACKAGE.test(packageName)) return packageName;
  }
  return '';
}
const metaOverviewCache = new Map(), metaNoAccess = new Map();
async function metaKeyed(token, prefix) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('vionyx-' + prefix + ':' + token)));
  return prefix + ':' + [...digest.slice(0, 12)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
async function metaCached(key, ttl, load, fresh = false) {
  const hit = metaOverviewCache.get(key);
  // A forced refresh still reuses an answer under 30 seconds old.
  if (hit?.value && hit.until > Date.now() && (!fresh || hit.until - ttl > Date.now() - 30000)) return hit.value;
  if (hit?.pending) return hit.pending;
  const pending = load();
  metaOverviewCache.set(key, { ...hit, pending });
  try {
    const value = await pending;
    metaOverviewCache.set(key, { value, until: Date.now() + ttl });
    return value;
  } catch (error) {
    // Meta busy or rate-limited: keep serving the last answer rather than failing the whole screen.
    if (hit?.value) { metaOverviewCache.set(key, { value: hit.value, until: Date.now() + 60000 }); return hit.value; }
    metaOverviewCache.delete(key);
    throw error;
  }
}
// The token's ad accounts. Meta refuses the whole me/adaccounts list (#80004) while any one account is
// rate-limited, so the list must not depend on a live call: the last good list is shared through D1 (fresh for
// 30 minutes across all worker instances), and when Meta refuses and nothing is stored, the accounts the spend
// sync knows stand in.
async function metaFlag(key) {
  if (!metaLogDb) return null;
  try {
    await metaAppFlags();
    const row = await metaLogDb.prepare('SELECT value FROM meta_flags WHERE key = ?').bind(key).first();
    return row ? JSON.parse(row.value) : null;
  } catch { return null; }
}
// refresh (the Refresh button) reads Meta again unless the shared list is under 2 minutes old: new access granted
// in Business Manager shows up at once.
async function metaAllAccounts(token, refresh = false, fallback = true) {
  return metaCached(await metaKeyed(token, 'accounts'), 600000, async () => {
    const key = 'accounts:' + await metaTeamKey(token);
    const stored = await metaFlag(key);
    if (stored?.rows?.length && Date.now() - stored.at < (refresh ? 120000 : 1800000)) return stored.rows;
    try {
      const rows = [];
      let after = '';
      for (let page = 0; page < 20; page++) {
        const batch = await metaEdge(token, 'me/adaccounts', 'id,name,account_status,currency,timezone_name', after);
        rows.push(...batch.rows);
        if (!batch.next || batch.next === after) break;
        after = batch.next;
      }
      if (metaLogDb && rows.length) await metaLogDb.prepare('INSERT OR REPLACE INTO meta_flags (key, value) VALUES (?, ?)').bind(key, JSON.stringify({ at: Date.now(), rows })).run().catch(() => {});
      return rows;
    } catch (error) {
      if (stored?.rows?.length) return stored.rows;
      if (!fallback) throw error;
      const known = metaLogDb ? await metaLogDb.prepare('SELECT account_id, account_name, account_tz, currency FROM meta_spend_sync').all().then(result => result.results || []).catch(() => []) : [];
      if (known.length) return known.map(row => ({ id: String(row.account_id).startsWith('act_') ? String(row.account_id) : 'act_' + row.account_id, name: row.account_name || '', account_status: 1, currency: row.currency || 'USD', timezone_name: row.account_tz || '' }));
      throw error;
    }
  }, refresh);
}
async function metaBatch(token, urls, nodes = false) {
  const chunks = [];
  for (let index = 0; index < urls.length; index += 50) chunks.push(urls.slice(index, index + 50));
  const answers = await metaPool(chunks, 4, chunk => metaGraph(token, '', {
    body: { batch: chunk.map(relative => ({ method: 'GET', relative_url: relative })), include_headers: false }, timeout: 45000
  }).then(result => Array.isArray(result) ? result : [], error => chunk.map(() => ({ code: error.status || 502, body: JSON.stringify({ error: { message: error.message } }) }))));
  return answers.flat().map(item => {
    let body = {};
    try { body = JSON.parse(item?.body || '{}'); } catch {}
    if (nodes && item?.code === 200 && !body.error && !body.data) return { node: body };
    return item?.code === 200 && !body.error ? { data: body.data || [] } : { error: String(body.error?.message || 'Meta did not answer for this account.').slice(0, 200) };
  });
}
function metaOverviewRow(item, account) {
  return {
    id: String(item.id), name: item.name || '', status: item.status || '', effective_status: item.effective_status || '',
    daily_budget: item.daily_budget || '', lifetime_budget: item.lifetime_budget || '', bid_strategy: item.bid_strategy || '',
    created_time: item.created_time || '', app_package: metaPromotedPackage(item), account: account.id, account_name: account.name || account.id, currency: account.currency || 'USD',
    adsets: (item.adsets?.data || []).map(set => ({
      id: String(set.id), name: set.name || '', status: set.status || '', effective_status: set.effective_status || '',
      daily_budget: set.daily_budget || '', lifetime_budget: set.lifetime_budget || '', bid_strategy: set.bid_strategy || '', bid_amount: set.bid_amount || ''
    }))
  };
}
function metaIdRequests(found, byId) {
  const groups = new Map();
  for (const row of found) if (byId.has(row.account_id)) groups.set(row.account_id, [...new Set([...(groups.get(row.account_id) || []), String(row.campaign_id)])]);
  const urls = [], owners = [];
  for (const [account, list] of groups) for (let index = 0; index < list.length; index += 50) {
    urls.push(`${account}/campaigns?fields=${encodeURIComponent(META_OVERVIEW_FIELDS)}&limit=50&filtering=${encodeURIComponent(JSON.stringify([{ field: 'id', operator: 'IN', value: list.slice(index, index + 50) }]))}`);
    owners.push(byId.get(account));
  }
  return { urls, owners };
}
async function metaOverview(env, token, params, listed = null) {
  const refresh = params.get('fresh') === '1';
  const all = listed || await metaAllAccounts(token, refresh);
  const accounts = all.filter(account => Number(account.account_status) === 1);
  const byId = new Map(accounts.map(account => [account.id, account])), allById = new Map(all.map(account => [account.id, account]));
  // A campaign in a disabled, unpaid or closed ad account is reachable but cannot run: say so instead of "no access".
  const blockedRow = (id, account) => ({ id, account: account.id, account_name: account.name || account.id, account_status: Number(account.account_status) });
  const ids = [...new Set(String(params.get('ids') || '').split(','))].map(metaId).filter(Boolean).slice(0, 300);
  if (ids.length) {
    // Campaigns outside the live list (paused, but with numbers in the chosen period): their ad account comes
    // from the Meta spend sync, then each account is asked for exactly those IDs.
    const found = env.DB ? await env.DB.prepare(`SELECT account_id, campaign_id FROM meta_spend_campaign WHERE campaign_id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids).all().then(result => result.results || []).catch(() => []) : [];
    const { urls, owners } = metaIdRequests(found, byId);
    // Campaigns the spend sync never saw (its token reads fewer accounts) are read one by one.
    const known = new Set(found.map(row => String(row.campaign_id)));
    // "No access" is remembered per token: another Business Manager's token may still reach the campaign.
    const scope = await metaKeyed(token, 'none') + ':';
    for (const [key, until] of metaNoAccess) if (until < Date.now() || refresh) metaNoAccess.delete(key);
    const direct = ids.filter(id => !known.has(id) && !metaNoAccess.has(scope + id)).slice(0, 100);
    const answers = await metaBatch(token, [...urls, ...direct.map(id => `${id}?fields=${encodeURIComponent(META_OVERVIEW_FIELDS)}`)], true);
    const rows = answers.flatMap((answer, index) => index < urls.length
      ? (answer.data || []).map(item => metaOverviewRow(item, owners[index]))
      : answer.node && byId.has('act_' + answer.node.account_id) ? [metaOverviewRow(answer.node, byId.get('act_' + answer.node.account_id))] : []);
    const blocked = [];
    for (const row of found) if (!byId.has(row.account_id) && allById.has(row.account_id)) blocked.push(blockedRow(String(row.campaign_id), allById.get(row.account_id)));
    answers.forEach((answer, index) => { const account = index >= urls.length && answer.node && allById.get('act_' + answer.node.account_id); if (account && !byId.has(account.id)) blocked.push(blockedRow(String(answer.node.id), account)); });
    const blockedIds = new Set(blocked.map(item => item.id));
    // Only IDs actually asked count as unreachable; the rest are asked on a later call.
    const asked = new Set([...known, ...direct, ...ids.filter(id => metaNoAccess.has(scope + id))]);
    const missing = ids.filter(id => asked.has(id) && !blockedIds.has(id) && !rows.some(row => row.id === id));
    for (const id of missing) metaNoAccess.set(scope + id, Date.now() + 1800000);
    return { rows, missing, blocked };
  }
  const fresh = params.get('fresh') === '1';
  const edge = typeof caches !== 'undefined' ? caches.default : null;
  const edgeKey = edge && new Request('https://meta-cache.vionyx.internal/overview/' + await metaKeyed(token, 'overview'));
  const edgeHit = edge ? await edge.match(edgeKey).then(response => response && response.json()).catch(() => null) : null;
  const age = edgeHit ? Date.now() - Date.parse(edgeHit.generated_at) : Infinity;
  if (age < (fresh ? 60000 : 300000)) return edgeHit;
  let value;
  try {
    value = await metaOverviewLoad(env, token, accounts, byId, fresh);
  } catch (error) {
    if (edgeHit) return edgeHit;
    throw error;
  }
  // Kept 30 minutes so a busy Meta still gets the last answer; it counts as current for 5 minutes.
  if (edge && value.rows.length) await edge.put(edgeKey, new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=1800' } })).catch(() => {});
  return value;
}
// After a change on Meta the next overview must be read again, in this instance and at the edge.
async function metaOverviewForget(token) {
  const key = await metaKeyed(token, 'overview');
  metaOverviewCache.delete(key);
  if (typeof caches !== 'undefined') await caches.default.delete(new Request('https://meta-cache.vionyx.internal/overview/' + key)).catch(() => {});
}
function metaOverviewLoad(env, token, accounts, byId, fresh) {
  return metaKeyed(token, 'overview').then(key => metaCached(key, 300000, async () => {
    const live = encodeURIComponent(JSON.stringify(META_LIVE_STATUSES));
    // Campaigns made on the dashboard in the last 7 days are listed too: they start paused, and the UA
    // turns them on from the Campaigns screen.
    const recent = env.DB ? await env.DB.prepare("SELECT DISTINCT account_id, campaign_id FROM meta_activity WHERE action = 'create' AND created_at > ? AND campaign_id IS NOT NULL LIMIT 500")
      .bind(Date.now() - 7 * 86400000).all().then(result => result.results || []).catch(() => []) : [];
    const extra = metaIdRequests(recent, byId);
    const answers = await metaBatch(token, [...accounts.map(account => `${account.id}/campaigns?fields=${encodeURIComponent(META_OVERVIEW_FIELDS)}&limit=200&effective_status=${live}`), ...extra.urls]);
    const rows = new Map(), failed = [];
    answers.forEach((answer, index) => {
      const account = index < accounts.length ? accounts[index] : extra.owners[index - accounts.length];
      if (answer.error) { if (index < accounts.length) failed.push({ account: account.id, name: account.name || '', error: answer.error }); }
      else for (const item of answer.data) rows.set(String(item.id), metaOverviewRow(item, account));
    });
    return { rows: [...rows.values()], accounts: accounts.length, failed, generated_at: new Date().toISOString() };
  }, fresh));
}
// Everything needed to copy a campaign into the create form: the first ad set's setup and each ad's creative.
async function metaSource(token, account, id) {
  if (!metaId(id)) throw metaError('Select a campaign.');
  const data = await metaGraph(token, id, { params: { fields: [
    'id,name,objective,special_ad_categories,daily_budget,lifetime_budget,bid_strategy,account_id',
    'adsets.limit(1){name,optimization_goal,promoted_object,targeting,bid_strategy,bid_amount,bid_constraints,attribution_spec,daily_budget,lifetime_budget,start_time,end_time}',
    'ads.limit(50){name,status,creative{id,name,object_story_spec,video_id,image_hash,thumbnail_url}}'
  ].join(',') } });
  if ('act_' + data.account_id !== account) throw metaError('This campaign belongs to another account.', 403);
  const adset = data.adsets?.data?.[0] || null;
  const ads = (data.ads?.data || []).filter(ad => ad.status !== 'DELETED' && ad.status !== 'ARCHIVED').map(ad => {
    const spec = ad.creative?.object_story_spec || {};
    const video = spec.video_data || null, link = spec.link_data || null;
    return {
      name: ad.name || '', creative: ad.creative?.id || '', thumb: ad.creative?.thumbnail_url || '',
      video_id: video?.video_id || ad.creative?.video_id || '', image_hash: video ? '' : link?.image_hash || ad.creative?.image_hash || '',
      thumbnail_hash: video?.image_hash || '', page_id: spec.page_id || '', instagram_id: spec.instagram_user_id || '',
      message: video?.message || link?.message || '', headline: video?.title || link?.name || '', description: video?.link_description || link?.description || ''
    };
  });
  return {
    campaign: { id: data.id, name: data.name || '', special_ad_categories: data.special_ad_categories || [], daily_budget: data.daily_budget || '', lifetime_budget: data.lifetime_budget || '', bid_strategy: data.bid_strategy || '' },
    adset, ads
  };
}

const metaWrites = new Map();
async function metaRunOnce(session, id, operation) {
  if (!/^[0-9a-f-]{36}$/i.test(id || '')) throw metaError('Invalid submission ID.');
  const now = Date.now(), key = session.id + ':' + id;
  for (const [item, entry] of metaWrites) if (entry.until < now) metaWrites.delete(item);
  if (metaWrites.has(key)) return metaWrites.get(key).result;
  if (metaWrites.size >= 500) throw metaError('Too many outstanding writes. Wait before retrying.', 429);
  const entry = { until: now + 600000, result: Promise.resolve().then(operation) };
  metaWrites.set(key, entry);
  return entry.result;
}

async function metaCreate(session, account, input) {
  const spec = metaCampaignSpec(input);
  const token = session.token;
  const created = {};
  try {
    if (spec.creatives.length) {
      await metaPageCheck(token, account, spec.creatives[0].object_story_spec.page_id, await metaPromotePages(token, account));
      if (spec.videos.length) await metaVideoThumbnails(token, spec, account);
    } else {
      const existing = await metaGraph(token, spec.creativeId, { params: { fields: 'id,account_id' } });
      if ('act_' + existing.account_id !== account) throw metaError('Creative belongs to another ad account.', 403);
    }
    const campaign = await metaGraph(token, account + '/campaigns', { body: spec.campaign });
    if (!metaId(campaign.id)) throw metaError('Meta did not return a campaign ID. Check Ads Manager before retrying.', 502);
    created.campaign = campaign.id;
    const adset = await metaGraph(token, account + '/adsets', { body: { ...spec.adset, campaign_id: campaign.id } });
    if (!metaId(adset.id)) throw metaError('Meta did not return an ad set ID.', 502);
    created.adset = adset.id;
    const creativeIds = spec.creativeId ? [spec.creativeId] : [];
    created.creatives = [];
    created.ads = [];
    if (!spec.creativeId) {
      const ids = await metaPool(spec.creatives, 5, async creative => {
        const result = await metaGraph(token, account + '/adcreatives', { body: creative });
        if (!metaId(result.id)) throw metaError('Meta did not return a creative ID.', 502);
        created.creatives.push(result.id);
        return result.id;
      });
      creativeIds.push(...ids);
    }
    const names = spec.creativeId ? [spec.adName] : spec.creatives.map(creative => creative.name);
    await metaPool(creativeIds, 5, async (creativeId, index) => {
      const ad = await metaGraph(token, account + '/ads', {
        body: { name: names[index] || spec.nameAt(index, creativeIds.length), adset_id: adset.id, creative: { creative_id: creativeId }, status: 'ACTIVE' }
      });
      if (!metaId(ad.id)) throw metaError('Meta did not return an ad ID.', 502);
      created.ads.push(ad.id);
      return ad.id;
    });
    return { created, status: 'PAUSED', adCount: creativeIds.length };
  } catch (error) {
    return { error: error.message, created, httpStatus: error.status || 502 };
  }
}

async function metaUpdate(session, account, input, guard = null) {
  const { type, id, action } = input;
  const entity = await metaEntity(session.token, account, id, type);
  if (guard) await guard(type === 'campaign' ? String(entity.id || id) : String(entity.campaign_id || ''));
  const body = {};
  if (action === 'status') {
    if (!['ACTIVE', 'PAUSED'].includes(input.status) || input.confirm !== true) throw metaError('Confirm the status change.');
    body.status = input.status;
  } else if (action === 'edit') {
    if (input.name !== undefined) body.name = metaText(input.name, 200, 'name');
    if (input.budget !== undefined && type !== 'ad') {
      const field = Number(entity.daily_budget) > 0 ? 'daily_budget' : Number(entity.lifetime_budget) > 0 ? 'lifetime_budget' : '';
      if (!field) throw metaError('This item has no budget. Update the level where the budget is set.');
      body[field] = metaAmount(input.budget, 'budget');
    }
    if (type === 'adset') {
      if (input.bid !== undefined) {
        if (!['LOWEST_COST_WITH_BID_CAP', 'COST_CAP'].includes(entity.bid_strategy) || Number(entity.bid_amount) <= 0) {
          throw metaError('The ad set does not have an editable bid amount.');
        }
        body.bid_amount = metaAmount(input.bid, 'bid cap');
      }
      const start = input.start === undefined ? '' : metaDate(input.start, 'start time');
      const end = input.end === undefined ? '' : metaDate(input.end, 'end time');
      const existingStart = Date.parse(entity.start_time || '');
      const existingEnd = Date.parse(entity.end_time || '');
      if (input.start !== undefined) {
        if (!start || !Number.isFinite(existingStart) || existingStart <= Date.now() || Date.parse(start) <= Date.now()
          || (Number.isFinite(existingEnd) && !end && Date.parse(start) >= existingEnd)) {
          throw metaError('Set a future start before the end. Meta cannot reschedule an ad set that already started.');
        }
        body.start_time = start;
      }
      if (input.end !== undefined) {
        if (!end || Date.parse(end) <= Math.max(Date.now(), Date.parse(start) || existingStart || 0)) {
          throw metaError('Choose a future end time after the start.');
        }
        body.end_time = end;
      }
      const audienceChanged = ['countries', 'ageMin', 'ageMax', 'gender'].some(key => input[key] !== undefined);
      if (audienceChanged) {
        if (!entity.targeting?.geo_locations) throw metaError('Load this ad set’s targeting in Ads Manager.');
        const targeting = Object.fromEntries(Object.entries(entity.targeting)
          .filter(([key]) => key !== 'adgroup_id' && !key.startsWith('effective_')));
        if (input.countries !== undefined) {
          const countries = metaList(input.countries).map(item => item.toUpperCase());
          if (!countries.length || countries.length > 70 || countries.some(item => !/^[A-Z]{2}$/.test(item))) {
            throw metaError('Enter valid ISO country codes.');
          }
          targeting.geo_locations = { ...targeting.geo_locations, countries };
        }
        if (input.ageMin !== undefined || input.ageMax !== undefined) {
          const min = Number(input.ageMin), max = Number(input.ageMax);
          if (!Number.isInteger(min) || !Number.isInteger(max) || min < 18 || max > 65 || max < min) {
            throw metaError('Choose an age range between 18 and 65.');
          }
          targeting.age_min = min;
          targeting.age_max = max;
        }
        if (input.gender !== undefined) {
          if (!['', '1', '2'].includes(input.gender)) throw metaError('Invalid gender targeting.');
          if (input.gender) targeting.genders = [Number(input.gender)];
          else delete targeting.genders;
        }
        body.targeting = targeting;
      }
    }
    if (type === 'ad' && input.creativeId !== undefined) {
      const creative = metaId(input.creativeId);
      if (!creative) throw metaError('Enter a valid creative ID.');
      const asset = await metaGraph(session.token, creative, { params: { fields: 'id,account_id' } });
      if ('act_' + asset.account_id !== account) throw metaError('Creative belongs to another ad account.', 403);
      body.creative = { creative_id: creative };
    }
  } else throw metaError('Unknown campaign action.');
  if (!Object.keys(body).length) throw metaError('Choose a field to edit.');
  const result = await metaGraph(session.token, String(id), { body });
  if (result.success !== true) throw metaError('Meta did not confirm the update. Refresh before retrying.', 502);
  return { updated: await metaEntity(session.token, account, id, type).catch(() => null) };
}

const META_TEAM_TTL = 600000;
const META_TEAM_RETRY = 60000;
let metaTeamCache = null;

async function metaTeamSession(env) {
  const token = env.META_MANAGE_TOKEN || env.META_SPEND_TOKEN;
  if (!token) return null;
  if (metaTeamCache?.token === token && metaTeamCache.until > Date.now()) return metaTeamCache.session;
  // Every worker instance used to re-check the token with Meta (2 calls each, every 10 minutes). Those calls
  // count against the app's hourly Meta limit, so a good check is shared through D1 for 6 hours instead.
  const key = await metaTeamKey(token);
  if (env.DB) {
    try {
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS meta_team_check (key TEXT PRIMARY KEY, session TEXT NOT NULL, until INTEGER NOT NULL)').run();
      const row = await env.DB.prepare('SELECT session, until FROM meta_team_check WHERE key = ?').bind(key).first();
      if (row && row.until > Date.now()) {
        const shared = { ...JSON.parse(row.session), token, shared: true };
        metaTeamCache = { token, session: shared, error: '', until: Date.now() + META_TEAM_TTL };
        return shared;
      }
    } catch {}
  }
  let session = null, ttl = META_TEAM_TTL, error = '';
  try {
    const [identity, permissions] = await Promise.all([
      metaGraph(token, 'me', { params: { fields: 'id,name' } }),
      metaGraph(token, 'me/permissions')
    ]);
    if (metaId(identity.id) && permissions.data?.some(item => item.permission === 'ads_management' && item.status === 'granted')) {
      session = { token, id: identity.id, name: identity.name || 'Vionyx team', shared: true };
    } else error = 'permission';
  } catch (failure) {
    if (failure.status === 401) error = 'expired';
    else {
      // Meta throttled or unreachable: stay in team mode instead of asking every UA for a personal token.
      // The real Meta error then shows on the request that hits it.
      ttl = META_TEAM_RETRY;
      session = (metaTeamCache?.token === token && metaTeamCache.session) || { token, id: 'team', name: 'Vionyx team', shared: true };
    }
  }
  metaTeamCache = { token, session, error, until: Date.now() + ttl };
  // A good check holds 6 hours; a throttled one 30 minutes, so instances stop asking Meta while the app is over its limit.
  if (session && env.DB) {
    await env.DB.prepare('INSERT OR REPLACE INTO meta_team_check (key, session, until) VALUES (?, ?, ?)')
      .bind(key, JSON.stringify({ id: session.id, name: session.name }), Date.now() + (ttl === META_TEAM_TTL ? 6 * 3600000 : 1800000)).run().catch(() => {});
  }
  return session;
}
async function metaTeamKey(token) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('vionyx-team:' + token)));
  return [...digest.slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
// Ad accounts of another Business Manager that cannot be shared with ours are reached with that BM's own
// system-user token (secret META_EXTRA_TOKENS, comma-separated). Each ad account uses the first token that lists
// it, the main one first; an extra token Meta refuses lists nothing and breaks nothing.
function metaExtraTokens(env, main = '') {
  return [...new Set(String(env.META_EXTRA_TOKENS || '').split(/[\s,]+/).filter(token => token.length >= 40 && token !== main))];
}
async function metaTokenAccounts(env, session, refresh = false) {
  const tokens = session?.shared ? [session.token, ...metaExtraTokens(env, session.token)] : [session.token];
  const lists = await Promise.all(tokens.map((token, index) => index ? metaAllAccounts(token, refresh, false).catch(() => []) : metaAllAccounts(token, refresh)));
  const seen = new Set();
  return tokens.map((token, index) => {
    const rows = lists[index].filter(row => !seen.has(row.id));
    for (const row of rows) seen.add(row.id);
    return { token, rows };
  });
}
async function metaTokenFor(env, session, account) {
  if (!session?.shared || !/^act_\d{5,32}$/.test(account || '') || !metaExtraTokens(env, session.token).length) return session.token;
  const groups = await metaTokenAccounts(env, session).catch(() => []);
  return groups.find(group => group.rows.some(row => row.id === account))?.token || session.token;
}
// The Campaigns screen across every token: live lists side by side; looked-up IDs one token after another, each
// asked only for what the earlier ones could not reach.
async function metaOverviewAll(env, session, params) {
  const groups = await metaTokenAccounts(env, session, params.get('fresh') === '1');
  if (groups.length === 1) return metaOverview(env, groups[0].token, params, groups[0].rows);
  if (params.get('ids')) {
    const rows = [], blocked = [];
    let missing = null;
    for (const [index, group] of groups.entries()) {
      if (missing && !missing.length) break;
      const next = new URLSearchParams(params);
      if (missing) next.set('ids', missing.join(','));
      const part = index ? await metaOverview(env, group.token, next, group.rows).catch(() => null) : await metaOverview(env, group.token, next, group.rows);
      if (!part) continue;
      rows.push(...part.rows);
      blocked.push(...part.blocked);
      missing = part.missing;
    }
    return { rows, missing: missing || [], blocked };
  }
  const parts = await Promise.all(groups.map((group, index) => {
    const part = metaOverview(env, group.token, params, group.rows);
    return index ? part.catch(error => ({ rows: [], accounts: 0, failed: [{ account: '', name: 'Other Business Manager', error: String(error.message || error).slice(0, 200) }], generated_at: new Date().toISOString() })) : part;
  }));
  const seen = new Set();
  return {
    rows: parts.flatMap(part => part.rows).filter(row => !seen.has(row.id) && seen.add(row.id)),
    accounts: parts.reduce((sum, part) => sum + (part.accounts || 0), 0),
    failed: parts.flatMap(part => part.failed || []),
    generated_at: parts.map(part => part.generated_at).sort()[0]
  };
}

const META_EDIT_FIELDS = ['name', 'budget', 'bid', 'start', 'end', 'countries', 'ageMin', 'ageMax', 'gender', 'creativeId'];

async function metaRoute(request, env, user) {
  const url = new URL(request.url);
  const path = url.pathname.slice('/api/meta/'.length);
  const method = request.method;
  if (!['GET', 'POST'].includes(method)) return json({ error: 'Method not allowed.' }, 405);
  if (method === 'POST' && request.headers.get('origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);
  if (path === 'app-secret' && method === 'GET') {
    if (user.role !== 'admin') return json({ error: 'Admins only.' }, 403);
    return json(await metaSecretCheck(env));
  }
  let team = null, current = '';
  metaLogDb = env.DB || null;
  try {
    team = await metaTeamSession(env);
    if (team && ['connect', 'disconnect'].includes(path) && method === 'POST') {
      return json({ connected: true, shared: true, name: team.name }, 200, { 'set-cookie': metaCookie('', 0) });
    }
    if (path === 'connect' && method === 'POST') {
      const { token } = await metaBody(request);
      if (typeof token !== 'string' || !/^[A-Za-z0-9._|~-]{40,1700}$/.test(token)) throw metaError('Enter a valid Meta user access token.');
      const identity = await metaGraph(token, 'me', { params: { fields: 'id,name' } });
      const [permissions, accounts] = await Promise.all([
        metaGraph(token, 'me/permissions'),
        metaEdge(token, 'me/adaccounts', 'id,name,account_status,currency,timezone_name')
      ]);
      if (!metaId(identity.id) || !permissions.data?.some(item => item.permission === 'ads_management' && item.status === 'granted') || !accounts.rows.length) {
        throw metaError('The Meta user needs ads_management and access to at least one ad account.', 403);
      }
      const value = await sealMeta(request, env, { token, id: identity.id, name: identity.name, expires: Date.now() + META_AGE * 1000 });
      return json({ connected: true, name: identity.name }, 200, { 'set-cookie': metaCookie(value) });
    }
    if (path === 'disconnect' && method === 'POST') return json({ connected: false }, 200, { 'set-cookie': metaCookie('', 0) });
    const session = team || await readMeta(request, env);
    if (path === 'session' && method === 'GET') {
      await metaAppState();
      return json({ connected: Boolean(session), shared: Boolean(team), name: session?.name || '', team_error: team ? '' : metaTeamCache?.error || '', app_usage: metaAppPublic() });
    }
    if (!session) return json({ error: 'Connect your Meta account first.' }, 401);
    let token = session.token;
    // Requests for one ad account go out with the token of the Business Manager that holds it.
    const route = async account => { token = current = await metaTokenFor(env, session, account); return token; };
    // Read-only check of the rate limits for one ad account, plus the recent Meta errors.
    if (path === 'limits' && method === 'GET') {
      const account = String(url.searchParams.get('account') || '');
      if (!/^act_\d{5,32}$/.test(account)) throw metaError('Choose an ad account.');
      await route(account);
      metaLastUsage = null;
      const [app] = await Promise.all([
        metaGraph(token, 'app', { params: { fields: 'id,name' } }).catch(error => ({ error: error.message })),
        metaGraph(token, account, { params: { fields: 'id' } })
      ]);
      const recent = env.DB ? await env.DB.prepare('SELECT at, path, code, subcode, message, usage FROM meta_error_log ORDER BY at DESC LIMIT 30').all().then(result => result.results).catch(() => []) : [];
      return json({ app, usage: metaLastUsage, recent });
    }
    if (path === 'upload' && method === 'POST') {
      const declared = Number(request.headers.get('content-length') || 0);
      if (declared > 52 * 1024 * 1024) throw metaError('Upload is over the 50 MB per-file limit.', 413);
      const data = await request.formData();
      const account = String(data.get('account') || '');
      await metaAccount(await route(account), account);
      const file = data.get('file');
      if (!(file instanceof File) || !file.size || file.size > 50 * 1024 * 1024) throw metaError('Choose a file up to 50 MB.');
      const isImage = ['image/jpeg', 'image/png'].includes(file.type);
      const isVideo = ['video/mp4', 'video/quicktime'].includes(file.type);
      if (!isImage && !isVideo) throw metaError('Use a JPG or PNG image, or an MP4 or MOV video.');
      const payload = await metaGraphUpload(token, account + (isImage ? '/adimages' : '/advideos'), file);
      if (isImage) {
        const image = Object.values(payload.images || {})[0];
        if (!image?.hash) throw metaError('Meta did not return the uploaded image hash.', 502);
        return json({ hash: image.hash }, 201);
      }
      if (!metaId(payload.id)) throw metaError('Meta did not return the uploaded video ID.', 502);
      return json({ id: payload.id }, 201);
    }
    const after = url.searchParams.get('after') || '';
    if (after.length > 1500) throw metaError('Invalid page cursor.');
    if (path === 'accounts' && method === 'GET') return json(after ? { rows: [], next: '' } : { rows: (await metaTokenAccounts(env, session)).flatMap(group => group.rows), next: '' });
    if (path === 'pages' && method === 'GET') {
      // The ad account's own list first: it counts against the account's limit, not the app's small hourly one.
      const account = String(url.searchParams.get('account') || ''), refresh = url.searchParams.get('refresh') === '1';
      if (after) return json({ rows: [], next: '' });
      if (/^act_\d{5,32}$/.test(account)) return json({ rows: await metaPageTag(env, await metaAccountPages(await route(account), account, refresh)), next: '' });
      if (url.searchParams.get('all') === '1' && session.shared) {
        // Every Business Manager's Pages (the admin's Page assignment list); each list is cached like the single one.
        const lists = await Promise.all([token, ...metaExtraTokens(env, token)].map((item, index) => index ? metaTokenPages(item, refresh).catch(() => []) : metaTokenPages(item, refresh)));
        const seen = new Set();
        return json({ rows: await metaPageTag(env, lists.flat().filter(row => !seen.has(String(row.id)) && seen.add(String(row.id)))), next: '' });
      }
      return json({ rows: await metaPageTag(env, await metaTokenPages(token, refresh)), next: '' });
    }
    if (path === 'overview' && method === 'GET') {
      const scope = await userScope(env, user);
      const overview = await metaOverviewAll(env, session, url.searchParams);
      const rows = await metaCreators(env, overview.rows || []);
      // A UA sees the campaigns of their own apps (the app they promote, else the app code in the name) and the ones they created.
      return json({ ...overview, rows: scope ? rows.filter(row => scope.has(campaignAppCode(row)) || row.created_by_user === user.email) : rows });
    }
    if (path === 'locales' && method === 'GET') {
      const rows = await metaCached('locales', 86400000, async () => {
        const data = await metaGraph(token, 'search', { params: { type: 'adlocale', q: '', limit: 1000 } });
        return (data.data || []).map(item => ({ key: Number(item.key), name: String(item.name || '') })).filter(item => item.key > 0 && item.name)
          .sort((a, b) => a.name.localeCompare(b.name));
      });
      return json({ rows });
    }
    const input = method === 'POST' ? await metaBody(request) : {};
    const account = String(input.account || url.searchParams.get('account') || '');
    await metaAccount(await route(account), account);
    const routed = token === session.token ? session : { ...session, token };
    // A UA reaches only the campaigns of their own apps (app code in the name) or the ones they created.
    const scope = ['campaigns', 'source', 'children', 'update'].includes(path) ? await userScope(env, user) : null;
    const mine = row => !scope || scope.has(campaignAppCode(row)) || row.created_by_user === user.email;
    // A campaign by ID: its app (and name) read from Meta unless already at hand, then checked against the UA's apps.
    const scopeGuard = async (id, campaign = null) => {
      if (!scope) return;
      campaign ||= await metaGraph(token, id, { params: { fields: META_APP_FIELDS } });
      if (campaign.account_id && 'act_' + campaign.account_id !== account) throw metaError('This item belongs to another account.', 403);
      const row = { id: String(id), name: campaign.name || '', app_package: metaPromotedPackage(campaign) };
      if (mine(row) || mine((await metaCreators(env, [row]))[0] || {})) return;
      throw metaError('This campaign belongs to an app that is not yours.', 403);
    };
    if (method === 'GET') {
      if (path === 'campaigns') {
        const page = await metaEdge(token, account + '/campaigns', META_FIELDS.campaign + (scope ? ',promoted_object,adsets.limit(5){promoted_object}' : ''), after);
        const rows = scope ? page.rows.map(({ promoted_object, adsets, ...row }) => ({ ...row, app_package: metaPromotedPackage({ promoted_object, adsets }) })) : page.rows;
        return json({ ...page, rows: (await metaCreators(env, rows)).filter(mine) });
      }
      if (path === 'apps') {
        const page = await metaEdge(token, account + '/advertisable_applications', 'id,name,object_store_urls', after);
        return json({ next: page.next, rows: page.rows.map(metaAndroidApp).filter(Boolean) });
      }
      if (path === 'assets') {
        const assetType = url.searchParams.get('type');
        const assets = { image: ['adimages', 'hash,name,url_128'], video: ['advideos', 'id,title,picture,length,status'], existing: ['adcreatives', 'id,name'] };
        if (!Object.hasOwn(assets, assetType)) throw metaError('Invalid asset type.');
        const [edge, fields] = assets[assetType];
        const page = await metaEdge(token, account + '/' + edge, fields, after);
        if (assetType === 'image') page.rows = page.rows.map(image => ({ hash: image.hash, name: image.name || image.hash, thumb: image.url_128 || '' }));
        if (assetType === 'video') page.rows = page.rows.map(metaVideoRow);
        return json(page);
      }
      if (path === 'video-status') {
        const ids = [...new Set(String(url.searchParams.get('ids') || '').split(','))].map(metaId).filter(Boolean);
        if (!ids.length || ids.length > 50) throw metaError('Choose between 1 and 50 videos.');
        return json({ rows: await metaVideoPoll(token, account, ids) });
      }
      if (path === 'source') {
        const source = await metaSource(token, account, url.searchParams.get('id'));
        await scopeGuard(source.campaign.id);
        return json(source);
      }
      if (path === 'children') {
        const type = url.searchParams.get('type');
        if (!['campaign', 'adset'].includes(type)) throw metaError('Invalid item type.');
        const entity = await metaEntity(token, account, url.searchParams.get('id'), type);
        await scopeGuard(type === 'campaign' ? entity.id : entity.campaign_id);
        const child = type === 'campaign' ? 'adset' : 'ad';
        return json({ entity, ...await metaEdge(token, entity.id + (child === 'adset' ? '/adsets' : '/ads'), META_FIELDS[child], after) });
      }
    }
    if (method === 'POST' && path === 'push') return json(await metaPush(env, token, account, input, url.origin, user));
    if (method === 'POST' && path === 'create') {
      await metaPageGuard(env, user, [input.pageId]);
      const result = await metaRunOnce(session, input.requestId, async () => {
        const outcome = await metaCreate(routed, account, input);
        await metaOverviewForget(token);
        if (outcome.created?.campaign) {
          await metaLog(env, user, {
            action: 'create', account, type: 'campaign', id: outcome.created.campaign, campaign: outcome.created.campaign,
            detail: { name: String(input.name || '').slice(0, 200), ads: outcome.created.ads?.length || 0, ...(outcome.error && { error: outcome.error }) }
          });
        }
        return outcome;
      });
      return json(result, result.httpStatus || 201);
    }
    if (method === 'POST' && path === 'update') {
      return json(await metaRunOnce(session, input.requestId, async () => {
        const outcome = await metaUpdate(routed, account, input, async campaignId => {
          await metaCampaignGuard(env, user, campaignId);
          await scopeGuard(campaignId);
        });
        await metaOverviewForget(token);
        await metaLog(env, user, {
          action: input.action === 'status' ? (input.status === 'ACTIVE' ? 'turn_on' : 'turn_off') : 'edit',
          account, type: input.type, id: input.id,
          campaign: input.type === 'campaign' ? input.id : outcome.updated?.campaign_id,
          detail: input.action === 'status' ? { status: input.status } : { fields: META_EDIT_FIELDS.filter(key => input[key] !== undefined) }
        });
        return outcome;
      }));
    }
    return json({ error: 'Not found.' }, 404);
  } catch (error) {
    const status = error.status || 502;
    if (team && status === 401 && current && current !== team.token) {
      return json({ error: "The Meta token of the other Business Manager that holds this ad account is no longer valid. Ask an admin to replace it." }, 503);
    }
    if (team && status === 401) {
      metaTeamCache = null;
      if (env.DB) await env.DB.prepare('DELETE FROM meta_team_check WHERE key = ?').bind(await metaTeamKey(team.token)).run().catch(() => {});
      return json({ error: 'The team Meta token is no longer valid. Ask an admin to replace it.' }, 503);
    }
    return new Response(JSON.stringify({ error: error.status ? error.message : 'Unable to complete the Meta request.', ...(error.retryAfter && { retry_after: error.retryAfter }) }), {
      status, headers: { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(status === 401 && { 'set-cookie': metaCookie('', 0) }) }
    });
  }
}
