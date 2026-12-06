const META_SPEND_FIELDS = 'campaign_id,campaign_name,spend,impressions,clicks';
const META_SPEND_BREAKDOWN = 'hourly_stats_aggregated_by_advertiser_time_zone';
const META_SPEND_RECENT_DAYS = 3;
const META_SPEND_MAX_BACKFILL_DAYS = 93;
const META_SPEND_CHUNK_DAYS = 7;
const META_SPEND_STALE_MS = 15 * 60 * 1000;
const META_SPEND_CONCURRENCY = 6;
const META_SPEND_LIVE_TTL_MS = 5 * 60 * 1000;
const META_SPEND_ACCOUNTS_TTL_MS = 60 * 60 * 1000;
const META_SPEND_INSERT_CHUNK = 400;
const META_SPEND_NETWORK_HINTS = ['facebook', 'instagram', 'meta', 'off-facebook', 'audience network', 'messenger'];
const META_SPEND_FX_SOURCES = [
  'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json',
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json'
];
// The same rates as published for one past day: spend is priced at the rate of the day it was spent, so a
// re-sync weeks later does not reprice it at that later day's rate.
const META_SPEND_FX_DAY_SOURCES = [
  day => `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${day}/v1/currencies/usd.min.json`,
  day => `https://${day}.currency-api.pages.dev/v1/currencies/usd.min.json`
];
const META_SPEND_FX_TTL_MS = 6 * 60 * 60 * 1000;
const META_SPEND_FX_RETRY_MS = 10 * 60 * 1000;
const metaSpendLiveCache = new Map();
let metaSpendAccountsCache = null;
let metaSpendFxCache = null;
// day -> Promise of {rates} (a published day's rates, kept for good) or {missing_until} (not published yet / unreachable).
const metaSpendFxDays = new Map();
let metaSpendSchemaReady = null;

