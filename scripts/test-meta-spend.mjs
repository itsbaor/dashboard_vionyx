import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const source = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
let instance = 0;
const loadWorker = async () => (await import('data:text/javascript;base64,' +
  Buffer.from(source + `\n// instance ${instance++}`).toString('base64'))).default;

const baseEnv = {
  AUTH_SESSION_SECRET: 'fixture-with-no-production-credentials',
  DASHBOARD_ADMIN_EMAIL: 'admin@example.test', DASHBOARD_ADMIN_PASSWORD: 'fixture-admin',
  DASHBOARD_MEMBER_EMAIL: 'member@example.test', DASHBOARD_MEMBER_PASSWORD: 'fixture-member',
  ADJUST_API_TOKEN: 'adjust-fixture-token',
  META_SPEND_TOKEN: 'meta-fixture-token-1234567890',
  FX_USD_RATES: '{"VND":25000}'
};
const origin = 'https://dashboard.example.test';

const ACCOUNTS = [
  { id: 'act_100001', name: 'US account', timezone_name: 'America/Los_Angeles', currency: 'USD' },
  { id: 'act_100002', name: 'VN account', timezone_name: 'Asia/Ho_Chi_Minh', currency: 'VND' }
];
const INSIGHTS = {
  act_100001: [
    { date_start: '2026-11-19', hour: 8, campaign_id: '111111', campaign_name: 'LA camp', spend: '5' },
    { date_start: '2026-11-19', hour: 9, campaign_id: '111111', campaign_name: 'LA camp', spend: '7' },
    { date_start: '2026-11-20', hour: 8, campaign_id: '111111', campaign_name: 'LA camp', spend: '3' },
    { date_start: '2026-11-20', hour: 9, campaign_id: '111111', campaign_name: 'LA camp', spend: '100' },
    { date_start: '2026-11-19', hour: 12, campaign_id: '333333', campaign_name: 'vio_v34 Meta only camp', spend: '2' },
    { date_start: '2026-11-19', hour: 13, campaign_id: '555555', campaign_name: 'ÁO GIÓ NAM - Bản sao', spend: '6' },
    { date_start: '2026-11-19', hour: 10, campaign_id: '444444', campaign_name: 'Unnamed in Adjust', spend: '4' }
  ],
  act_100002: [
    { date_start: '2026-11-20', hour: 0, campaign_id: '222222', campaign_name: 'VN camp', spend: '250000' },
    { date_start: '2026-11-20', hour: 23, campaign_id: '222222', campaign_name: 'VN camp', spend: '250000' },
    { date_start: '2026-11-21', hour: 0, campaign_id: '222222', campaign_name: 'VN camp', spend: '999999' }
  ]
};
const ADJUST_ROWS = [
  { day: '2026-11-20', app: 'V019_drama', network: 'Facebook Installs', campaign: 'LA camp (111111)', installs: '40', network_cost: '40', ad_revenue: '12', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Instagram Installs', campaign: 'LA camp (111111)', installs: '10', network_cost: '10', ad_revenue: '3', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Facebook Installs', campaign: 'VN camp (222222)', installs: '20', network_cost: '18', ad_revenue: '30', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Facebook (Ad Spend)', campaign: '444444', installs: '0', network_cost: '9', ad_revenue: '0', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Google Ads ACI', campaign: 'Google UAC (999999)', installs: '5', network_cost: '5', ad_revenue: '4', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Organic', campaign: 'Organic', installs: '50', network_cost: '0', ad_revenue: '9', clicks: '0', impressions: '0' }
];

const ADJUST_GEO_ROWS = [
  { day: '2026-11-20', app: 'V019_drama', network: 'Facebook Installs', campaign: 'LA camp (111111)', country_code: 'us', country: 'United States', installs: '30', network_cost: '30', ad_revenue: '9', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Facebook Installs', campaign: 'LA camp (111111)', country_code: 'ca', country: 'Canada', installs: '10', network_cost: '10', ad_revenue: '3', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Instagram Installs', campaign: 'LA camp (111111)', country_code: 'us', country: 'United States', installs: '10', network_cost: '10', ad_revenue: '3', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Facebook Installs', campaign: 'VN camp (222222)', country_code: 'vn', country: 'Vietnam', installs: '20', network_cost: '18', ad_revenue: '30', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Facebook (Ad Spend)', campaign: '444444', country_code: 'us', country: 'United States', installs: '0', network_cost: '9', ad_revenue: '0', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Google Ads ACI', campaign: 'Google UAC (999999)', country_code: 'br', country: 'Brazil', installs: '5', network_cost: '5', ad_revenue: '4', clicks: '0', impressions: '0' },
  { day: '2026-11-20', app: 'V019_drama', network: 'Organic', campaign: 'Organic', country_code: 'zz', country: 'Unknown', installs: '50', network_cost: '0', ad_revenue: '9', clicks: '0', impressions: '0' }
];

let metaSlow = 0, metaListFail = false;
let adjustQueries = [], cohortQueries = [], cohortDown = false, insightCalls = 0, fxCalls = 0, fxUp = true;
// Rates published for one past day (none by default: every day falls back to the latest rates).
let DAY_RATES = {}, dayCalls = [];
globalThis.fetch = async resource => {
  const url = new URL(resource);
  const dated = /currency-api@(\d{4}-\d{2}-\d{2})\//.exec(url.pathname)?.[1] || /^(\d{4}-\d{2}-\d{2})\.currency-api\./.exec(url.hostname)?.[1];
  if (dated) {
    dayCalls.push(dated);
    return DAY_RATES[dated] && fxUp ? Response.json({ date: dated, usd: { vnd: DAY_RATES[dated], eur: 0.9 } }) : new Response('not published', { status: 404 });
  }
  if (url.pathname.endsWith('/currencies/usd.min.json')) {
    fxCalls++;
    return fxUp ? Response.json({ date: '2026-11-20', usd: { vnd: 25000, eur: 0.9 } }) : new Response('down', { status: 503 });
  }
  if (url.hostname === 'automate.adjust.com') {
    const [from, to] = String(url.searchParams.get('date_period') || '').split(':');
    const inPeriod = row => !from || !row.day || (row.day >= from && row.day <= to);
    if (url.searchParams.get('metrics') === 'ad_revenue_d0') {
      cohortQueries.push(Object.fromEntries(url.searchParams));
      if (cohortDown) return new Response('{"detail":"bad metric"}', { status: 400 });
      return Response.json({ rows: ADJUST_GEO_ROWS.filter(inPeriod).map(row => ({ ...row, ad_revenue_d0: String(Number(row.ad_revenue || 0) / 2) })) });
    }
    adjustQueries.push(Object.fromEntries(url.searchParams));
    const source = url.searchParams.get('dimensions').includes('country_code') ? ADJUST_GEO_ROWS : ADJUST_ROWS;
    return Response.json({ rows: source.filter(inPeriod).map(row => ({ ...row })) });
  }
  assert.equal(url.hostname, 'graph.facebook.com');
  if (metaSlow) await new Promise(resolve => setTimeout(resolve, metaSlow));
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, '');
  if (path === 'me/adaccounts') return metaListFail
    ? Response.json({ error: { message: 'Too many calls to this ad account', code: 80004, error_subcode: 2446079 } }, { status: 400 })
    : Response.json({ data: ACCOUNTS });
  const [account, edge] = path.split('/');
  if (edge === 'insights') {
    insightCalls++;
    assert.equal(url.searchParams.get('breakdowns'), 'hourly_stats_aggregated_by_advertiser_time_zone');
    const { since, until } = JSON.parse(url.searchParams.get('time_range'));
    const rows = INSIGHTS[account].filter(r => r.date_start >= since && r.date_start <= until).map(r => ({
      campaign_id: r.campaign_id, campaign_name: r.campaign_name, spend: r.spend, impressions: '0', clicks: '0',
      date_start: r.date_start, date_stop: r.date_start,
      hourly_stats_aggregated_by_advertiser_time_zone: `${String(r.hour).padStart(2, '0')}:00:00 - ${String(r.hour).padStart(2, '0')}:59:59`
    }));
    const after = url.searchParams.get('after');
    const half = Math.ceil(rows.length / 2);
    if (!after && rows.length > 1) return Response.json({ data: rows.slice(0, half), paging: { cursors: { after: 'page2' }, next: 'https://graph.facebook.com/next' } });
    return Response.json({ data: after ? rows.slice(half) : rows });
  }
  throw new Error('Unexpected fixture path ' + path);
};

function d1() {
  const db = new DatabaseSync(':memory:');
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { db.prepare(sql).run(...args); return { success: true }; }
  });
  return {
    raw: db,
    prepare: sql => statement(sql),
    batch: async statements => {
      db.exec('BEGIN');
      try {
        const out = statements.map(s => { db.prepare(s.sql).run(...s.args); return { success: true }; });
        db.exec('COMMIT');
        return out;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}

async function session(worker, env) {
  const response = await worker.fetch(new Request(origin + '/api/auth/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.test', password: 'fixture-admin' })
  }), env);
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function uaDate(worker, env, cookie, date, offset, ctx) {
  const response = await worker.fetch(new Request(`${origin}/api/ua-date?date=${date}&utc_offset=${encodeURIComponent(offset)}`, {
    headers: { cookie }
  }), env, ctx);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.adjust;
}

