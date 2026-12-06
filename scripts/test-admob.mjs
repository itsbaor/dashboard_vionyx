import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const text = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'))).default;
const sqlite = new DatabaseSync(':memory:');
const statement = (sql, args = []) => ({
  sql, args,
  bind: (...values) => statement(sql, values),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
  run: async () => { sqlite.prepare(sql).run(...args); return { success: true }; }
});
const db = { prepare: sql => statement(sql), batch: async list => list.map(item => { sqlite.prepare(item.sql).run(...item.args); return { success: true }; }) };
const env = {
  DB: db,
  AUTH_SESSION_SECRET: 'fixture-with-no-production-credentials',
  DASHBOARD_ADMIN_EMAIL: 'admin@example.test', DASHBOARD_ADMIN_PASSWORD: 'fixture-admin',
  DASHBOARD_MEMBER_EMAIL: 'member@example.test', DASHBOARD_MEMBER_PASSWORD: 'fixture-member',
  GOOGLE_CLIENT_ID: 'fixture-client', GOOGLE_CLIENT_SECRET: 'fixture-secret', ADMOB_REFRESH_TOKEN: 'fixture-refresh'
};
const origin = 'https://dashboard.example.test';
const specs = [];
globalThis.fetch = async (resource, options = {}) => {
  const url = String(resource);
  if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'fixture-access', expires_in: 3600 });
  if (url === 'https://admob.googleapis.com/v1/accounts') return Response.json({ account: [{ name: 'accounts/pub-1' }] });
  if (url.startsWith('https://admob.googleapis.com/v1/accounts/pub-1/apps?')) return Response.json({ apps: [
    { appId: 'ca-app-pub-1~11', linkedAppInfo: { appStoreId: 'com.example.money' } }, { appId: 'ca-app-pub-1~22', linkedAppInfo: { appStoreId: 'com.example.other' } },
    { appId: 'ca-app-pub-1~33', linkedAppInfo: { appStoreId: 'Com.Example.Second' } }] });
  if (url.startsWith('https://docs.google.com/')) return new Response(['Mã App,Tên App,Link APP,UA,Username',
    'V001,Money,https://play.google.com/store/apps/details?id=com.example.money,Sophie,sophia', 'V002,Other,https://play.google.com/store/apps/details?id=com.example.other,Lan,lan',
    'V003,Second,https://play.google.com/store/apps/details?id=com.example.second,Sophie,sophia'].join('\n'));
  if (url.endsWith('/mediationReport:generate')) {
    const spec = JSON.parse(options.body).reportSpec;
    specs.push(spec);
    return Response.json([{ header: {} },
      { row: { dimensionValues: { APP: { value: 'ca-app-pub-1~11', displayLabel: 'Money Planner' }, COUNTRY: { value: 'US', displayLabel: 'United States' } },
        metricValues: { ESTIMATED_EARNINGS: { microsValue: '2500000' }, IMPRESSIONS: { integerValue: '1000' } } } },
      { footer: {} }]);
  }
  throw new Error('Unexpected fixture URL ' + url);
};
const call = (path, cookies) => worker.fetch(new Request(origin + path, { headers: { origin, ...(cookies && { cookie: cookies }) } }), env);
// Admin: a 7-day AdMob report is for admins only (the team sign-in and UAs see today and yesterday).
const login = await worker.fetch(new Request(origin + '/api/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: env.DASHBOARD_ADMIN_EMAIL, password: env.DASHBOARD_ADMIN_PASSWORD }) }), env);
assert.equal(login.status, 200);
const cookies = login.headers.get('set-cookie').split(';')[0];

const filters = encodeURIComponent(JSON.stringify({ COUNTRY: ['US', 'VN'], APP: ['ca-app-pub-1~11'] }));
const response = await call(`/api/admob/mediation?period=7&dimensions=APP,COUNTRY&metrics=ESTIMATED_EARNINGS,IMPRESSIONS&filters=${filters}`, cookies);
assert.equal(response.status, 200);
const data = await response.json();
// Filters go to AdMob as dimension filters; each row keeps the value next to its label.
assert.deepEqual(specs[0].dimensionFilters, [{ dimension: 'COUNTRY', matchesAny: { values: ['US', 'VN'] } }, { dimension: 'APP', matchesAny: { values: ['ca-app-pub-1~11'] } }]);
assert.deepEqual(data.rows, [{ APP: 'Money Planner', '@APP': 'ca-app-pub-1~11', COUNTRY: 'United States', '@COUNTRY': 'US', ESTIMATED_EARNINGS: 2.5, IMPRESSIONS: 1000 }]);
// No filters: no dimensionFilters key at all.
await call('/api/admob/mediation?period=7&dimensions=APP&metrics=IMPRESSIONS', cookies);
assert.equal('dimensionFilters' in specs[1], false);
for (const bad of ['{"NOPE":["x"]}', 'not json', JSON.stringify({ APP: Array.from({ length: 301 }, (_, i) => 'a' + i) })]) {
  assert.equal((await call('/api/admob/mediation?period=7&dimensions=APP&metrics=IMPRESSIONS&filters=' + encodeURIComponent(bad), cookies)).status, 400);
}
assert.equal(specs.length, 2);
const html = await (await call('/')).text();
assert.match(html, /id="admobFilters"/);
assert.match(html, /id="admobDrawer"/);
// A UA's AdMob report holds their own apps only: roster Username -> app code -> Link APP package -> AdMob app.
const signIn = async (email, password) => (await worker.fetch(new Request(origin + '/api/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }), env)).headers.get('set-cookie').split(';')[0];
const create = async username => (await (await worker.fetch(new Request(origin + '/api/users', { method: 'POST', headers: { origin, cookie: cookies, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'create', username, name: username }) }), env)).json()).password;
const sophia = await signIn('sophia', await create('sophia')), nobody = await signIn('nam', await create('nam'));
const mine = await call('/api/admob/mediation?period=today&dimensions=APP&metrics=IMPRESSIONS', sophia);
assert.equal(mine.status, 200);
assert.deepEqual(specs.at(-1).dimensionFilters, [{ dimension: 'APP', matchesAny: { values: ['ca-app-pub-1~11', 'ca-app-pub-1~33'] } }]);
const narrowed = encodeURIComponent(JSON.stringify({ APP: ['ca-app-pub-1~33', 'ca-app-pub-1~22'] }));
await call('/api/admob/mediation?period=today&dimensions=APP&metrics=IMPRESSIONS&filters=' + narrowed, sophia);
assert.deepEqual(specs.at(-1).dimensionFilters, [{ dimension: 'APP', matchesAny: { values: ['ca-app-pub-1~33'] } }]);
const before = specs.length;
const other = encodeURIComponent(JSON.stringify({ APP: ['ca-app-pub-1~22'] }));
assert.deepEqual((await (await call('/api/admob/mediation?period=today&dimensions=APP&metrics=IMPRESSIONS&filters=' + other, sophia)).json()).rows, []);
assert.deepEqual((await (await call('/api/admob/mediation?period=today&dimensions=APP&metrics=IMPRESSIONS', nobody)).json()).rows, []);
assert.equal(specs.length, before, 'no AdMob report is asked for apps that are not the UA own');
await call('/api/admob/mediation?period=today&dimensions=APP&metrics=IMPRESSIONS', cookies);
assert.equal('dimensionFilters' in specs.at(-1), false, 'admins get every app');
assert.equal((await call('/api/admob/mediation?period=7&dimensions=APP&metrics=IMPRESSIONS', sophia)).status, 403);
console.log('AdMob report: dimension filters, value IDs next to labels, filter validation, per-UA apps passed.');
