import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

// A UA sees only the apps the roster sheet's Username column gives them, in UA Tracking and Campaigns.
const text = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
let copies = 0;
const loadWorker = async () => (await import('data:text/javascript;base64,' + Buffer.from(text + '\n// copy ' + (++copies)).toString('base64'))).default;
const origin = 'https://dashboard.example.test';

const ROSTER = [
  'Mã App,Tên App,Link APP,UA,Admob,MMP,Status,Note,Username',
  'V004,"Drama, Go",https://play.google.com/store/apps/details?id=com.example.drama,Sophie,Vionyx,Adjust,,,sophia',
  'V018,Reels,https://play.google.com/store/apps/details?id=com.example.reels,Phương,Vionyx,Adjust,,,phuong',
  'V019,Spark,https://play.google.com/store/apps/details?id=com.example.spark,Phương,Vionyx,Adjust,,,"phuong, sophia"',
  'V020,Nobody,,,,,,,'
].join('\r\n');
const row = (app, campaign, network, installs, cost, revenue, country = 'us') => ({
  day: '2026-11-20', app, network, campaign, country_code: country, country: country.toUpperCase(),
  installs: String(installs), network_cost: String(cost), ad_revenue: String(revenue), clicks: '1', impressions: '10'
});
const ADJUST = [
  row('V004_drama', 'V004 | US | sophia (111)', 'Facebook Installs', 10, 20, 5),
  row('V004_drama', 'V004 | US | sophia (111)', 'Facebook Installs', 4, 6, 1, 'br'),
  row('V018', 'V18 reels "quoted" ] [ (222)', 'Facebook Installs', 7, 9, 3),
  row('V019_spark', 'Spark UAC (333)', 'Google Ads ACI', 5, 5, 4),
  row('V020', 'Orphan campaign (444)', 'Facebook Installs', 3, 2, 1),
  row('V004_drama', 'Organic', 'Organic', 50, 0, 9)
];

let rosterUp = true, rosterCalls = 0, adjustCalls = 0;
globalThis.fetch = async resource => {
  const url = new URL(resource);
  if (url.hostname === 'docs.google.com') {
    rosterCalls++;
    return rosterUp ? new Response(ROSTER, { headers: { 'content-type': 'text/csv' } }) : new Response('down', { status: 503 });
  }
  assert.equal(url.hostname, 'automate.adjust.com');
  if (url.searchParams.get('metrics') === 'ad_revenue_d0') return Response.json({ rows: [] });
  adjustCalls++;
  return Response.json({ rows: ADJUST.map(item => ({ ...item })) });
};

function d1() {
  const db = new DatabaseSync(':memory:');
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => { db.prepare(sql).run(...args); return { success: true }; }
  });
  return { prepare: sql => statement(sql), batch: async list => list.map(item => { db.prepare(item.sql).run(...item.args); return { success: true }; }) };
}

const env = {
  AUTH_SESSION_SECRET: 'fixture-with-no-production-credentials',
  DASHBOARD_ADMIN_EMAIL: 'admin@example.test', DASHBOARD_ADMIN_PASSWORD: 'fixture-admin',
  DASHBOARD_MEMBER_EMAIL: 'member@example.test', DASHBOARD_MEMBER_PASSWORD: 'fixture-member',
  ADJUST_API_TOKEN: 'adjust-fixture-token', DB: d1()
};
let worker = await loadWorker();
const call = async (path, cookie, data) => worker.fetch(new Request(origin + path, {
  method: data ? 'POST' : 'GET', headers: { origin, ...(cookie && { cookie }), ...(data && { 'content-type': 'application/json' }) }, ...(data && { body: JSON.stringify(data) })
}), env);
const login = async (email, password) => {
  const response = await call('/api/auth/login', '', { email, password });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
};
const admin = await login(env.DASHBOARD_ADMIN_EMAIL, env.DASHBOARD_ADMIN_PASSWORD);
const member = await login(env.DASHBOARD_MEMBER_EMAIL, env.DASHBOARD_MEMBER_PASSWORD);
const ua = {};
for (const username of ['sophia', 'phuong', 'lan']) {
  const made = await (await call('/api/users', admin, { action: 'create', username, name: username })).json();
  ua[username] = await login(username, made.password);
}

const DAY = 'period=custom&start=2026-11-20&end=2026-11-20&utc_offset=%2B07:00';
const report = async cookie => (await (await call('/api/ua?' + DAY, cookie)).json()).adjust;
const apps = data => data.apps.map(item => item.app).sort();