const byId = (adjust, id) => adjust.campaigns.find(c => c.campaign.includes(`(${id})`));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

{
  const worker = await loadWorker();
  const env = { ...baseEnv };
  const cookie = await session(worker, env);
  const adjust = await uaDate(worker, env, cookie, '2026-11-20', '+07:00');
  assert.equal(adjustQueries.at(-1).utc_offset, '+07:00');
  assert.equal(adjustQueries.at(-1).date_period, '2026-11-20:2026-11-20');
  assert.equal(adjust.spend_alignment.source, 'live');
  near(byId(adjust, '111111').spend, 10);
  near(byId(adjust, '111111').adjust_spend, 50);
  assert.equal(byId(adjust, '111111').spend_source, 'meta_hourly');
  near(byId(adjust, '222222').spend, 20);
  near(byId(adjust, '999999').spend, 5);
  assert.equal(byId(adjust, '999999').spend_source, 'adjust');
  near(byId(adjust, '333333').spend, 2);
  // Not in Adjust: the app code in the name decides the app; no code = someone else's ad, not counted.
  assert.equal(byId(adjust, '333333').app, 'V034');
  assert.equal(byId(adjust, '555555'), undefined);
  assert.equal(adjust.spend_alignment.excluded.count, 1);
  near(adjust.spend_alignment.excluded.spend, 6);
  assert.equal(adjust.spend_alignment.excluded.campaigns[0].campaign_name, 'ÁO GIÓ NAM - Bản sao');
  near(adjust.spend, 41);
  near(adjust.campaigns.find(c => c.campaign === '444444').spend, 4);
  console.log('live mode, UTC+7: Meta spend re-bucketed by hour');

  const pacific = await uaDate(worker, env, cookie, '2026-11-20', '-08:00');
  assert.equal(adjustQueries.at(-1).utc_offset, '-08:00');
  near(byId(pacific, '111111').spend, 103);
  console.log('live mode, UTC-8: day boundaries follow the selected offset');

  // A period report keeps one campaign on one row per day: Facebook + Instagram installs and the Meta spend together.
  const response = await worker.fetch(new Request(`${origin}/api/ua?period=custom&start=2026-11-20&end=2026-11-21&utc_offset=%2B07:00`, { headers: { cookie } }), env);
  const period = (await response.json()).adjust;
  const la = period.campaigns.filter(c => c.campaign.includes('(111111)') && c.day === '2026-11-20');
  assert.equal(la.length, 1);
  assert.deepEqual([la[0].network, la[0].installs, la[0].ad_revenue], ['Meta', 50, 15]);
  near(la[0].spend, 10);
  near(la[0].same_day_roas, 1.5);
  assert.equal(period.campaigns.find(c => c.campaign.includes('(999999)')).network, 'Google Ads');
  assert.ok(Math.abs(period.campaigns.reduce((sum, c) => sum + c.spend, 0) - period.spend) < 0.01);
  console.log('period report: one row per campaign and day across Meta placements');
}