const META_SPEND_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta_spend_hourly (
    account_id TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    hour_start INTEGER NOT NULL,
    campaign_name TEXT,
    account_tz TEXT NOT NULL,
    currency TEXT NOT NULL,
    spend REAL NOT NULL,
    spend_usd REAL,
    impressions INTEGER NOT NULL DEFAULT 0,
    clicks INTEGER NOT NULL DEFAULT 0,
    pulled_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, campaign_id, hour_start)
  )`,
  'CREATE INDEX IF NOT EXISTS meta_spend_hourly_hour ON meta_spend_hourly (hour_start)',
  'CREATE INDEX IF NOT EXISTS meta_spend_hourly_account_hour ON meta_spend_hourly (account_id, hour_start)',
  `CREATE TABLE IF NOT EXISTS meta_spend_campaign (
    account_id TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    PRIMARY KEY (account_id, campaign_id)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS meta_spend_sync (
    account_id TEXT PRIMARY KEY,
    account_name TEXT,
    account_tz TEXT,
    currency TEXT,
    covered_from TEXT,
    covered_to TEXT,
    last_sync_at INTEGER,
    last_error TEXT
  )`,
  // Units per USD of each ad-account currency on the day the spend happened (see metaSpendDayRates).
  'CREATE TABLE IF NOT EXISTS meta_fx_daily (day TEXT NOT NULL, currency TEXT NOT NULL, rate REAL NOT NULL, PRIMARY KEY (day, currency)) WITHOUT ROWID'
];

/** Parses a fixed report offset such as "+07:00" into minutes east of UTC. */
function parseUtcOffset(value, fallback = 420) {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return fallback;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  if (Number(match[2]) > 14 || ![0, 30, 45].includes(Number(match[3]))) return fallback;
  return (match[1] === '-' ? -1 : 1) * minutes;
}

function formatUtcOffset(minutes) {
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

function isoDay(epochMs) {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function shiftDay(day, days) {
  const [y, m, d] = day.split('-').map(Number);
  return isoDay(Date.UTC(y, m - 1, d + days));
}

function dayStartUtcMs(day, offsetMinutes) {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - offsetMinutes * 60000;
}

function zoneOffsetMinutes(timeZone, epochMs) {
  const label = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(epochMs)).find(part => part.type === 'timeZoneName')?.value || 'GMT';
  const match = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(label);
  return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] || 0)) : 0;
}

/** Converts a wall-clock hour in an IANA time zone to its UTC instant, DST included. */
function zonedHourToUtcMs(timeZone, day, hour) {
  const [y, m, d] = day.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, hour);
  const first = wall - zoneOffsetMinutes(timeZone, wall) * 60000;
  return wall - zoneOffsetMinutes(timeZone, first) * 60000;
}

function zonedDay(timeZone, epochMs) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(epochMs)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function metaSpendRateOverrides(env) {
  try {
    const parsed = JSON.parse(env.FX_USD_RATES || '{}');
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed).map(([code, rate]) => [code.toUpperCase(), Number(rate)]).filter(([, rate]) => rate > 0));
  } catch {
    return {};
  }
}

async function metaSpendFetchFx(urls = META_SPEND_FX_SOURCES, day = '') {
  for (const url of urls) {
    try {
      const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
      if (!response.ok) continue;
      const body = await response.json();
      if (day && body?.date !== day) continue;
      const usd = body?.usd;
      if (!usd || typeof usd !== 'object') continue;
      const rates = Object.fromEntries(Object.entries(usd).map(([code, rate]) => [code.toUpperCase(), Number(rate)]).filter(([, rate]) => rate > 0));
      if (Object.keys(rates).length) return rates;
    } catch {}
  }
  return null;
}

/**
 * Units of each currency per USD: daily market rates fetched automatically (cached), with
 * FX_USD_RATES entries taking precedence. Nothing is fetched when every currency is USD or overridden.
 */
async function metaSpendRates(env, currencies = []) {
  const overrides = metaSpendRateOverrides(env);
  const needed = [...new Set(currencies.map(code => String(code).toUpperCase()))].filter(code => code !== 'USD' && !overrides[code]);
  if (!needed.length) return overrides;
  const now = Date.now();
  if (!metaSpendFxCache || metaSpendFxCache.expiresAt <= now) {
    const fetched = await metaSpendFetchFx();
    if (fetched) metaSpendFxCache = { rates: fetched, expiresAt: now + META_SPEND_FX_TTL_MS };
    else if (metaSpendFxCache) metaSpendFxCache.expiresAt = now + META_SPEND_FX_RETRY_MS;
  }
  return { ...(metaSpendFxCache?.rates || {}), ...overrides };
}

/**
 * Units of each currency per USD on one past day, or null while that day has no published rates (today, a
 * fetch failure). Published days are kept in D1 (meta_fx_daily) and in memory, so each is fetched once.
 */
function metaSpendDayRates(env, day, currencies) {
  const now = Date.now();
  const known = metaSpendFxDays.get(day);
  if (known && !(known.missing_until <= now)) return known.promise;
  const promise = (async () => {
    const db = env.DB;
    if (db) {
      try {
        await metaSpendSchema(db);
        const { results } = await db.prepare('SELECT currency, rate FROM meta_fx_daily WHERE day = ?').bind(day).all();
        const stored = Object.fromEntries((results || []).map(row => [row.currency, Number(row.rate)]));
        if (currencies.every(code => stored[code] > 0)) return stored;
      } catch {}
    }
    const fetched = await metaSpendFetchFx(META_SPEND_FX_DAY_SOURCES.map(source => source(day)), day);
    if (!fetched) return null;
    if (db) {
      // Only the ad accounts' currencies are kept; a day asked later for another currency is fetched again.
      const keep = currencies.filter(code => fetched[code] > 0).map(code => [code, fetched[code]]);
      const insert = db.prepare('INSERT OR REPLACE INTO meta_fx_daily (day, currency, rate) VALUES (?, ?, ?)');
      await db.batch(keep.map(([code, rate]) => insert.bind(day, code, rate))).catch(() => {});
    }
    return fetched;
  })().catch(() => null);
  const entry = { promise };
  metaSpendFxDays.set(day, entry);
  promise.then(rates => {
    if (!rates) entry.missing_until = Date.now() + META_SPEND_FX_RETRY_MS;
    if (metaSpendFxDays.size > 400) metaSpendFxDays.delete(metaSpendFxDays.keys().next().value);
  });
  return promise;
}

/**
 * Prices rows ({day, spend, currency}) in USD at the rate of their own day; a day with no published rates yet
 * (today) uses the latest rates and is repriced when a later sync of the recent days finds that day's file.
 * FX_USD_RATES overrides apply to every day.
 */
async function metaSpendPriceRows(env, rows, latest) {
  const overrides = metaSpendRateOverrides(env);
  const priced = rows.filter(row => String(row.currency).toUpperCase() !== 'USD' && !overrides[String(row.currency).toUpperCase()]);
  const currencies = [...new Set(priced.map(row => String(row.currency).toUpperCase()))];
  const days = [...new Set(priced.map(row => row.day).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day || '')))];
  const byDay = new Map(await Promise.all(days.map(async day => [day, await metaSpendDayRates(env, day, currencies)])));
  return rows.map(({ day, ...row }) => ({
    ...row,
    spend_usd: metaSpendToUsd(row.spend, row.currency, { ...latest, ...(byDay.get(day) || {}), ...overrides })
  }));
}

/** Account currency amount to USD; null when no rate is configured for the currency. */
function metaSpendToUsd(amount, currency, rates) {
  if (String(currency).toUpperCase() === 'USD') return amount;
  const perUsd = Number(rates[String(currency).toUpperCase()]);
  return perUsd > 0 ? amount / perUsd : null;
}

/** Campaign id from an Adjust label: "Drama_US (1202...)", or a bare id when Adjust has no name. */
function campaignIdFromLabel(label) {
  const text = String(label || '').trim();
  return /\((\d{6,32})\)$/.exec(text)?.[1] || /^\d{6,32}$/.exec(text)?.[0] || '';
}

function isMetaNetwork(network) {
  const low = String(network || '').toLowerCase();
  return META_SPEND_NETWORK_HINTS.some(hint => low.includes(hint));
}

function normalizeAccountId(value) {
  const digits = String(value || '').trim().replace(/^act_/, '');
  return /^\d{5,32}$/.test(digits) ? 'act_' + digits : '';
}

const metaSpendTokens = new Map();
// After a refused listing (#80004 while any account is limited), the saved list is used for 15 min: each
// refused call also counts as an error against the app.
const META_SPEND_ACCOUNTS_RETRY_MS = 15 * 60 * 1000;
const META_SPEND_ACCOUNT_SCHEMA = `CREATE TABLE IF NOT EXISTS meta_spend_account (
    account_id TEXT PRIMARY KEY,
    account_name TEXT,
    account_tz TEXT NOT NULL,
    currency TEXT NOT NULL,
    token_tag TEXT NOT NULL,
    seen_at INTEGER NOT NULL
  )`;

/** Short hash naming which token reaches an account; the token itself is never stored. */
async function metaTokenTag(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token)));
  return [...new Uint8Array(digest).slice(0, 8)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function metaAccountRow(account) {
  return {
    id: normalizeAccountId(account.id),
    name: String(account.name || account.id),
    timezone: String(account.timezone_name || ''),
    currency: String(account.currency || 'USD').toUpperCase()
  };
}

async function metaListAccounts(token, fields) {
  const rows = [];
  let after = '';
  do {
    const page = await metaEdge(token, 'me/adaccounts', fields, after);
    rows.push(...page.rows);
    after = page.next;
  } while (after && rows.length < 500);
  return rows;
}

/** The last account list that loaded, from D1: used when Meta refuses the listing (rate limit #80004). */
async function metaSavedAccounts(env) {
  if (!env.DB) return [];
  try {
    await env.DB.prepare(META_SPEND_ACCOUNT_SCHEMA).run();
    const { results } = await env.DB.prepare('SELECT account_id, account_name, account_tz, currency, token_tag FROM meta_spend_account').all();
    const saved = (results || []).map(r => ({ id: r.account_id, name: r.account_name || r.account_id, timezone: r.account_tz, currency: r.currency, tag: r.token_tag }));
    // The accounts Meta spend was synced for are known too, without their token: offered as 'synced', used
    // only when the main listing fails, and given the main token unless an extra token lists them.
    await metaSpendSchema(env.DB);
    const { results: synced } = await env.DB.prepare('SELECT account_id, account_name, account_tz, currency FROM meta_spend_sync WHERE account_tz IS NOT NULL').all();
    return [...saved, ...(synced || []).map(r => ({ id: r.account_id, name: r.account_name || r.account_id, timezone: r.account_tz, currency: r.currency || 'USD', tag: 'synced' }))];
  } catch {
    return [];
  }
}

async function metaSaveAccounts(env, lists) {
  if (!env.DB || !lists.length) return;
  try {
    const db = env.DB, now = Date.now();
    await db.prepare(META_SPEND_ACCOUNT_SCHEMA).run();
    const statements = [];
    for (const { tag, accounts } of lists) {
      statements.push(db.prepare('DELETE FROM meta_spend_account WHERE token_tag = ?').bind(tag));
      for (const a of accounts) statements.push(db.prepare('INSERT OR REPLACE INTO meta_spend_account (account_id, account_name, account_tz, currency, token_tag, seen_at) VALUES (?, ?, ?, ?, ?, ?)').bind(a.id, a.name, a.timezone, a.currency, tag, now));
    }
    await db.batch(statements);
  } catch {}
}

async function metaSpendAccounts(env) {
  if (metaSpendAccountsCache && metaSpendAccountsCache.expiresAt > Date.now()) return metaSpendAccountsCache.accounts;
  const token = env.META_SPEND_TOKEN;
  const fields = 'id,name,timezone_name,currency,account_status';
  const configured = String(env.META_AD_ACCOUNT_IDS || '').split(',').map(normalizeAccountId).filter(Boolean);
  let saved = null;
  const savedFor = async tag => (saved ||= await metaSavedAccounts(env)).filter(a => a.tag === tag);
  const listed = [];
  let fallback = false, mainSaved = false;
  let accounts;
  try {
    const raw = configured.length
      ? await Promise.all([...new Set(configured)].map(id => metaGraph(token, id, { params: { fields } })))
      : await metaListAccounts(token, fields);
    accounts = raw.map(metaAccountRow).filter(a => a.id && a.timezone);
    listed.push({ tag: 'main', accounts });
  } catch (error) {
    // Meta rate-limits the account listing now and then. The list barely changes, so the last one that
    // loaded (memory, then D1) keeps Meta spend working instead of dropping it for the whole report.
    if (metaSpendAccountsCache) {
      metaSpendAccountsCache.expiresAt = Date.now() + META_SPEND_ACCOUNTS_RETRY_MS;
      return metaSpendAccountsCache.accounts;
    }
    accounts = (await savedFor('main')).map(({ tag, ...a }) => a);
    if (!accounts.length && !(await savedFor('synced')).length) throw error;
    mainSaved = true;
    fallback = true;
  }
  // Ad accounts of other Business Managers come with their own token (META_EXTRA_TOKENS); the token is kept
  // here, never on the account rows the API returns.
  const tokens = new Map();
  const seen = new Set(accounts.map(account => account.id));
  for (const extra of metaExtraTokens(env, token)) {
    const tag = await metaTokenTag(extra);
    let rows;
    try {
      rows = (await metaListAccounts(extra, fields)).map(metaAccountRow).filter(a => a.id && a.timezone);
      listed.push({ tag, accounts: rows });
    } catch {
      rows = (await savedFor(tag)).map(({ tag: _, ...a }) => a);
      if (rows.length) fallback = true;
    }
    for (const account of rows) {
      if (seen.has(account.id)) continue;
      seen.add(account.id);
      tokens.set(account.id, extra);
      accounts.push(account);
    }
  }
  for (const { tag, ...account } of mainSaved ? saved.filter(a => a.tag === 'synced') : []) {
    if (!seen.has(account.id)) { seen.add(account.id); accounts.push(account); }
  }
  metaSpendTokens.clear();
  for (const [id, extra] of tokens) metaSpendTokens.set(id, extra);
  await metaSaveAccounts(env, listed);
  metaSpendAccountsCache = { accounts, expiresAt: Date.now() + (fallback ? META_SPEND_ACCOUNTS_RETRY_MS : META_SPEND_ACCOUNTS_TTL_MS) };
  return accounts;
}

/** Hourly campaign spend for local dates [since, until] of one ad account, keyed to UTC hours. */
async function metaSpendFetchAccount(env, account, since, until, rates) {
  const merged = new Map();
  for (let chunkStart = since; chunkStart <= until; chunkStart = shiftDay(chunkStart, META_SPEND_CHUNK_DAYS)) {
    const chunkEnd = [shiftDay(chunkStart, META_SPEND_CHUNK_DAYS - 1), until].sort()[0];
    let after = '';
    do {
      const params = {
        level: 'campaign',
        fields: META_SPEND_FIELDS,
        breakdowns: META_SPEND_BREAKDOWN,
        time_increment: 1,
        time_range: JSON.stringify({ since: chunkStart, until: chunkEnd }),
        limit: 500
      };
      if (after) params.after = after;
      const page = await metaGraph(metaSpendTokens.get(account.id) || env.META_SPEND_TOKEN, account.id + '/insights', { params });
      for (const row of page.data || []) {
        const hour = Number.parseInt(String(row[META_SPEND_BREAKDOWN] || ''), 10);
        const campaignId = metaId(row.campaign_id);
        if (!campaignId || !Number.isInteger(hour) || !row.date_start) continue;
        const hourStart = zonedHourToUtcMs(account.timezone, row.date_start, hour) / 1000;
        const key = campaignId + '\0' + hourStart;
        const item = merged.get(key) || {
          account_id: account.id, campaign_id: campaignId, campaign_name: String(row.campaign_name || ''),
          day: row.date_start, hour_start: hourStart, account_tz: account.timezone, currency: account.currency,
          spend: 0, impressions: 0, clicks: 0
        };
        item.spend += Number(row.spend || 0);
        item.impressions += Number(row.impressions || 0);
        item.clicks += Number(row.clicks || 0);
        merged.set(key, item);
      }
      after = page.paging?.next ? page.paging.cursors?.after || '' : '';
    } while (after);
  }
  return metaSpendPriceRows(env, [...merged.values()], rates);
}

function accountLocalWindow(account, startMs, endMs, nowMs) {
  const today = zonedDay(account.timezone, nowMs);
  const since = zonedDay(account.timezone, startMs);
  const until = [zonedDay(account.timezone, endMs - 1), today].sort()[0];
  return { since, until, today };
}

async function metaSpendSchema(db) {
  if (!metaSpendSchemaReady) {
    metaSpendSchemaReady = db.batch(META_SPEND_SCHEMA.map(sql => db.prepare(sql))).catch(error => {
      metaSpendSchemaReady = null;
      throw error;
    });
  }
  return metaSpendSchemaReady;
}

function metaSpendRowKey(row) {
  return row.campaign_id + '\0' + row.hour_start;
}

function metaSpendRowUnchanged(stored, row) {
  return stored.campaign_name === row.campaign_name && stored.spend === row.spend && stored.spend_usd === row.spend_usd
    && stored.impressions === row.impressions && stored.clicks === row.clicks;
}

/**
 * Re-pulls local dates [since, until] for one account and makes the stored hours of that window match it.
 * Only hours whose values changed are written, so frequent refreshes stay cheap in D1 writes.
 */
async function metaSpendSyncWindow(env, account, since, until, rates, coverage = {}) {
  const db = env.DB;
  const now = Date.now();
  try {
    const rows = await metaSpendFetchAccount(env, account, since, until, rates);
    const windowStart = zonedHourToUtcMs(account.timezone, since, 0) / 1000;
    const windowEnd = zonedHourToUtcMs(account.timezone, shiftDay(until, 1), 0) / 1000;
    const { results: storedRows } = await db.prepare(`SELECT campaign_id, hour_start, campaign_name, spend, spend_usd, impressions, clicks
      FROM meta_spend_hourly WHERE account_id = ? AND hour_start >= ? AND hour_start < ?`)
      .bind(account.id, windowStart, windowEnd).all();
    const stored = new Map((storedRows || []).map(row => [metaSpendRowKey(row), row]));
    const insert = db.prepare(`INSERT OR REPLACE INTO meta_spend_hourly
      (account_id, campaign_id, hour_start, campaign_name, account_tz, currency, spend, spend_usd, impressions, clicks, pulled_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const remove = db.prepare('DELETE FROM meta_spend_hourly WHERE account_id = ? AND campaign_id = ? AND hour_start = ?');
    const remember = db.prepare('INSERT OR IGNORE INTO meta_spend_campaign (account_id, campaign_id) VALUES (?, ?)');
    const statements = [];
    const storedCampaigns = new Set((storedRows || []).map(row => row.campaign_id));
    const newCampaigns = new Set(rows.map(row => row.campaign_id).filter(id => !storedCampaigns.has(id)));
    for (const campaignId of newCampaigns) statements.push(remember.bind(account.id, campaignId));
    for (const row of rows) {
      const key = metaSpendRowKey(row);
      const previous = stored.get(key);
      stored.delete(key);
      if (previous && metaSpendRowUnchanged(previous, row)) continue;
      statements.push(insert.bind(row.account_id, row.campaign_id, row.hour_start, row.campaign_name, row.account_tz,
        row.currency, row.spend, row.spend_usd, row.impressions, row.clicks, now));
    }
    for (const gone of stored.values()) statements.push(remove.bind(account.id, gone.campaign_id, gone.hour_start));
    for (let i = 0; i < statements.length; i += META_SPEND_INSERT_CHUNK) {
      await db.batch(statements.slice(i, i + META_SPEND_INSERT_CHUNK));
    }
    const coveredFrom = [since, coverage.covered_from || since].sort()[0];
    const coveredTo = [until, coverage.covered_to || until].sort().at(-1);
    await db.prepare(`INSERT OR REPLACE INTO meta_spend_sync
      (account_id, account_name, account_tz, currency, covered_from, covered_to, last_sync_at, last_error)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`)
      .bind(account.id, account.name, account.timezone, account.currency, coveredFrom, coveredTo, now).run();
    return { account: account.id, rows: rows.length, written: statements.length };
  } catch (error) {
    await db.prepare(`INSERT INTO meta_spend_sync (account_id, account_name, account_tz, currency, last_error)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET last_error = excluded.last_error`)
      .bind(account.id, account.name, account.timezone, account.currency, String(error.message || error).slice(0, 300)).run()
      .catch(() => {});
    throw error;
  }
}

