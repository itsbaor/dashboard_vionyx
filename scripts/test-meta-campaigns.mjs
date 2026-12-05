import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createHmac } from 'node:crypto';

const text = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'))).default;
const env = {
  AUTH_SESSION_SECRET: 'fixture-with-no-production-credentials',
  DASHBOARD_ADMIN_EMAIL: 'admin@example.test', DASHBOARD_ADMIN_PASSWORD: 'fixture-admin',
  DASHBOARD_MEMBER_EMAIL: 'member@example.test', DASHBOARD_MEMBER_PASSWORD: 'fixture-member'
};
const origin = 'https://dashboard.example.test';
const token = 'test-token-for-local-mock-only-1234567890123456789';
const teamToken = 'team-token-for-local-mock-only-12345678901234567890';
const readOnlyToken = 'read-only-token-for-local-mock-only-123456789012345';
const account = 'act_100001';
const entities = new Map();
const events = [];
const videoReads = [], pageReads = [];
let tokenPageReads = 0;
const noUsage = ({ app_usage, ...rest }) => rest;
const bearers = [];
const idByEdge = { campaigns: '100002', adsets: '100003', adcreatives: '100004', ads: '100005' };
const success = data => Response.json(data);
const expiredToken = () => Response.json({ error: { code: 190, message: 'Error validating access token.' } }, { status: 400 });
let rejectCreative = false;
const batchCalls = [];
let identityFailure;
let teamExpired = false, teamThrottled = false;
// A second Business Manager whose ad account cannot be shared with ours: only its own token reaches it.
const extraToken = 'extra-bm-token-for-local-mock-only-1234567890123456';
const extraAccount = 'act_200001';
const extraCampaign = { id: '220000001', name: 'Other BM live', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '1000', account_id: '200001', objective: 'OUTCOME_APP_PROMOTION', adsets: { data: [] } };
function extraFixture(path, options) {
  if (path === 'me/adaccounts') return success({ data: [{ id: extraAccount, name: 'Other BM account', currency: 'USD', account_status: 1 }, { id: account, name: 'Fixture account', currency: 'VND', account_status: 1 }] });
  if (options.method === 'POST' && path === '') {
    const batch = JSON.parse(Object.fromEntries(options.body).batch);
    return success(batch.map(item => {
      const edge = new URL(item.relative_url, 'https://graph.facebook.com/v27.0/').pathname.replace(/^\/v\d+\.\d+\//, '');
      if (edge === extraAccount + '/campaigns') return { code: 200, body: JSON.stringify({ data: [extraCampaign] }) };
      if (edge === '220000002') return { code: 200, body: JSON.stringify({ ...extraCampaign, id: '220000002', name: 'Other BM paused', status: 'PAUSED', effective_status: 'PAUSED' }) };
      return { code: 400, body: JSON.stringify({ error: { message: 'No access' } }) };
    }));
  }
  if (path === extraAccount) return success({ id: extraAccount, currency: 'USD', account_status: 1 });
  if (path === '220000001' && options.method === 'POST') { Object.assign(extraCampaign, Object.fromEntries(options.body)); extraCampaign.effective_status = extraCampaign.status; return success({ success: true }); }
  if (path === '220000001') return success(extraCampaign);
  throw new Error('Unexpected extra-token path ' + path);
}

globalThis.fetch = async (resource, options = {}) => {
  const url = new URL(resource);
  assert.equal(url.hostname, 'graph.facebook.com');
  assert.equal(url.searchParams.has('access_token'), false);
  const bearer = options.headers.authorization.replace(/^Bearer /, '');
  assert.ok([token, teamToken, readOnlyToken, extraToken].includes(bearer));
  bearers.push(bearer);
  assert.equal(options.redirect, 'manual');
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, '');
  if (bearer === extraToken) return extraFixture(path, options);
  if (bearer === teamToken && teamExpired) return expiredToken();
  if (bearer === teamToken && teamThrottled) return Response.json({ error: { code: 4, message: 'Application request limit reached' } }, { status: 400 });
  if (bearer !== token && path === 'me') return success({ id: '200002', name: 'Fixture system user' });
  if (bearer === readOnlyToken && path === 'me/permissions') return success({ data: [{ permission: 'ads_read', status: 'granted' }] });
  if (options.method === 'POST' && path === '') {
    // Graph batch request: one answer per relative request.
    const batch = JSON.parse(Object.fromEntries(options.body).batch);
    batchCalls.push(batch.map(item => item.relative_url));
    return success(batch.map(item => {
      const relative = new URL(item.relative_url, 'https://graph.facebook.com/v27.0/');
      const edge = relative.pathname.replace(/^\/v\d+\.\d+\//, '');
      if (edge !== account + '/campaigns') return { code: 400, body: JSON.stringify({ error: { message: 'Ad account disabled' } }) };
      return { code: 200, body: JSON.stringify({ data: [{ id: '120000001', name: 'VIO_V27 TH live', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '', account_id: '100001',
        adsets: { data: [{ id: '120000002', name: 'VIO_V27 TH live', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '500000' }] } }] }) };
    }));
  }
  if (options.method === 'POST') {
    const body = Object.fromEntries(options.body);
    events.push({ path, body });
    const edge = path.split('/')[1];
    if (edge === 'adcreatives' && rejectCreative) return Response.json({ error: { message: 'Fixture rejection' } }, { status: 400 });
    if (edge) {
      const id = idByEdge[edge];
      assert.ok(id, path);
      entities.set(id, { ...body, id, account_id: '100001', effective_status: body.status });
      return success({ id });
    }
    const item = entities.get(path);
    Object.assign(item, body, body.status && { effective_status: body.status });
    return success({ success: true });
  }
  if (path === account + '/advideos') {
    videoReads.push('edge');
    return success({ data: [{ id: '400001', status: { video_status: 'ready' }, picture: 'https://scontent.fbcdn.net/p.jpg', length: 15.2 }, { id: '400003', status: { video_status: 'error' } }] });
  }
  if (path === '400004') { videoReads.push(path); return Response.json({ error: { code: 80004, message: 'There have been too many calls to this ad-account.' } }, { status: 400 }); }
  if (path === '400005') { videoReads.push(path); return Response.json({ error: { code: 100, message: 'Unsupported get request.' } }, { status: 400 }); }
  if (path === '400003') { videoReads.push(path); return success({ id: path, status: { video_status: 'error' }, thumbnails: { data: [] } }); }
  if (path === '400001' || path === '400002') {
    videoReads.push(path);
    assert.match(url.searchParams.get('fields'), /status/);
    assert.equal(url.searchParams.has('ids'), false);
    const videos = {
      400001: { id: '400001', status: { video_status: 'ready' }, picture: 'https://scontent.fbcdn.net/p.jpg', length: 15.2, thumbnails: { data: [{ uri: 'https://scontent.fbcdn.net/a.jpg', is_preferred: false }, { uri: 'https://scontent.fbcdn.net/t.jpg', is_preferred: true }] } },
      400002: { id: '400002', status: { video_status: 'processing' }, picture: '', thumbnails: { data: [] } }
    };
    return success(videos[path]);
  }
  if (path === 'me') return identityFailure?.() || success({ id: '200001', name: 'Fixture UA' });
  if (path === 'me/permissions') return success({ data: [{ permission: 'ads_management', status: 'granted' }] });
  if (path === 'me/adaccounts') return success({ data: [{ id: account, name: 'Fixture account', currency: 'VND', account_status: 1 }, { id: 'act_100009', name: 'Broken account', currency: 'USD', account_status: 1 }, { id: 'act_100008', name: 'Closed', currency: 'USD', account_status: 2 }] });
  if (path === 'search') {
    assert.equal(url.searchParams.get('type'), 'adlocale');
    return success({ data: [{ key: 24, name: 'English (UK)' }, { key: 1001, name: 'English (All)' }, { key: 6, name: 'English (US)' }] });
  }
  if ([account, 'act_999999'].includes(path)) return success({ id: path, currency: 'VND', account_status: 1 });
  if (path === '300001') { pageReads.push(path); return success({ id: path }); }
  if (path === account + '/promote_pages') return success({ data: [{ id: '300001', name: 'Fixture Page' }] });
  if (path === 'me/accounts') { tokenPageReads++; return success({ data: [{ id: '300001', name: 'Fixture Page' }, { id: '300002', name: 'Team Page' }] }); }
  if (path === account + '/advertisable_applications') {
    assert.equal(url.searchParams.get('fields'), 'id,name,object_store_urls');
    return success({ data: [
      { id: '300002', name: 'V004 Video Chat', object_store_urls: { google_play: 'http://play.google.com/store/apps/details?id=com.vionyx.videochat' } },
      { id: '300003', name: 'iOS only', object_store_urls: { itunes: 'https://apps.apple.com/app/id1' } },
      { id: '300004', name: 'Broken', object_store_urls: { google_play: 'not a url' } }
    ] });
  }
  if (path === account + '/campaigns') return success({ data: [...entities.values()].filter(item => item.objective) });
  if (entities.has(path)) return success(entities.get(path));
  throw new Error('Unexpected fixture path ' + path);
};

async function call(path, { data, cookies, source = origin, environment = env } = {}) {
  const headers = new Headers({ origin: source });
  if (cookies) headers.set('cookie', cookies);
  if (data) headers.set('content-type', 'application/json');
  return worker.fetch(new Request(origin + path, {
    method: data ? 'POST' : 'GET', headers, body: data && JSON.stringify(data)
  }), environment);
}

const cookie = response => response.headers.get('set-cookie').split(';')[0];
const login = () => call('/api/auth/login', { data: { email: env.DASHBOARD_MEMBER_EMAIL, password: env.DASHBOARD_MEMBER_PASSWORD } });
assert.equal((await call('/api/meta/session')).status, 401);
const signIn = await login();
assert.equal(signIn.status, 200);
const dashboardCookie = cookie(signIn);
identityFailure = () => new Response(null, { status: 302, headers: { location: 'https://other.example.test/' } });
const redirect = await call('/api/meta/connect', { cookies: dashboardCookie, data: { token } });
assert.equal(redirect.status, 502);
assert.match((await redirect.json()).error, /unexpected redirect/);
identityFailure = () => Response.json({ error: { code: 190, message: 'Invalid OAuth access token.' } }, { status: 400 });
const invalid = await call('/api/meta/connect', { cookies: dashboardCookie, data: { token } });
assert.equal(invalid.status, 401);
assert.match((await invalid.json()).error, /Invalid OAuth access token/);
identityFailure = undefined;
const connect = await call('/api/meta/connect', { cookies: dashboardCookie, data: { token } });
assert.equal(connect.status, 200);
assert.equal((await connect.text()).includes(token), false);
const metaCookie = cookie(connect);
assert.equal(metaCookie.includes(token), false);
const cookies = dashboardCookie + '; ' + metaCookie;
assert.equal((await (await call('/api/meta/session', { cookies })).json()).connected, true);
assert.equal((await (await call('/api/meta/session', { cookies: cookie(await login()) + '; ' + metaCookie })).json()).connected, false);
const input = {
  requestId: crypto.randomUUID(), account, name: 'V056 installs fixture', goal: 'APP_INSTALLS', appId: '300002',
  storeUrl: 'https://play.google.com/store/apps/details?id=com.example.install', countries: ['VN'],
  ageMin: 18, ageMax: 65, budgetLevel: 'adset', budgetType: 'daily_budget', budget: '100000',
  bidStrategy: 'LOWEST_COST_WITHOUT_CAP', media: 'image', pageId: '300001', imageHashes: ['1234567890abcdef'],
  headline: 'Install the app', message: 'Fixture body'
};
assert.equal((await call('/api/meta/create', { cookies, source: 'https://other.example.test', data: input })).status, 403);
assert.equal((await call('/api/meta/create', { cookies, data: { ...input, requestId: crypto.randomUUID(), goal: 'VALUE' } })).status, 400);
assert.equal(events.length, 0);
const created = await call('/api/meta/create', { cookies, data: input });
assert.equal(created.status, 201);
assert.equal((await created.json()).status, 'PAUSED');
assert.equal(events[0].body.status, 'PAUSED');
assert.equal(events[1].body.optimization_goal, 'APP_INSTALLS');
assert.equal(events[1].body.daily_budget, '100000');
assert.equal(JSON.parse(events[1].body.targeting).user_os[0], 'Android');
assert.equal(events.length, 4);
assert.equal((await call('/api/meta/create', { cookies, data: input })).status, 201);
assert.equal(events.length, 4);

const update = (data, target = account) => call('/api/meta/update', {
  cookies, data: { account: target, requestId: crypto.randomUUID(), ...data }
});
assert.equal((await update({ type: 'campaign', id: '100002', action: 'status', status: 'ACTIVE', confirm: false })).status, 400);
assert.equal((await update({ type: 'campaign', id: '100002', action: 'status', status: 'ACTIVE', confirm: true }, 'act_999999')).status, 403);
for (const status of ['ACTIVE', 'PAUSED']) {
  const response = await update({ type: 'campaign', id: '100002', action: 'status', status, confirm: true });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).updated.status, status);
}
const renamed = await update({ type: 'adset', id: '100003', action: 'edit', name: 'New ad set', budget: '120000' });
assert.equal(renamed.status, 200);
assert.equal((await renamed.json()).updated.daily_budget, '120000');
const adset = entities.get('100003');
adset.targeting = { geo_locations: { countries: ['VN'], cities: [{ key: '123' }] }, device_platforms: ['mobile'], effective_publisher_platforms: ['facebook'] };
adset.start_time = new Date(Date.now() + 3600000).toISOString();
adset.end_time = new Date(Date.now() + 86400000).toISOString();
adset.bid_strategy = 'LOWEST_COST_WITH_BID_CAP';
adset.bid_amount = '5000';
const targetingUpdate = await update({
  type: 'adset', id: '100003', action: 'edit', countries: ['US'], ageMin: 23, ageMax: 55, gender: '2', bid: '8000',
  start: new Date(Date.now() + 7200000).toISOString()
});
assert.equal(targetingUpdate.status, 200);
const payload = events.at(-1).body;
assert.equal(payload.bid_amount, '8000');
assert.ok(payload.start_time);
assert.deepEqual(JSON.parse(payload.targeting), {
  geo_locations: { countries: ['US'], cities: [{ key: '123' }] },
  device_platforms: ['mobile'], age_min: 23, age_max: 55, genders: [2]
});
assert.equal((await update({ type: 'adset', id: '100003', action: 'edit', ageMin: 40, ageMax: 30 })).status, 400);
const apps = await call('/api/meta/apps?account=' + account, { cookies });
assert.equal(apps.status, 200);
assert.deepEqual((await apps.json()).rows, [{
  id: '300002', name: 'V004 Video Chat', package: 'com.vionyx.videochat',
  storeUrl: 'https://play.google.com/store/apps/details?id=com.vionyx.videochat'
}]);
assert.equal((await call('/api/meta/apps?account=act_123', { cookies })).status, 400);
const valueInput = { ...input, goal: 'VALUE', event: 'PURCHASE' };
const bidAttempts = [
  [{ ...valueInput, bidStrategy: 'LOWEST_COST_WITH_BID_CAP', bid: '5000' }, 400],
  [{ ...input, bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS', targetRoas: 1.5 }, 400],
  [{ ...valueInput, bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS', targetRoas: 0 }, 400],
  [{ ...valueInput, budgetLevel: 'campaign', bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS', targetRoas: 1.5 }, 400]
];
for (const [attempt, status] of bidAttempts) {
  const before = events.length;
  assert.equal((await call('/api/meta/create', { cookies, data: { ...attempt, requestId: crypto.randomUUID() } })).status, status);
  assert.equal(events.length, before);
}
const highestValue = await call('/api/meta/create', { cookies, data: { ...valueInput, requestId: crypto.randomUUID() } });
assert.equal(highestValue.status, 201);
const highestValueAdset = events.find((item, index) => index >= events.length - 4 && item.path.endsWith('/adsets')).body;
assert.equal(highestValueAdset.optimization_goal, 'VALUE');
assert.equal(highestValueAdset.bid_strategy, 'LOWEST_COST_WITHOUT_CAP');
assert.equal(highestValueAdset.bid_constraints, undefined);
const valueCbo = await call('/api/meta/create', { cookies, data: { ...valueInput, budgetLevel: 'campaign', requestId: crypto.randomUUID() } });
assert.equal(valueCbo.status, 201);
const minRoas = await call('/api/meta/create', { cookies, data: { ...valueInput, bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS', targetRoas: 1.5, requestId: crypto.randomUUID() } });
assert.equal(minRoas.status, 201);
const minRoasAdset = events.find((item, index) => index >= events.length - 4 && item.path.endsWith('/adsets')).body;
assert.deepEqual(JSON.parse(minRoasAdset.bid_constraints), { roas_average_floor: 15000 });
rejectCreative = true;
const partial = await call('/api/meta/create', { cookies, data: { ...input, requestId: crypto.randomUUID() } });
assert.equal(partial.status, 400);
assert.deepEqual((await partial.json()).created, { campaign: '100002', adset: '100003', creatives: [], ads: [] });
rejectCreative = false;

const readOnlyEnv = { ...env, META_SPEND_TOKEN: readOnlyToken };
assert.deepEqual(noUsage(await (await call('/api/meta/session', { cookies: dashboardCookie, environment: readOnlyEnv })).json()),
  { connected: false, shared: false, name: '', team_error: 'permission' });
assert.equal((await (await call('/api/meta/session', { cookies, environment: readOnlyEnv })).json()).connected, true);

const spendEnv = { ...env, META_SPEND_TOKEN: teamToken };
assert.deepEqual(noUsage(await (await call('/api/meta/session', { cookies: dashboardCookie, environment: spendEnv })).json()),
  { connected: true, shared: true, name: 'Fixture system user', team_error: '' });

const teamEnv = { ...env, META_SPEND_TOKEN: readOnlyToken, META_MANAGE_TOKEN: teamToken };
bearers.length = 0;
const teamSession = await call('/api/meta/session', { cookies: dashboardCookie, environment: teamEnv });
const teamText = await teamSession.text();
assert.equal(teamText.includes(teamToken), false);
assert.deepEqual(noUsage(JSON.parse(teamText)), { connected: true, shared: true, name: 'Fixture system user', team_error: '' });
assert.equal((await call('/api/meta/session', { environment: teamEnv })).status, 401);
const teamAccounts = await call('/api/meta/accounts', { cookies: dashboardCookie, environment: teamEnv });
// Pages come from the ad account (its own Meta limit), not from me/accounts (the app's small hourly limit).
const readsBefore = tokenPageReads;
const teamPages = await (await call('/api/meta/pages?account=' + account, { cookies: dashboardCookie, environment: teamEnv })).json();
assert.deepEqual(teamPages.rows.map(item => item.name), ['Fixture Page', 'Team Page']);
// The token's own Pages (me/accounts, the app's hourly limit) are kept in D1 and shared: a second open asks Meta nothing.
await call('/api/meta/pages?account=' + account, { cookies: dashboardCookie, environment: teamEnv });
assert.equal(tokenPageReads - readsBefore, 1);
assert.equal(pageReads.length, 0, 'a listed Page is never read by its ID');
assert.equal(teamAccounts.status, 200);
assert.equal((await teamAccounts.json()).rows[0].id, account);
const teamConnect = await call('/api/meta/connect', { cookies: dashboardCookie, environment: teamEnv, data: { token } });
assert.equal(teamConnect.status, 200);
assert.equal((await teamConnect.json()).shared, true);
const beforeTeamCreate = events.length;
const teamCreated = await call('/api/meta/create', { cookies: dashboardCookie, environment: teamEnv, data: { ...input, requestId: crypto.randomUUID() } });
assert.equal(teamCreated.status, 201);
assert.equal(events.length, beforeTeamCreate + 4);
assert.equal(events[beforeTeamCreate].body.status, 'PAUSED');
assert.ok(bearers.length && bearers.every(item => item === teamToken));

const videoInput = { ...input, media: 'video', imageHashes: [], videoIds: ['400001'], requestId: crypto.randomUUID() };
const beforeVideo = events.length;
assert.equal((await call('/api/meta/create', { cookies, data: { ...videoInput, videoIds: ['400001', '400002'], requestId: crypto.randomUUID() } })).status, 409);
assert.equal(events.length, beforeVideo);
const videoCreated = await call('/api/meta/create', { cookies, data: videoInput });
assert.equal(videoCreated.status, 201);
const videoCreative = events.slice(beforeVideo).find(event => event.path.endsWith('/adcreatives'));
const videoData = JSON.parse(videoCreative.body.object_story_spec).video_data;
assert.equal(videoData.video_id, '400001');
assert.equal(videoData.image_url, 'https://scontent.fbcdn.net/t.jpg');
assert.equal(videoData.image_hash, undefined);
// Polling reads the account's video list once and only reads leftovers one by one; a failed read is not a failed video.
videoReads.length = 0;
const statusResponse = await call('/api/meta/video-status?account=' + account + '&ids=400001,400002,400003,400005', { cookies });
assert.equal(statusResponse.status, 200);
assert.deepEqual((await statusResponse.json()).rows.map(row => [row.id, row.ready, row.state, row.thumbnails]), [['400001', true, 'ready', undefined], ['400002', false, 'processing', undefined], ['400003', false, 'error', undefined], ['400005', false, 'unreadable', undefined]]);
assert.deepEqual(videoReads, ['edge', '400002', '400005']);
const throttledStatus = await call('/api/meta/video-status?account=' + account + '&ids=400004', { cookies });
assert.equal(throttledStatus.status, 429);
assert.match(await throttledStatus.text(), /80004/);
const failedVideo = await call('/api/meta/create', { cookies, data: { ...videoInput, videoIds: ['400001', '400003'], requestId: crypto.randomUUID() } });
assert.equal(failedVideo.status, 409);
assert.match(await failedVideo.text(), /could not process 1 video \(400003\)/);
assert.equal((await call('/api/meta/video-status?account=' + account + '&ids=', { cookies })).status, 400);

// Campaigns screen: live campaigns of every active account in Graph batch calls, failures listed per account.
const overview = await (await call('/api/meta/overview', { cookies })).json();
assert.equal(overview.accounts, 2);
assert.deepEqual(overview.rows.map(row => [row.id, row.account, row.account_name, row.currency, row.adsets[0].daily_budget]), [['120000001', account, 'Fixture account', 'VND', '500000']]);
assert.deepEqual(overview.failed.map(item => [item.account, item.error]), [['act_100009', 'Ad account disabled']]);
assert.equal(batchCalls.length, 1);
assert.match(batchCalls[0][0], /effective_status=%5B%22ACTIVE%22/);
// Cached for a few minutes; a forced refresh inside 30 seconds reuses the answer too.
await call('/api/meta/overview?fresh=1', { cookies });
assert.equal(batchCalls.length, 1);
assert.deepEqual(await (await call('/api/meta/overview?ids=123456789,abc', { cookies })).json(), { rows: [], missing: ['123456789'], blocked: [] });
const locales = await (await call('/api/meta/locales', { cookies })).json();
assert.deepEqual(locales.rows.map(row => row.key), [1001, 24, 6]);
// Ads keep their media file names; the ad set keeps the campaign name; languages go into targeting.
const beforeNamed = events.length;
const named = await call('/api/meta/create', { cookies, data: { ...input, requestId: crypto.randomUUID(), imageHashes: ['1234567890abcdef', 'abcdef1234567890'], creativeNames: ['Hook A.png', 'Hook B.png'], locales: [1001, 24] } });
assert.equal(named.status, 201);
const namedEvents = events.slice(beforeNamed);
assert.equal(namedEvents.find(event => event.path.endsWith('/adsets')).body.name, input.name);
assert.deepEqual(JSON.parse(namedEvents.find(event => event.path.endsWith('/adsets')).body.targeting).locales, [1001, 24]);
assert.deepEqual(namedEvents.filter(event => event.path.endsWith('/adcreatives')).map(event => event.body.name).sort(), ['Hook A.png', 'Hook B.png']);
assert.deepEqual(namedEvents.filter(event => event.path.endsWith('/ads')).map(event => event.body.name).sort(), ['Hook A.png', 'Hook B.png']);
const source = await (await call('/api/meta/source?account=' + account + '&id=100002', { cookies })).json();
assert.equal(source.campaign.id, '100002');
assert.deepEqual(source.ads, []);

// Another Business Manager's token (META_EXTRA_TOKENS): its ad accounts join the list, its campaigns join the
// Campaigns screen, and every request for them goes out with that token.
const multiEnv = { ...teamEnv, META_EXTRA_TOKENS: extraToken + ', too-short' };
const multiAccounts = await (await call('/api/meta/accounts', { cookies: dashboardCookie, environment: multiEnv })).json();
assert.deepEqual(multiAccounts.rows.map(row => row.id), [account, 'act_100009', 'act_100008', extraAccount]);
const multiOverview = await (await call('/api/meta/overview', { cookies: dashboardCookie, environment: multiEnv })).json();
assert.deepEqual(multiOverview.rows.map(row => [row.id, row.account]), [['120000001', account], ['220000001', extraAccount]]);
assert.equal(multiOverview.accounts, 3);
const multiIds = await (await call('/api/meta/overview?ids=220000002,123456780', { cookies: dashboardCookie, environment: multiEnv })).json();
assert.deepEqual([multiIds.rows.map(row => row.id), multiIds.missing], [['220000002'], ['123456780']]);
bearers.length = 0;
const extraUpdate = await call('/api/meta/update', { cookies: dashboardCookie, environment: multiEnv, data: { account: extraAccount, requestId: crypto.randomUUID(), type: 'campaign', id: '220000001', action: 'status', status: 'PAUSED', confirm: true } });
assert.equal(extraUpdate.status, 200);
assert.equal((await extraUpdate.json()).updated.status, 'PAUSED');
assert.ok(bearers.length && bearers.every(item => item === extraToken));
assert.equal(JSON.stringify([multiAccounts, multiOverview, multiIds]).includes(extraToken), false);

// App Secret (META_APP_SECRET): every Graph call carries appsecret_proof = HMAC-SHA256(token, secret).
// The other BM's token belongs to another app: Meta rejects its proof once, then it goes unsigned.
const appSecret = 'fixture-app-secret-not-real';
const proofOf = value => createHmac('sha256', appSecret).update(value).digest('hex');
const plainFetch = globalThis.fetch, proofs = [];
globalThis.fetch = async (resource, options = {}) => {
  const url = new URL(resource), proof = url.searchParams.get('appsecret_proof'), bearer = options.headers.authorization.replace(/^Bearer /, '');
  proofs.push([bearer, proof]);
  if (proof && bearer === extraToken) return Response.json({ error: { code: 100, message: 'Invalid appsecret_proof provided in the API argument' } }, { status: 400 });
  if (proof) assert.equal(proof, proofOf(bearer));
  return plainFetch(resource, options);
};
const signedEnv = { ...multiEnv, META_APP_SECRET: appSecret };
assert.equal((await call('/api/meta/source?account=' + account + '&id=100002', { cookies: dashboardCookie, environment: signedEnv })).status, 200);
assert.ok(proofs.length && proofs.every(([bearer, proof]) => bearer === teamToken && proof === proofOf(teamToken)));
proofs.length = 0;
const signedUpdate = await call('/api/meta/update', { cookies: dashboardCookie, environment: signedEnv, data: { account: extraAccount, requestId: crypto.randomUUID(), type: 'campaign', id: '220000001', action: 'status', status: 'ACTIVE', confirm: true } });
assert.equal(signedUpdate.status, 200);
const extraProofs = proofs.filter(([bearer]) => bearer === extraToken).map(([, proof]) => Boolean(proof));
assert.deepEqual([extraProofs[0], extraProofs.slice(1).every(signed => !signed), extraProofs.length > 1], [true, true, true]);
// The check is for admins only and names tokens by their variable, never by value.
assert.equal((await call('/api/meta/app-secret', { cookies: dashboardCookie, environment: signedEnv })).status, 403);
const adminCookie = cookie(await call('/api/auth/login', { data: { email: env.DASHBOARD_ADMIN_EMAIL, password: env.DASHBOARD_ADMIN_PASSWORD } }));
const secretCheck = await (await call('/api/meta/app-secret', { cookies: adminCookie, environment: signedEnv })).json();
assert.deepEqual(secretCheck.tokens.map(row => [row.name, row.result]), [['META_MANAGE_TOKEN', 'signed: this app'], ['META_SPEND_TOKEN', 'signed: this app'], ['META_EXTRA_TOKENS #1', 'another app: sent unsigned']]);
assert.equal(JSON.stringify(secretCheck).includes(appSecret) || JSON.stringify(secretCheck).includes(teamToken), false);
globalThis.fetch = plainFetch;

teamExpired = true;
// The account list is served from the shared copy, so the expiry shows on the next live Meta call.
const expired = await call('/api/meta/source?account=' + account + '&id=100002', { cookies: dashboardCookie, environment: teamEnv });
assert.equal(expired.status, 503);
const expiredText = await expired.text();
assert.match(expiredText, /team Meta token is no longer valid/);
assert.equal(expiredText.includes(teamToken), false);
assert.equal(expired.headers.get('set-cookie'), null);
const expiredSession = await (await call('/api/meta/session', { cookies: dashboardCookie, environment: teamEnv })).json();
assert.equal(expiredSession.shared, false);
assert.equal(expiredSession.team_error, 'expired');
teamExpired = false;
// Meta throttling the team token's check keeps team mode; nobody is asked for a personal token.
const realNow = Date.now;
Date.now = () => realNow() + 3600000;
teamThrottled = true;
const throttledSession = await (await call('/api/meta/session', { cookies: dashboardCookie, environment: teamEnv })).json();
assert.deepEqual([throttledSession.connected, throttledSession.shared, throttledSession.team_error], [true, true, '']);
// Meta's #4 (the app's hourly limit) is remembered, so optional calls stop and the badge says when it lifts.
assert.ok(throttledSession.app_usage.blocked_until > Date.now());
teamThrottled = false;
Date.now = realNow;

const html = await (await call('/')).text();
assert.match(html, /id="meta-account-search"/);
assert.match(html, /data-view="meta-campaigns"/);
assert.match(html, /id="meta-tree"/);
assert.match(html, /id="meta-editor-dialog"/);
assert.equal([...html.matchAll(/<fieldset data-level="(campaign|adset)"/g)].length, 4);
assert.match(html, /role="tab" aria-selected="false" aria-controls="meta-guide-panel"[^>]*>How to get a token/);
assert.match(html, /id="meta-campaigns"[\s\S]*?<\/section>\s*<p class="foot">[\s\S]*?<\/p><\/div>\s*<\/main>/);
assert.match(html, /\$\('\.content'\)\.dataset\.currentView=view/);
new vm.Script(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]);
console.log('Meta campaign requests, session isolation, paused creation, editing, delivery toggles, partial failure and team token mode passed.');