{
  const worker = await loadWorker();
  const env = { ...baseEnv, FX_USD_RATES: '' };
  const cookie = await session(worker, env);
  fxCalls = 0;
  const adjust = await uaDate(worker, env, cookie, '2026-11-20', '+07:00');
  near(byId(adjust, '222222').spend, 20);
  assert.equal(byId(adjust, '222222').spend_source, 'meta_hourly');
  assert.ok(!adjust.spend_alignment.warnings.some(w => w.includes('VND')));
  await uaDate(worker, env, cookie, '2026-11-20', '-08:00');
  assert.equal(fxCalls, 1, 'fetched rates are cached');
  // The display-currency picker reads the same cached rates.
  const fx = await (await worker.fetch(new Request(`${origin}/api/meta-spend/fx`, { headers: { cookie } }), env)).json();
  assert.equal(fx.rates.USD, 1);
  assert.ok(fx.rates.VND > 0);
  assert.equal(fxCalls, 1);
  assert.equal((await worker.fetch(new Request(`${origin}/api/meta-spend/fx`), env)).status, 401);
  console.log('no FX_USD_RATES: VND rate fetched automatically and cached');
}

{
  const worker = await loadWorker();
  const env = { ...baseEnv, FX_USD_RATES: '{"vnd":50000}' };
  const cookie = await session(worker, env);
  fxCalls = 0;
  const adjust = await uaDate(worker, env, cookie, '2026-11-20', '+07:00');
  near(byId(adjust, '222222').spend, 10);
  assert.equal(fxCalls, 0, 'an override for every currency skips the rate service');
  console.log('FX_USD_RATES overrides the fetched rate');
}