async function metaSpendSyncStates(db) {
  const { results } = await db.prepare('SELECT * FROM meta_spend_sync').all();
  return new Map((results || []).map(row => [row.account_id, row]));
}

/**
 * Runs task over items with at most META_SPEND_CONCURRENCY in flight and settles like Promise.allSettled.
 * Workers queue outbound connections beyond a small limit, and a queued Meta call would spend its timeout waiting.
 */
async function metaSpendSettleEach(items, task) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: 'fulfilled', value: await task(items[index]) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(META_SPEND_CONCURRENCY, items.length) }, run));
  return results;
}

/** Refreshes the most recent local days of every ad account (cron and manual sync). */
async function syncMetaSpendRecent(env, days = META_SPEND_RECENT_DAYS) {
  if (!env.META_SPEND_TOKEN || !env.DB) return { synced: [], errors: [{ error: 'Meta spend sync is not configured' }] };
  await metaSpendSchema(env.DB);
  const accounts = await metaSpendAccounts(env);
  const rates = await metaSpendRates(env, accounts.map(a => a.currency));
  const states = await metaSpendSyncStates(env.DB);
  const span = Math.min(Math.max(1, days), META_SPEND_MAX_BACKFILL_DAYS);
  const results = await metaSpendSettleEach(accounts, account => {
    const today = zonedDay(account.timezone, Date.now());
    return metaSpendSyncWindow(env, account, shiftDay(today, -(span - 1)), today, rates, states.get(account.id));
  });
  return {
    synced: results.filter(r => r.status === 'fulfilled').map(r => r.value),
    errors: results.map((r, i) => r.status === 'rejected' ? { account: accounts[i].id, error: String(r.reason?.message || r.reason) } : null).filter(Boolean)
  };
}