// Admin and the member sign-in see every app.
assert.deepEqual(apps(await report(admin)), ['V004', 'V018', 'V019', 'V020']);
assert.deepEqual(apps(await report(member)), ['V004', 'V018', 'V019', 'V020']);
assert.equal((await report(admin)).scope, undefined);

// A UA: only their apps, totals rebuilt from them, campaigns of other apps gone.
const sophia = await report(ua.sophia);
assert.deepEqual(apps(sophia), ['V004', 'V019']);
assert.deepEqual(sophia.scope, ['V004', 'V019']);
assert.equal(sophia.installs, 10 + 4 + 5 + 50);
assert.equal(sophia.spend, 20 + 6 + 5);
assert.deepEqual([...new Set(sophia.campaigns.map(item => item.app))].sort(), ['V004', 'V019']);
assert.equal(JSON.stringify(sophia).includes('Orphan campaign'), false);
assert.equal(JSON.stringify(sophia).includes('V18 reels'), false);
assert.equal(sophia.app_daily.find(item => item.app === 'V004').spend, 26, 'app_daily carries spend');
assert.deepEqual(apps(await report(ua.phuong)), ['V018', 'V019']);
const lan = await report(ua.lan);
assert.deepEqual(apps(lan), [], 'a UA with no app in the roster sees none');
assert.equal(lan.installs, 0);

// Country report: rows, apps and campaign names cut to the UA's apps, with indexes rebuilt.
const geoOf = async cookie => (await (await call('/api/ua-geo?date=2026-11-20&utc_offset=%2B07:00', cookie)).json()).geo;
const whole = await geoOf(admin), mine = await geoOf(ua.phuong);
assert.equal(whole.rows.length, 6);
assert.deepEqual([...mine.apps].sort(), ['V018', 'V019']);
assert.deepEqual([...mine.campaigns].sort(), ['Spark UAC (333)', 'V18 reels "quoted" ] [ (222)']);
assert.equal(mine.rows.length, 2);
for (const item of mine.rows) assert.ok(mine.apps[item[0]] && mine.campaigns[item[2]]);
assert.equal(mine.rows.find(item => mine.apps[item[0]] === 'V018')[4], 7);

// With the edge cache: one shared country report from Adjust, each UA's copy cut from it; /api/ua kept per UA.
const store = new Map();
globalThis.caches = { default: {
  match: async key => { const hit = store.get(key.url); return hit ? new Response(hit.body, { status: 200, headers: hit.headers }) : undefined; },
  put: async (key, response) => { store.set(key.url, { body: await response.text(), headers: [...response.headers] }); }
} };
const before = adjustCalls;
const cachedWhole = await geoOf(admin);
const afterWhole = adjustCalls;
const cachedSophia = await geoOf(ua.sophia), cachedPhuong = await geoOf(ua.phuong);
assert.equal(adjustCalls, afterWhole, 'UA copies come from the cached shared report');
assert.ok(afterWhole > before);
assert.equal(cachedWhole.rows.length, 6);
assert.deepEqual([...cachedSophia.apps].sort(), ['V004', 'V019']);
assert.equal(cachedSophia.rows.length, 4);
assert.deepEqual(cachedPhuong, mine);
assert.equal([...store.keys()].filter(key => key.includes('ua-geo')).length, 1);
await report(ua.sophia);
await report(admin);
const uaKeys = [...store.keys()].filter(key => key.includes('/api/ua?'));
assert.equal(uaKeys.length, 2, 'the UA report is cached per set of apps');
assert.ok(uaKeys.some(key => key.includes('_scope=V004.V019')));
assert.deepEqual(apps(await report(ua.sophia)), ['V004', 'V019']);
delete globalThis.caches;

// Roster unreachable: the last list is kept; with no list at all a UA gets an error (never every app).
rosterUp = false;
const now = Date.now;
Date.now = () => now() + 10 * 60000;
assert.deepEqual(apps(await report(ua.sophia)), ['V004', 'V019']);
Date.now = now;
worker = await loadWorker();
const down = await call('/api/ua?' + DAY, ua.sophia);
assert.equal(down.status, 503);
assert.match((await down.json()).error, /UA roster/);
assert.equal((await call('/api/ua?' + DAY, admin)).status, 200);
rosterUp = true;
assert.deepEqual(apps(await report(ua.sophia)), ['V004', 'V019']);
assert.ok(rosterCalls >= 3);
console.log('UA scope: roster Username column, UA report and country report cut per UA (cached and not), admin/member see all, roster failure closed.');