{
  const worker = await loadWorker();
  const env = { ...baseEnv, FX_USD_RATES: '' };
  const cookie = await session(worker, env);
  fxUp = false;
  const adjust = await uaDate(worker, env, cookie, '2026-11-20', '+07:00');
  fxUp = true;
  near(byId(adjust, '222222').spend, 18);
  assert.equal(byId(adjust, '222222').spend_source, 'adjust');
  near(byId(adjust, '111111').spend, 10);
  assert.ok(adjust.spend_alignment.warnings.some(w => w.includes('VND')));
  console.log('rate service down: that account keeps Adjust spend and warns');
}

{
  const worker = await loadWorker();
  const db = d1();
  const env = { ...baseEnv, DB: db };
  const cookie = await session(worker, env);
  const pending = [];
  const ctx = { waitUntil: promise => pending.push(promise) };
  insightCalls = 0;
  const adjust = await uaDate(worker, env, cookie, '2026-11-20', '+07:00', ctx);
  assert.equal(adjust.spend_alignment.source, 'stored');
  near(byId(adjust, '111111').spend, 10);
  near(byId(adjust, '222222').spend, 20);
  const stored = db.raw.prepare('SELECT COUNT(*) AS n FROM meta_spend_hourly').get().n;
  assert.equal(stored, 10);
  const callsAfterBackfill = insightCalls;
  const again = await uaDate(worker, env, cookie, '2026-11-20', '+07:00', ctx);
  await Promise.all(pending);
  assert.equal(insightCalls, callsAfterBackfill, 'fresh stored data must not call Meta again');
  near(byId(again, '111111').spend, 10);

  db.raw.prepare("UPDATE meta_spend_hourly SET spend = 999, spend_usd = 999 WHERE campaign_id = '111111'").run();
  const sync = await worker.fetch(new Request(origin + '/api/meta-spend/sync?days=40', {
    method: 'POST', headers: { cookie, origin }
  }), env, ctx);
  assert.equal(sync.status, 200);
  const synced = await sync.json();
  assert.equal(synced.errors.length, 0);
  const restored = db.raw.prepare("SELECT SUM(spend) AS s FROM meta_spend_hourly WHERE campaign_id = '111111'").get().s;
  assert.equal(restored, 115);
  assert.ok(synced.synced.some(s => s.written > 0), 'revised hours are written');

  const resync = await worker.fetch(new Request(origin + '/api/meta-spend/sync?days=40', {
    method: 'POST', headers: { cookie, origin }
  }), env, ctx);
  const resynced = await resync.json();
  assert.equal(resynced.errors.length, 0);
  assert.ok(resynced.synced.every(s => s.written === 0), 'an unchanged window writes nothing');
  assert.equal(db.raw.prepare("SELECT SUM(spend) AS s FROM meta_spend_hourly WHERE campaign_id = '111111'").get().s, 115);
  console.log('stored mode: backfill once, serve from D1, sync writes only revised hours');
}