async function metaSpendLive(env, accounts, startMs, endMs, rates) {
  const now = Date.now();
  const rows = [], warnings = [], failed = new Set();
  await metaSpendSettleEach(accounts, async account => {
    const { since, until } = accountLocalWindow(account, startMs, endMs, now);
    const key = [account.id, since, until].join('|');
    const cached = metaSpendLiveCache.get(key);
    try {
      let accountRows = cached && cached.expiresAt > now ? cached.rows : null;
      if (!accountRows) {
        accountRows = await metaSpendFetchAccount(env, account, since, until, rates);
        metaSpendLiveCache.set(key, { rows: accountRows, expiresAt: now + META_SPEND_LIVE_TTL_MS });
        if (metaSpendLiveCache.size > 1000) metaSpendLiveCache.delete(metaSpendLiveCache.keys().next().value);
      }
      rows.push(...accountRows.filter(row => row.hour_start * 1000 >= startMs && row.hour_start * 1000 < endMs));
    } catch (error) {
      failed.add(account.id);
      warnings.push(`${account.name}: ${String(error.message || 'Meta spend unavailable').slice(0, 200)}`);
    }
  });
  return { rows, warnings, failed, syncedAt: now };
}

async function metaSpendStored(env, ctx, accounts, startMs, endMs, rates, dayOffsetMinutes) {
  const db = env.DB;
  await metaSpendSchema(db);
  const now = Date.now();
  const states = await metaSpendSyncStates(db);
  const warnings = [], failed = new Set(), refreshes = [];
  await metaSpendSettleEach(accounts, async account => {
    const state = states.get(account.id);
    const { since, today } = accountLocalWindow(account, startMs, endMs, now);
    const floor = shiftDay(today, -(META_SPEND_MAX_BACKFILL_DAYS - 1));
    const wanted = [since, floor].sort().at(-1);
    const missingHistory = !state?.covered_from || state.covered_from > wanted;
    const stale = !state?.last_sync_at || now - state.last_sync_at > META_SPEND_STALE_MS;
    try {
      if (missingHistory) {
        const backfillTo = state?.covered_from ? shiftDay(state.covered_from, -1) : today;
        await metaSpendSyncWindow(env, account, wanted, backfillTo, rates, state);
        if (state?.covered_from && stale) refreshes.push({ account, today, coverage: { ...state, covered_from: wanted } });
      } else if (stale) {
        refreshes.push({ account, today, coverage: state });
      }
    } catch (error) {
      if (missingHistory) failed.add(account.id);
      warnings.push(`${account.name}: ${String(error.message || 'Meta spend sync failed').slice(0, 200)}`);
    }
  });
  if (refreshes.length) {
    refreshes.sort((a, b) => (a.coverage?.last_sync_at || 0) - (b.coverage?.last_sync_at || 0));
    const refresh = metaSpendSettleEach(refreshes, ({ account, today, coverage }) =>
      metaSpendSyncWindow(env, account, shiftDay(today, -(META_SPEND_RECENT_DAYS - 1)), today, rates, coverage));
    if (ctx?.waitUntil) ctx.waitUntil(refresh);
    else await refresh;
  }
  // The reports only need spend per report day and campaign: with an offset the hours are summed in D1 (a
  // row at the day's first hour), since 30 days of hours is ~270k rows, too many for the worker's memory.
  // spend_usd stays null for the day when any of its hours had no exchange rate.
  const { results } = Number.isFinite(dayOffsetMinutes)
    ? await db.prepare(`SELECT account_id, campaign_id, MAX(campaign_name) AS campaign_name,
        CAST((hour_start + ?1) / 86400 AS INTEGER) * 86400 - ?1 AS hour_start, MAX(account_tz) AS account_tz, MAX(currency) AS currency,
        SUM(spend) AS spend, CASE WHEN COUNT(spend_usd) = COUNT(*) THEN SUM(spend_usd) END AS spend_usd,
        SUM(impressions) AS impressions, SUM(clicks) AS clicks
        FROM meta_spend_hourly WHERE hour_start >= ?2 AND hour_start < ?3
        GROUP BY account_id, campaign_id, CAST((hour_start + ?1) / 86400 AS INTEGER)`)
      .bind(Math.round(dayOffsetMinutes * 60), Math.floor(startMs / 1000), Math.floor(endMs / 1000)).all()
    : await db.prepare(`SELECT account_id, campaign_id, campaign_name, hour_start, account_tz, currency,
      spend, spend_usd, impressions, clicks FROM meta_spend_hourly WHERE hour_start >= ? AND hour_start < ?`)
    .bind(Math.floor(startMs / 1000), Math.floor(endMs / 1000)).all();
  const knownIds = await db.prepare('SELECT account_id, campaign_id FROM meta_spend_campaign').all();
  const fresh = await metaSpendSyncStates(db);
  const syncedAt = accounts.length ? Math.min(...accounts.map(a => fresh.get(a.id)?.last_sync_at || now)) : now;
  return { rows: results || [], known: knownIds.results || [], warnings, failed, syncedAt };
}

/**
 * Meta campaign spend bucketed by UTC hour for [startMs, endMs).
 * Uses D1 (binding DB) when bound, otherwise reads the Meta Insights API live with a short cache.
 */
async function metaSpendHourly(env, ctx, startMs, endMs, dayOffsetMinutes) {
  if (!env.META_SPEND_TOKEN) return { status: 'not_configured', rows: [], accounts: [], known: [], warnings: [], failed: new Set() };
  let accounts;
  try {
    accounts = await metaSpendAccounts(env);
  } catch (error) {
    return { status: 'unavailable', rows: [], accounts: [], known: [], failed: new Set(),
      warnings: [`Meta ad accounts: ${String(error.message || 'unavailable').slice(0, 200)}`] };
  }
  const rates = await metaSpendRates(env, accounts.map(a => a.currency));
  const result = env.DB
    ? await metaSpendStored(env, ctx, accounts, startMs, endMs, rates, dayOffsetMinutes)
    : await metaSpendLive(env, accounts, startMs, endMs, rates);
  const known = result.known || result.rows.map(row => ({ account_id: row.account_id, campaign_id: row.campaign_id }));
  const unpriced = accounts.filter(a => metaSpendToUsd(1, a.currency, rates) === null);
  for (const account of unpriced) result.failed.add(account.id);
  const missingRates = [...new Set(unpriced.map(a => a.currency))];
  if (missingRates.length) result.warnings.push(`No USD exchange rate for ${missingRates.join(', ')} (rate service unreachable; FX_USD_RATES can set one); those accounts keep Adjust spend.`);
  return { status: env.DB ? 'stored' : 'live', accounts, ...result, known };
}