{
  // Meta rate-limits the account listing (#80004): the list saved in D1 keeps Meta spend in the report.
  const db = d1();
  const env = { ...baseEnv, DB: db };
  const first = await loadWorker();
  const cookie = await session(first, env);
  const ok = await uaDate(first, env, cookie, '2026-11-20', '+07:00', { waitUntil() {} });
  assert.equal(ok.spend_alignment.source, 'stored');
  assert.ok(db.raw.prepare('SELECT COUNT(*) AS n FROM meta_spend_account').get().n > 0, 'account list is saved');
  metaListFail = true;
  try {
    const later = await loadWorker();
    const limited = await uaDate(later, env, await session(later, env), '2026-11-20', '+07:00', { waitUntil() {} });
    assert.equal(limited.spend_alignment.source, 'stored');
    near(byId(limited, '111111').spend, 10);
    db.raw.prepare('DELETE FROM meta_spend_account').run();
    const fresh = await loadWorker();
    const fromSync = await uaDate(fresh, env, await session(fresh, env), '2026-11-20', '+07:00', { waitUntil() {} });
    assert.equal(fromSync.spend_alignment.source, 'stored');
    near(byId(fromSync, '111111').spend, 10);
  } finally { metaListFail = false; }
  console.log('account listing rate-limited: the saved list (or the synced accounts) keeps Meta spend');
}

{
  const worker = await loadWorker();
  const env = { ...baseEnv, META_SPEND_TOKEN: '' };
  const cookie = await session(worker, env);
  const adjust = await uaDate(worker, env, cookie, '2026-11-20', '+07:00');
  assert.equal(adjust.spend_alignment.source, 'not_configured');
  near(byId(adjust, '111111').spend, 50);
  console.log('no Meta token: Adjust spend unchanged');
}