/**
 * Replaces Adjust's daily network cost of Meta campaigns with Meta hourly spend re-bucketed into the
 * report offset, so spend and Adjust revenue share the same calendar day.
 */
/**
 * Puts Meta hourly spend on the Adjust rows of the same day and campaign. With `shared` ({labels, leftovers})
 * the rows can come in day pieces: spend with no Adjust row in its piece is kept in `leftovers`, to be placed
 * once every piece is seen (placeMetaLeftovers), since another piece may hold the campaign's row.
 */
function alignMetaSpend(rows, meta, offsetMinutes, shared = null) {
  const usable = meta.rows.filter(row => row.spend_usd !== null && row.spend_usd !== undefined && !meta.failed.has(row.account_id));
  const covered = new Set(meta.known.filter(item => !meta.failed.has(item.account_id)).map(item => String(item.campaign_id)));
  for (const row of meta.rows) if (row.spend_usd === null || row.spend_usd === undefined) covered.delete(String(row.campaign_id));
  const spendByKey = new Map();
  for (const row of usable) {
    if (!covered.has(String(row.campaign_id))) continue;
    const day = isoDay(row.hour_start * 1000 + offsetMinutes * 60000);
    const key = day + '\0' + row.campaign_id;
    const item = spendByKey.get(key) || { day, account_id: row.account_id, campaign_id: String(row.campaign_id), campaign_name: row.campaign_name, spend: 0, impressions: 0, clicks: 0 };
    item.spend += Number(row.spend_usd);
    item.impressions += Number(row.impressions || 0);
    item.clicks += Number(row.clicks || 0);
    spendByKey.set(key, item);
  }
  const rowsByKey = new Map(), labelById = shared?.labels || new Map();
  for (const row of rows) {
    const id = campaignIdFromLabel(row.campaign);
    if (!id || !covered.has(id)) continue;
    row.spend_source = 'meta_hourly';
    row.adjust_network_cost = Number(row.network_cost || 0);
    row.network_cost = 0;
    if (!labelById.has(id)) labelById.set(id, row);
    const key = String(row.day || '').slice(0, 10) + '\0' + id;
    if (!rowsByKey.has(key)) rowsByKey.set(key, []);
    rowsByKey.get(key).push(row);
  }
  let replaced = 0;
  const leftovers = shared?.leftovers || [];
  for (const [key, item] of spendByKey) {
    const targets = rowsByKey.get(key);
    if (targets?.length) {
      const weights = targets.map(r => r.adjust_network_cost || 0);
      const fallback = targets.map(r => Number(r.installs || 0));
      const base = weights.some(Boolean) ? weights : fallback.some(Boolean) ? fallback : targets.map(() => 1);
      const total = base.reduce((sum, value) => sum + value, 0);
      targets.forEach((target, i) => { target.network_cost = item.spend * base[i] / total; });
      replaced++;
      continue;
    }
    leftovers.push(item);
  }
  if (shared) return { replaced };
  return { replaced, ...placeMetaLeftovers(rows, leftovers, labelById), covered_campaigns: covered.size };
}

/** Adds rows for Meta spend that had no Adjust row on its day; returns how many and the spend left out. */
function placeMetaLeftovers(rows, items, labelById) {
  let added = 0;
  const excluded = new Map();
  for (const item of items) {
    const template = labelById.get(item.campaign_id);
    // Adjust has no row for this campaign in the period (no attributed install). The app code in the campaign
    // name ("V34 Money…", "vio_v046_…") says which app paid for it; campaigns with no code are other people's
    // ads in shared ad accounts (shops, clinics…), so they are left out of cost and listed separately.
    const code = template ? null : metaCampaignAppCode(item.campaign_name);
    if (!template && !code) {
      const gone = excluded.get(item.campaign_id) || { campaign_id: item.campaign_id, campaign_name: item.campaign_name || '', account_id: item.account_id, spend: 0 };
      gone.spend += item.spend;
      excluded.set(item.campaign_id, gone);
      continue;
    }
    rows.push({
      day: item.day,
      app: template?.app ?? code,
      network: template?.network ?? 'Facebook (Meta spend)',
      campaign: template?.campaign ?? `${item.campaign_name} (${item.campaign_id})`,
      installs: 0, clicks: 0, impressions: 0, ad_revenue: 0,
      network_cost: item.spend,
      spend_source: 'meta_hourly'
    });
    added++;
  }
  return { added, excluded: [...excluded.values()].sort((a, b) => b.spend - a.spend) };
}