{
  const worker = await loadWorker();
  const env = { ...baseEnv };
  const cookie = await session(worker, env);
  const get = date => worker.fetch(new Request(`${origin}/api/ua-geo?date=${date}&utc_offset=%2B07:00`, { headers: { cookie } }), env);
  const response = await get('2026-11-20');
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  const geo = body.geo;
  assert.equal(adjustQueries.at(-1).dimensions, 'day,app,network,campaign,country_code,country');
  const rows = geo.rows.map(r => Object.fromEntries(geo.columns.map((c, i) => [c, i === 0 ? geo.apps[r[i]] : i === 2 ? geo.campaigns[r[i]] : r[i]])));
  const find = (campaign, network, code) => rows.find(r => r.campaign.includes(campaign) && r.network === network && r.country_code === code);
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-3, `${actual} != ${expected}`);
  close(find('111111', 'Meta', 'US').spend, 8);
  close(find('111111', 'Meta', 'CA').spend, 2);
  assert.equal(find('111111', 'Meta', 'US').installs, 40);
  assert.equal(find('111111', 'Meta', 'US').meta_hourly, 1);
  assert.equal(geo.countries.CA, 'Canada');
  close(find('222222', 'Meta', 'VN').spend, 20);
  close(find('999999', 'Google Ads', 'BR').spend, 5);
  assert.equal(find('999999', 'Google Ads', 'BR').meta_hourly, 0);
  const organic = rows.find(r => r.campaign === 'Organic');
  assert.equal(organic.country_code, '');
  assert.equal(organic.network, 'Organic');
  assert.equal(organic.installs, 50);
  const metaOnly = rows.find(r => r.campaign.includes('333333'));
  assert.equal(metaOnly.country_code, '');
  close(metaOnly.spend, 2);
  close(rows.reduce((sum, r) => sum + r.spend, 0), 41);
  close(rows.reduce((sum, r) => sum + r.ad_revenue, 0), 58);
  assert.equal(geo.spend_alignment.source, 'live');
  assert.equal((await get('2026-02-30')).status, 400);
  assert.equal((await get('2999-01-01')).status, 400);
  assert.equal((await get('nope')).status, 400);
  // The dashboard period works the same way (one date range for the whole UA screen).
  const ranged = await (await worker.fetch(new Request(`${origin}/api/ua-geo?period=custom&start=2026-11-20&end=2026-11-20&utc_offset=%2B07:00`, { headers: { cookie } }), env)).json();
  assert.equal(adjustQueries.at(-1).date_period, '2026-11-20:2026-11-20');
  assert.deepEqual(ranged.geo.rows, geo.rows);
  assert.equal(ranged.geo.end, '2026-11-20');
  // A long range is asked one day at a time (one big call runs the worker out of memory) and adds up the same.
  const before = adjustQueries.length;
  const week = await (await worker.fetch(new Request(`${origin}/api/ua-geo?period=custom&start=2026-11-14&end=2026-11-20&utc_offset=%2B07:00`, { headers: { cookie } }), env)).json();
  assert.deepEqual(adjustQueries.slice(before).map(q => q.date_period).sort(), ['14', '15', '16', '17', '18', '19', '20'].map(d => `2026-11-${d}:2026-11-${d}`));
  const sum = (g, col) => g.rows.reduce((s, r) => s + r[g.columns.indexOf(col)], 0);
  for (const col of ['installs', 'ad_revenue', 'rev_d0']) close(sum(week.geo, col), sum(geo, col));
  assert.ok(sum(week.geo, 'spend') >= sum(geo, 'spend'), 'Meta spend of the other days is added, not lost');
  assert.equal(new Set(week.geo.rows.map(r => r.slice(0, 4).join('|'))).size, week.geo.rows.length, 'pieces are merged into one row per key');
  assert.equal(week.geo.start, '2026-11-14');
  assert.equal((await worker.fetch(new Request(`${origin}/api/ua-geo?period=custom&start=2026-11-21&end=2026-11-20`, { headers: { cookie } }), env)).status, 400);
  // Rev D0 comes from a second (cohort) Adjust call with the same rows; if it fails the report still loads.
  assert.equal(cohortQueries.at(-1).cohort_maturity, 'immature');
  assert.equal(geo.columns.at(-1), 'rev_d0');
  assert.equal(geo.rev_d0.available, true);
  close(rows.reduce((sum, r) => sum + r.rev_d0, 0), 29);
  cohortDown = true;
  const down = await (await worker.fetch(new Request(`${origin}/api/ua-geo?period=custom&start=2026-11-19&end=2026-11-20&utc_offset=%2B07:00`, { headers: { cookie } }), env)).json();
  cohortDown = false;
  assert.equal(down.geo.rev_d0.available, false);
  assert.match(down.geo.rev_d0.error, /400/);
  assert.ok(down.geo.rows.length > 0);
  const anonymous = await worker.fetch(new Request(`${origin}/api/ua-geo?date=2026-11-20`), env);
  assert.equal(anonymous.status, 401);
  // Meta slow to answer (history to fetch, rate limit): the report does not wait past META_SPEND_WAIT_MS.
  // It answers with Adjust spend and says so; the Meta sync carries on through waitUntil.
  metaSlow = 400;
  const later = [], slowCtx = { waitUntil: promise => later.push(promise) };
  const began = Date.now();
  const slow = await (await worker.fetch(new Request(`${origin}/api/ua-geo?period=custom&start=2026-11-20&end=2026-11-21&utc_offset=%2B07:00`, { headers: { cookie } }), { ...env, META_SPEND_WAIT_MS: '60' }, slowCtx)).json();
  assert.ok(Date.now() - began < 1500, 'report waited for Meta: ' + (Date.now() - began) + ' ms');
  assert.equal(slow.geo.spend_alignment.source, 'unavailable');
  assert.match(slow.geo.spend_alignment.warnings.join(' '), /still syncing/);
  assert.ok(slow.geo.rows.length > 0 && later.length > 0);
  await Promise.allSettled(later);
  metaSlow = 0;
  console.log('country report: Meta spend split by Adjust cost share per country, totals match');
}