/** Campaigns whose Meta spend is used, as alignMetaSpend counts them. */
function metaCoveredCount(meta) {
  const covered = new Set(meta.known.filter(item => !meta.failed.has(item.account_id)).map(item => String(item.campaign_id)));
  for (const row of meta.rows) if (row.spend_usd === null || row.spend_usd === undefined) covered.delete(String(row.campaign_id));
  return covered.size;
}

function metaCampaignAppCode(name) {
  const match = String(name || '').match(/(?:^|[^a-z0-9])v\s?0*(\d{1,3})(?![0-9])/i);
  return match && Number(match[1]) > 0 ? 'V' + match[1].padStart(3, '0') : null;
}

function metaSpendSummary(meta, alignment, offsetMinutes) {
  return {
    source: meta.status,
    utc_offset: formatUtcOffset(offsetMinutes),
    accounts: meta.accounts.map(a => ({ id: a.id, name: a.name, timezone: a.timezone, currency: a.currency, failed: meta.failed?.has(a.id) || false })),
    synced_at: meta.syncedAt ? new Date(meta.syncedAt).toISOString() : null,
    covered_campaigns: alignment?.covered_campaigns || 0,
    excluded: metaExcludedSummary(meta, alignment),
    warnings: meta.warnings || []
  };
}

function metaExcludedSummary(meta, alignment) {
  const list = alignment?.excluded || [];
  const names = new Map((meta.accounts || []).map(a => [a.id, a.name]));
  return {
    spend: Math.round(list.reduce((sum, item) => sum + item.spend, 0) * 100) / 100,
    count: list.length,
    campaigns: list.slice(0, 150).map(item => ({ ...item, spend: Math.round(item.spend * 100) / 100, account_name: names.get(item.account_id) || item.account_id }))
  };
}

async function metaSpendRoute(request, env, user) {
  const url = new URL(request.url);
  // Exchange rates for the display-currency picker: units of each currency per USD, same source as the spend sync.
  if (url.pathname === '/api/meta-spend/fx' && request.method === 'GET') {
    const rates = await metaSpendRates(env, ['VND', 'EUR', 'GBP', 'JPY', 'KRW', 'CNY', 'THB', 'INR', 'IDR', 'PHP', 'SGD']);
    const clean = Object.fromEntries(Object.entries(rates).filter(([code, rate]) => /^[A-Z]{3}$/.test(code) && rate > 0));
    if (Object.keys(clean).length < 2) return json({ error: 'Exchange rates are unavailable right now. Try again later.' }, 503);
    return json({ rates: { ...clean, USD: 1 } });
  }
  if (url.pathname === '/api/meta-spend/status' && request.method === 'GET') {
    if (!env.META_SPEND_TOKEN) return json({ configured: false, storage: Boolean(env.DB) });
    const accounts = await metaSpendAccounts(env).catch(error => ({ error: String(error.message || error) }));
    let states = [];
    if (env.DB) {
      await metaSpendSchema(env.DB);
      states = [...(await metaSpendSyncStates(env.DB)).values()];
    }
    return json({ configured: true, storage: Boolean(env.DB), accounts, sync: states });
  }
  if (url.pathname === '/api/meta-spend/sync' && request.method === 'POST') {
    if (user.role !== 'admin') return json({ error: 'Admin access required.' }, 403);
    if (request.headers.get('origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);
    if (!env.DB) return json({ error: 'Bind a D1 database as DB to store Meta spend.' }, 409);
    const days = Number(url.searchParams.get('days') || META_SPEND_RECENT_DAYS);
    return json(await syncMetaSpendRecent(env, Number.isFinite(days) ? days : META_SPEND_RECENT_DAYS));
  }
  return json({ error: 'Not found.' }, 404);
}