{
  const store = new Map();
  globalThis.caches = { default: {
    match: async key => { const hit = store.get(key.url); return hit ? new Response(hit.body, { status: 200, headers: hit.headers }) : undefined; },
    put: async (key, response) => { store.set(key.url, { body: await response.text(), headers: [...response.headers] }); }
  } };
  const worker = await loadWorker();
  const env = { ...baseEnv };
  const cookie = await session(worker, env);
  const get = (query, headers = { cookie }) => worker.fetch(new Request(`${origin}/api/ua-date?${query}`, { headers }), env);
  const before = adjustQueries.length;
  const first = await get('utc_offset=%2B07:00&date=2026-11-20');
  assert.equal(first.headers.get('x-edge-cache'), 'MISS');
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const second = await get('date=2026-11-20&utc_offset=%2B07:00');
  assert.equal(second.headers.get('x-edge-cache'), 'HIT', 'parameter order does not split the cache');
  assert.equal(second.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await second.json(), await first.json());
  assert.equal(adjustQueries.length, before + 1);
  const stored = [...store.values()][0].headers.find(([k]) => k === 'cache-control')[1];
  assert.equal(stored, 'public, max-age=3600', 'an old day is kept for an hour');
  const fresh = await get('date=2026-11-20&utc_offset=%2B07:00&fresh=1');
  assert.equal(fresh.headers.get('x-edge-cache'), 'MISS');
  assert.equal(adjustQueries.length, before + 2);
  // Jump just past the next midnight in UTC+7 (sign in again there, since sessions last 8 hours).
  const RealDate = Date, day = 86400000, shift = day - (RealDate.now() + 7 * 3600000) % day + 60000;
  globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [RealDate.now() + shift])); } static now() { return RealDate.now() + shift; } };
  const nextDay = await get('date=2026-11-20&utc_offset=%2B07:00', { cookie: await session(worker, env) });
  globalThis.Date = RealDate;
  assert.equal(nextDay.headers.get('x-edge-cache'), 'MISS', 'relative periods roll over at midnight');
  assert.equal((await get('date=2026-11-20&utc_offset=%2B07:00', {})).status, 401, 'no session never reads the cache');
  assert.equal((await get('date=nope&utc_offset=%2B07:00')).status, 400);
  assert.equal((await get('date=nope&utc_offset=%2B07:00')).headers.get('x-edge-cache'), 'MISS', 'errors are not cached');
  delete globalThis.caches;
  console.log('edge cache: shared per query, new key each report day, fresh=1 bypasses, needs a session, skips errors');
}

{
  // Spend keeps the rate of the day it was spent: a re-sync later must not reprice it at the later rate.
  DAY_RATES = { '2026-11-20': 20000 };
  dayCalls = [];
  const db = d1();
  const env = { ...baseEnv, DB: db, FX_USD_RATES: '' };
  const worker = await loadWorker();
  const cookie = await session(worker, env);
  const adjust = await uaDate(worker, env, cookie, '2026-11-20', '+07:00', { waitUntil() {} });
  near(byId(adjust, '222222').spend, 25, '500,000 VND at the 20 Nov rate of 20,000');
  const usd = Object.fromEntries(db.raw.prepare("SELECT hour_start, spend_usd FROM meta_spend_hourly WHERE campaign_id = '222222'").all().map(r => [r.hour_start, r.spend_usd]));
  const nov21 = Date.parse('2026-11-21T00:00:00+07:00') / 1000;
  near(usd[nov21], 999999 / 25000, 'a day with no published rates uses the latest rates');
  assert.deepEqual(db.raw.prepare("SELECT day, currency, rate FROM meta_fx_daily").all().map(r => ({ ...r })), [{ day: '2026-11-20', currency: 'VND', rate: 20000 }],
    'a published day is kept in D1, for the ad-account currencies only');
  assert.ok(dayCalls.includes('2026-11-20') && dayCalls.includes('2026-11-21'));
  // A new worker instance reads the kept day from D1, and a later sync reprices the day once its file appears.
  dayCalls = [];
  DAY_RATES = { '2026-11-20': 20000, '2026-11-21': 40000 };
  const later = await loadWorker();
  const sync = await later.fetch(new Request(origin + '/api/meta-spend/sync?days=40', { method: 'POST', headers: { cookie: await session(later, env), origin } }), env, { waitUntil() {} });
  assert.equal(sync.status, 200);
  assert.ok(!dayCalls.includes('2026-11-20'), 'a kept day is not fetched again');
  near(db.raw.prepare("SELECT spend_usd AS u FROM meta_spend_hourly WHERE campaign_id = '222222' AND hour_start = ?").get(nov21).u, 999999 / 40000);
  // FX_USD_RATES still wins over every day.
  const fixed = await loadWorker();
  const overridden = await uaDate(fixed, { ...env, DB: d1(), FX_USD_RATES: '{"VND":50000}' }, await session(fixed, env), '2026-11-20', '+07:00', { waitUntil() {} });
  near(byId(overridden, '222222').spend, 10);
  DAY_RATES = {};
  console.log('exchange rate of the day the spend happened, kept in D1; today uses the latest until its day is published');
}

console.log('Meta spend alignment tests passed');
