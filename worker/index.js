const DASHBOARD_HTML_B64 = "__VIONYX_HTML_BASE64__";
const ADMOB_DIMS = new Set(["DATE","MONTH","WEEK","AD_SOURCE","AD_SOURCE_INSTANCE","AD_UNIT","APP","MEDIATION_GROUP","COUNTRY","FORMAT","PLATFORM","MOBILE_OS_VERSION","GMA_SDK_VERSION","APP_VERSION_NAME","SERVING_RESTRICTION"]);
const ADMOB_METRICS = new Set(["AD_REQUESTS","CLICKS","ESTIMATED_EARNINGS","IMPRESSIONS","IMPRESSION_CTR","MATCHED_REQUESTS","MATCH_RATE","OBSERVED_ECPM","AD_LOAD_LATENCY"]);
const UA_ROSTER_URL="https://docs.google.com/spreadsheets/d/1L5e_WfvumNY34Wv4Bganc7qAK0DD8dZaFfBa9THng8c/export?format=csv";
const SECURITY_HEADERS={"x-content-type-options":"nosniff","x-frame-options":"DENY","referrer-policy":"no-referrer","permissions-policy":"camera=(), microphone=(), geolocation=()","cross-origin-opener-policy":"same-origin","strict-transport-security":"max-age=31536000"};
const json = (data, status=200, extraHeaders={}) => new Response(JSON.stringify(data), {status, headers:{...SECURITY_HEADERS,"content-type":"application/json; charset=utf-8","cache-control":"no-store",...extraHeaders}});
function html(nonce){const raw=atob(DASHBOARD_HTML_B64),source=new TextDecoder().decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));return source.replace('<script>',`<script nonce="${nonce}">`)}
const PRIVACY_HTML=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy Policy · Vionyx Dashboard</title><style>body{margin:0;font:16px/1.6 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#14181f;background:#fff}main{max-width:720px;margin:0 auto;padding:48px 24px}h1{font-size:28px;margin:0 0 8px}h2{font-size:18px;margin:28px 0 6px}p,li{color:#3a414c}</style></head><body><main><h1>Privacy Policy</h1><p>Vionyx Dashboard · Vionyx Technologies LLC · Last updated December 4, 2026</p><h2>What this service is</h2><p>Vionyx Dashboard (dashboard.vionyx.co) is an internal reporting tool used by the Vionyx team to review the performance of Vionyx mobile apps. It is not offered to the public and requires a Vionyx team account to sign in.</p><h2>Data we access</h2><ul><li>Google AdMob: read-only monetization reports (earnings, impressions, requests) for Vionyx apps, through the AdMob API with the admob.readonly scope.</li><li>Adjust: aggregated attribution reports (installs, campaign spend, ad revenue).</li><li>Meta Marketing API: aggregated advertising spend of Vionyx ad accounts.</li></ul><p>These reports are aggregated business metrics. The dashboard does not collect, store or process personal data of app users.</p><h2>How data is used and stored</h2><p>Report data is used only to display performance and profit figures to the Vionyx team. Hourly advertising spend may be cached in Vionyx-controlled storage to speed up reports. Data is not sold, shared with third parties, or used for advertising. Access tokens are kept as encrypted server-side secrets.</p><h2>Google user data</h2><p>Vionyx Dashboard's use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. Access can be revoked at any time from your Google Account permissions page.</p><h2>Contact</h2><p>Questions about this policy: <a href="mailto:admin@worksy.vn">admin@worksy.vn</a></p></main></body></html>`;
function privacyResponse(){return new Response(PRIVACY_HTML,{headers:{...SECURITY_HEADERS,'content-type':'text/html; charset=utf-8','cache-control':'public, max-age=3600','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}})}
function pageResponse(){const nonce=base64url(crypto.getRandomValues(new Uint8Array(18))),policy=`default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https://*.fbcdn.net https://*.fbsbx.com; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests`;return new Response(html(nonce),{headers:{...SECURITY_HEADERS,"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":policy}})}
const DEFAULT_UTC_OFFSET=420;
function dateInZone(offsetDays=0,off=DEFAULT_UTC_OFFSET){return isoDay(Date.now()+off*60000+offsetDays*86400000)}
function validDate(s,off=DEFAULT_UTC_OFFSET){if(!/^\d{4}-\d{2}-\d{2}$/.test(s||'')||s>dateInZone(0,off))return false;const [y,m,d]=s.split('-').map(Number),v=new Date(Date.UTC(y,m-1,d));return v.getUTCFullYear()===y&&v.getUTCMonth()+1===m&&v.getUTCDate()===d}
function range(period,startDate,endDate,off=DEFAULT_UTC_OFFSET){let end,start;if(period==='custom'){if(!validDate(startDate,off)||!validDate(endDate,off)||startDate>endDate)throw Object.assign(new Error('Choose a valid date range. Dates must be valid, no later than today, and the start must not be after the end.'),{status:400});start=startDate;end=endDate}else if(period==='today'){start=end=dateInZone(0,off)}else if(period==='yesterday'){start=end=dateInZone(-1,off)}else{const days=period==='30'?30:7;end=dateInZone(-1,off);start=dateInZone(-days,off)}return {start,end,period:`${start} – ${end}`} }
// Meta hourly spend may have to fetch history first (a new ad account, a longer period) or wait on Meta's
// rate limit. The report waits at most META_SPEND_WAIT_MS for it: past that it answers with Adjust spend,
// the sync goes on in the background, and the answer is cached briefly so the next load gets Meta spend.
const META_SPEND_WAIT_MS=8000,vxPartial=new WeakSet();
async function metaSpendSafe(env,ctx,startMs,endMs,off){const failed=e=>({status:'unavailable',rows:[],accounts:[],known:[],failed:new Set(),warnings:[`Meta spend: ${String(e?.message||'unavailable').slice(0,200)}`]});const work=metaSpendHourly(env,ctx,startMs,endMs,off);let timer;const late=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),Number(env.META_SPEND_WAIT_MS)||META_SPEND_WAIT_MS)});try{const done=await Promise.race([work,late]);if(done)return done;if(ctx?.waitUntil)ctx.waitUntil(work.catch(()=>{}));if(ctx&&typeof ctx==='object')vxPartial.add(ctx);return {...failed(),warnings:['Meta spend is still syncing: Meta campaigns show Adjust spend for now. Refresh in a minute.']}}catch(e){return failed(e)}finally{clearTimeout(timer)}}
async function apiJson(url,headers={},body){const res=await fetch(url,{signal:AbortSignal.timeout(45000),method:body?'POST':'GET',headers:{accept:'application/json',...headers,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});if(!res.ok){let detail='';try{detail=(await res.json()).error?.message||''}catch{}throw Object.assign(new Error(detail||`Source API returned HTTP ${res.status}`),{status:res.status})}return res.json()}
function mval(v){if(v?.microsValue!==undefined)return Number(v.microsValue)/1e6;if(v?.integerValue!==undefined)return Number(v.integerValue);if(v?.doubleValue!==undefined)return Number(v.doubleValue);return Number(v?.decimalValue||0)}
let admobAccessCache=null,admobAccessPending=null,admobAccountCache=null,admobAccountPending=null;async function admobAccess(env){if(!env.GOOGLE_CLIENT_ID||!env.GOOGLE_CLIENT_SECRET||!env.ADMOB_REFRESH_TOKEN)throw new Error('AdMob runtime credentials are not configured');if(admobAccessCache&&admobAccessCache.expiresAt>Date.now()+60000)return admobAccessCache.token;if(admobAccessPending)return admobAccessPending;admobAccessPending=(async()=>{const body=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,refresh_token:env.ADMOB_REFRESH_TOKEN,grant_type:'refresh_token'}),r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body}),d=await r.json();if(!r.ok||!d.access_token)throw new Error(d.error_description||d.error||'AdMob token refresh failed');admobAccessCache={token:d.access_token,expiresAt:Date.now()+(Math.max(60,Number(d.expires_in||3600)-120)*1000)};return d.access_token})();try{return await admobAccessPending}finally{admobAccessPending=null}}async function admobAccount(env,headers){if(admobAccountCache)return admobAccountCache;if(admobAccountPending)return admobAccountPending;admobAccountPending=(async()=>{const a=await apiJson('https://admob.googleapis.com/v1/accounts',headers),account=a.account?.[0]?.name;if(!account)throw new Error('No AdMob publisher account returned');admobAccountCache=account;return account})();try{return await admobAccountPending}finally{admobAccountPending=null}}
// A UA's AdMob apps: AdMob app ID -> Play package (admobPackages) -> app code in the roster's Link APP column (read by userScope first).
async function admobScopeApps(env,scope){const access=await admobAccess(env),headers={authorization:`Bearer ${access}`},account=await admobAccount(env,headers),packages=await admobPackages(headers,account),codes=new Map([...(rosterScopeCache?.packages||[])].map(([pkg,code])=>[pkg.toLowerCase(),code]));return [...packages].filter(([,pkg])=>scope.has(codes.get(String(pkg).toLowerCase())||'')).map(([id])=>id)}
async function admobRows(env,period,dims,mets,startDate,endDate,off,filters=[]){const access=await admobAccess(env),headers={authorization:`Bearer ${access}`},account=await admobAccount(env,headers);const {start,end}=range(period,startDate,endDate,off);const body={reportSpec:{dateRange:{startDate:dateObj(start),endDate:dateObj(end)},dimensions:dims,metrics:mets,maxReportRows:100000,localizationSettings:{currencyCode:'USD',languageCode:'en-US'},...(filters.length&&{dimensionFilters:filters.map(f=>({dimension:f.dimension,matchesAny:{values:f.values}}))})}};const payload=await apiJson(`https://admob.googleapis.com/v1/${account}/mediationReport:generate`,headers,body),rows=[];for(const part of Array.isArray(payload)?payload:[]){if(!part.row)continue;const dv=part.row.dimensionValues||{},mv=part.row.metricValues||{},row={};for(const d of dims){row[d]=dv[d]?.displayLabel||dv[d]?.value||'';if(dv[d]?.value&&dv[d].value!==row[d])row['@'+d]=dv[d].value}for(const m of mets)row[m]=mval(mv[m]);rows.push(row)}return rows}
function dateObj(s){const [year,month,day]=s.split('-').map(Number);return {year,month,day}}
function adjustAppCode(value) {
  const label = String(value || 'Unknown').trim() || 'Unknown';
  // Adjust may append owner and product labels to the UA Master app code.
  return label.match(/^(V\d+)(?:$|_.+)/i)?.[1].toUpperCase() ?? label;
}
async function adjustRows(env,period,specificDate=null,detail=false,startDate,endDate,off=DEFAULT_UTC_OFFSET,ctx,scope=null){
  if(!env.ADJUST_API_TOKEN)throw new Error('Adjust runtime token is not configured');
  const dates=range(period,startDate,endDate,off),start=specificDate||dates.start,end=specificDate||dates.end;
  const single=!!specificDate||start===end;
  const q=new URLSearchParams({date_period:`${start}:${end}`,dimensions:'day,app,network,campaign',metrics:'installs,clicks,impressions,network_cost,ad_revenue',utc_offset:formatUtcOffset(off),currency:'USD',ad_spend_mode:'network',os_names:'android',format_dates:'false'});
  const [payload,meta]=await Promise.all([
    apiJson(`https://automate.adjust.com/reports-service/report?${q}`,{authorization:`Bearer ${env.ADJUST_API_TOKEN}`}),
    metaSpendSafe(env,ctx,dayStartUtcMs(start,off),dayStartUtcMs(shiftDay(end,1),off),off)
  ]);
  const rows=payload.rows||[];
  const alignment=['stored','live'].includes(meta.status)?alignMetaSpend(rows,meta,off):null;
  const daily=new Map(),networks=new Map(),apps=new Map(),campaigns=new Map(),appDaily=new Map();
  let installs=0,paid=0,spend=0,clicks=0,impressions=0;
  for(const r of rows){
    if(scope&&!scope.has(appKey(adjustAppCode(r.app))))continue;
    const day=String(r.day||'').slice(0,10),network=String(r.network??'Unknown'),i=Number(r.installs||0),c=Number(r.clicks||0),im=Number(r.impressions||0),cost=Number(r.network_cost||0),app=adjustAppCode(r.app),campaign=String(r.campaign||'Unassigned'),revenue=Number(r.ad_revenue||0);
    installs+=i;spend+=cost;clicks+=c;impressions+=im;
    let a=apps.get(app);if(!a){a={app,installs:0,paid_installs:0,spend:0,clicks:0,impressions:0,ad_revenue:0};apps.set(app,a)}
    a.installs+=i;a.spend+=cost;a.clicks+=c;a.impressions+=im;a.ad_revenue+=revenue;
    const isPaid=cost>0||r.spend_source==='meta_hourly'||(!['organic','organic search','unknown','unattributed'].includes(network.toLowerCase())&&!network.toLowerCase().includes('organic'));
    if(isPaid)a.paid_installs+=i;
    const adKey=`${app}\0${day}`;let ad=appDaily.get(adKey);if(!ad){ad={app,day,installs:0,paid:0,organic:0,spend:0};appDaily.set(adKey,ad)}
    ad.installs+=i;ad.spend+=cost;ad[isPaid?'paid':'organic']+=i;
    if(detail){
      // Adjust puts a campaign's spend on "Facebook (Ad Spend)" and its installs/revenue on "Facebook/Instagram/... Installs"; grouping by network family keeps one campaign on one row so ROAS is real.
      const family=geoNetwork(network),key=(single?[day,app,campaign]:[day,app,family,campaign]).join('\0');
      let cd=campaigns.get(key);if(!cd){cd={day,app,network:single?network:family,campaign,installs:0,spend:0,adjust_spend:0,ad_revenue:0,clicks:0,impressions:0,spend_source:'adjust'};campaigns.set(key,cd)}
      cd.installs+=i;cd.spend+=cost;cd.adjust_spend+=r.spend_source==='meta_hourly'?Number(r.adjust_network_cost||0):cost;cd.ad_revenue+=revenue;cd.clicks+=c;cd.impressions+=im;
      if(r.spend_source==='meta_hourly')cd.spend_source='meta_hourly';
    }
    if(isPaid)paid+=i;
    let d=daily.get(day);if(!d){d={day,paid:0,organic:0,installs:0,spend:0};daily.set(day,d)}
    d.installs+=i;d.spend+=cost;d[isPaid?'paid':'organic']+=i;
    let n=networks.get(network);if(!n){n={network,installs:0,clicks:0,impressions:0,spend:0,ad_revenue:0};networks.set(network,n)}
    n.installs+=i;n.clicks+=c;n.impressions+=im;n.spend+=cost;n.ad_revenue+=revenue;
  }
  const grouped=new Map();
  for(const n of networks.values()){
    const low=n.network.toLowerCase();
    const group=low.includes('organic')?'Organic':(isMetaNetwork(low)?'Meta':(low.includes('google')?'Google Ads':n.network));
    let g=grouped.get(group);if(!g){g={network:group,installs:0,clicks:0,impressions:0,spend:0,ad_revenue:0};grouped.set(group,g)}
    for(const k of ['installs','clicks','impressions','spend','ad_revenue'])g[k]+=n[k];
  }
  const outnet=[...grouped.values()].map(n=>({...n,ecpi:n.installs?n.spend/n.installs:0})).sort((a,b)=>b.spend-a.spend);
  for(const a of apps.values())a.ecpi=a.paid_installs?a.spend/a.paid_installs:0;
  for(const r of campaigns.values())r.same_day_roas=r.spend?r.ad_revenue/r.spend:null;
  return {period:`${start} – ${end}`,utc_offset:formatUtcOffset(off),installs:Math.round(installs),paid_installs:Math.round(paid),spend:Math.round(spend*100)/100,ecpi:paid?spend/paid:0,clicks:Math.round(clicks),impressions:Math.round(impressions),ctr:impressions?clicks/impressions:0,daily:[...daily.values()].sort((a,b)=>a.day.localeCompare(b.day)),app_daily:[...appDaily.values()].sort((a,b)=>a.app.localeCompare(b.app)||a.day.localeCompare(b.day)),networks:outnet,apps:[...apps.values()].sort((a,b)=>b.spend-a.spend),campaigns:[...campaigns.values()].sort((a,b)=>a.day.localeCompare(b.day)||b.spend-a.spend),spend_alignment:scoped(metaSpendSummary(meta,alignment,off),scope),warnings:payload.warnings||[],app_count:apps.size,...(scope&&{scope:[...scope].sort()})};
}
function geoNetwork(value){const text=String(value??'Unknown'),low=text.toLowerCase();return low.includes('organic')?'Organic':isMetaNetwork(low)?'Meta':low.includes('google')?'Google Ads':text}
const ADJUST_D0_METRIC='ad_revenue_d0';
// The country report's rows, already JSON text; geoJson puts them in the response as they are.
const GEO_ROWS_MARK='@@vionyx-geo-rows@@';
class GeoRows{constructor(text){this.text=text}toJSON(){return GEO_ROWS_MARK}}
function geoJson(data){
  const text=JSON.stringify(data),mark='"rows":'+JSON.stringify(GEO_ROWS_MARK),at=text.indexOf(mark);
  const rows=data?.geo?.rows;
  const body=at<0||!(rows instanceof GeoRows)?text:text.slice(0,at)+'"rows":'+rows.text+text.slice(at+mark.length);
  return new Response(body,{status:200,headers:{...SECURITY_HEADERS,'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
}
// A UA's copy of a report: Meta spend left out for having no app code belongs to nobody's app, so it is not listed.
function scoped(alignment,scope){return scope&&alignment?{...alignment,excluded:{spend:0,count:0,campaigns:[]}}:alignment}
// The country report cut down to one UA's apps. Rows stay JSON text and are read one at a time (a 30-day report
// is ~250k rows); kept rows get new app and campaign indexes so other apps' campaign names never go out.
function geoScoped(geo,scope){
  if(!scope||!geo)return geo;
  const text=geo.rows instanceof GeoRows?geo.rows.text:JSON.stringify(geo.rows||[]);
  const oldApps=geo.apps||[],oldCampaigns=geo.campaigns||[],keep=new Set();
  oldApps.forEach((app,i)=>{if(scope.has(appKey(app)))keep.add(i)});
  const apps=[],campaigns=[],appIndex=new Map(),campaignIndex=new Map(),out=[];
  const index=(list,map,value)=>{let i=map.get(value);if(i===undefined){i=list.length;list.push(value);map.set(value,i)}return i};
  let depth=0,inString=false,escaped=false,start=-1;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(inString){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')inString=false;continue}
    if(ch==='"')inString=true;
    else if(ch==='['){if(++depth===2)start=i}
    else if(ch===']'&&depth--===2){
      if(!keep.has(parseInt(text.slice(start+1,start+12),10)))continue;
      const row=JSON.parse(text.slice(start,i+1));
      row[0]=index(apps,appIndex,oldApps[row[0]]);row[2]=index(campaigns,campaignIndex,oldCampaigns[row[2]]);
      out.push(JSON.stringify(row));
    }
  }
  return {...geo,apps,campaigns,rows:new GeoRows('['+out.join(',')+']'),spend_alignment:scoped(geo.spend_alignment,scope),scope:[...scope].sort()};
}
// The shared (every app) report from the edge cache, read back so one UA's part can be cut from it.
function geoFromText(text){
  const mark='"rows":[',at=text.indexOf(mark);
  if(at<0)return JSON.parse(text);
  let depth=0,inString=false,escaped=false,end=-1;
  for(let i=at+mark.length-1;i<text.length;i++){
    const ch=text[i];
    if(inString){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')inString=false;continue}
    if(ch==='"')inString=true;else if(ch==='[')depth++;else if(ch===']'&&--depth===0){end=i+1;break}
  }
  if(end<0)return JSON.parse(text);
  const data=JSON.parse(text.slice(0,at)+'"rows":null'+text.slice(end));
  if(data?.geo)data.geo.rows=new GeoRows(text.slice(at+mark.length-1,end));
  return data;
}
async function adjustGeo(env,date,end,off,ctx){
  if(!env.ADJUST_API_TOKEN)throw new Error('Adjust runtime token is not configured');
  const q=new URLSearchParams({date_period:`${date}:${end}`,dimensions:'day,app,network,campaign,country_code,country',metrics:'installs,clicks,impressions,network_cost,ad_revenue',utc_offset:formatUtcOffset(off),currency:'USD',ad_spend_mode:'network',os_names:'android',format_dates:'false'});
  // Rev D0: ad revenue on install day of the users who installed on each day (Adjust cohort), next to the
  // day revenue (every user, retention included). A separate call, so the report still works if it fails.
  const cq=new URLSearchParams(q);cq.set('metrics',ADJUST_D0_METRIC);cq.set('cohort_maturity','immature');
  // The country report is heavy (~28k rows a day): one 30-day call runs the worker out of memory. It is asked
  // one day at a time, five days in flight, and each day is folded into the totals and dropped.
  const GEO_LANES=5;
  const pieces=[];for(let s=date;s<=end;s=shiftDay(s,1))pieces.push([s,s]);
  const withPeriod=(params,s,e)=>{const p=new URLSearchParams(params);p.set('date_period',`${s}:${e}`);return p};
  const metaWork=metaSpendSafe(env,ctx,dayStartUtcMs(date,off),dayStartUtcMs(shiftDay(end,1),off),off);
  const labels=new Map(),leftovers=[],warnings=[];let replaced=0,cohortError=null;
  // Totals sit in typed columns, one row per (app, network, campaign) x country: a 30-day range has a few
  // hundred thousand of them, too many to keep as objects within the worker's memory.
  const COLS=['installs','clicks','impressions','spend','ad_revenue','rev_d0'];
  const groups=new Map(),gApp=[],gNet=[],gCamp=[],codes=new Map(),codeList=[],countries={},at=new Map(),cols={};
  let size=0,cap=4096,gIdx=new Int32Array(cap),kIdx=new Int32Array(cap),metaFlag=new Uint8Array(cap);
  for(const c of COLS)cols[c]=new Float64Array(cap);
  const grown=(a,Type)=>{const b=new Type(cap);b.set(a);return b};
  const slot=r=>{
    const app=adjustAppCode(r.app),campaign=String(r.campaign||'Unassigned'),network=geoNetwork(r.network);
    let code=String(r.country_code||'').trim().toUpperCase();if(!/^[A-Z]{2}$/.test(code)||code==='ZZ')code='';
    const gk=app+'\0'+network+'\0'+campaign;
    let gi=groups.get(gk);if(gi===undefined){gi=gApp.length;groups.set(gk,gi);gApp.push(app);gNet.push(network);gCamp.push(campaign)}
    let ki=codes.get(code);if(ki===undefined){ki=codeList.length;codes.set(code,ki);codeList.push(code)}
    if(code&&!countries[code])countries[code]=String(r.country||code);
    const key=gi*1024+ki;let i=at.get(key);
    if(i===undefined){
      if(size===cap){cap*=2;gIdx=grown(gIdx,Int32Array);kIdx=grown(kIdx,Int32Array);metaFlag=grown(metaFlag,Uint8Array);for(const c of COLS)cols[c]=grown(cols[c],Float64Array)}
      i=size++;gIdx[i]=gi;kIdx[i]=ki;at.set(key,i);
    }
    return i;
  };
  const fold=r=>{
    const i=slot(r);
    cols.installs[i]+=Number(r.installs||0);cols.clicks[i]+=Number(r.clicks||0);cols.impressions[i]+=Number(r.impressions||0);cols.spend[i]+=Number(r.network_cost||0);cols.ad_revenue[i]+=Number(r.ad_revenue||0);
    if(r.spend_source==='meta_hourly')metaFlag[i]=1;
  };
  const piece=async([s,e])=>{
    const [payload,cohort]=await Promise.all([
      apiJson(`https://automate.adjust.com/reports-service/report?${withPeriod(q,s,e)}`,{authorization:`Bearer ${env.ADJUST_API_TOKEN}`}).catch(async err=>{
        // One retry for a busy or slow Adjust (429, 5xx, timeout); a real error (bad token, bad query) is not retried.
        if(err?.status&&err.status!==429&&err.status<500)throw err;
        await new Promise(r=>setTimeout(r,1500));
        return apiJson(`https://automate.adjust.com/reports-service/report?${withPeriod(q,s,e)}`,{authorization:`Bearer ${env.ADJUST_API_TOKEN}`});
      }),
      cohortError?null:fetch(`https://automate.adjust.com/reports-service/report?${withPeriod(cq,s,e)}`,{signal:AbortSignal.timeout(30000),headers:{accept:'application/json',authorization:`Bearer ${env.ADJUST_API_TOKEN}`}}).then(async res=>{if(!res.ok)throw new Error(`Adjust HTTP ${res.status}: ${(await res.text()).slice(0,300)}`);return (await res.json()).rows||[]}).catch(err=>{cohortError||=String(err.message||err).slice(0,300);return null})
    ]);
    const rows=payload.rows||[];
    for(const w of payload.warnings||[])if(!warnings.includes(w))warnings.push(w);
    const meta=await metaWork;
    if(['stored','live'].includes(meta.status)){
      const from=dayStartUtcMs(s,off),to=dayStartUtcMs(shiftDay(e,1),off);
      replaced+=alignMetaSpend(rows,{...meta,rows:meta.rows.filter(x=>x.hour_start*1000>=from&&x.hour_start*1000<to)},off,{labels,leftovers}).replaced;
    }
    for(const r of rows)fold(r);
    if(cohort&&!cohortError)for(const r of cohort)cols.rev_d0[slot(r)]+=Number(r[ADJUST_D0_METRIC]||0)
  };
  let next=0,stop=false;
  const lane=async()=>{while(!stop&&next<pieces.length){try{await piece(pieces[next++])}catch(err){stop=true;throw err}}};
  await Promise.all(Array.from({length:Math.min(GEO_LANES,pieces.length)},lane));
  // Without Rev D0 (Adjust too slow for the cohort call) the report is cached briefly, so a reload gets it back.
  if(cohortError&&ctx&&typeof ctx==='object')vxPartial.add(ctx);
  const meta=await metaWork;
  let alignment=null;
  if(['stored','live'].includes(meta.status)){
    const added=[],placed=placeMetaLeftovers(added,leftovers,labels);
    for(const r of added)fold(r);
    alignment={replaced,...placed,covered_campaigns:metaCoveredCount(meta)};
  }
  const apps=[],campaigns=[],appIndex=new Map(),campaignIndex=new Map();
  const index=(list,map,value)=>{let i=map.get(value);if(i===undefined){i=list.length;list.push(value);map.set(value,i)}return i};
  const round=n=>Math.round(n*10000)/10000;
  // Rows go out as JSON text built here rather than ~250k small arrays: far less memory (see geoJson).
  const packed=[],netText=new Map();
  for(let i=0;i<size;i++){
    const installs=cols.installs[i],clicks=cols.clicks[i],impressions=cols.impressions[i],spend=cols.spend[i],revenue=cols.ad_revenue[i],d0=cols.rev_d0[i];
    if(!(installs||clicks||impressions||spend||revenue||d0))continue;
    const g=gIdx[i],a=index(apps,appIndex,gApp[g]),c=index(campaigns,campaignIndex,gCamp[g]);
    let net=netText.get(gNet[g]);if(net===undefined){net=JSON.stringify(gNet[g]);netText.set(gNet[g],net)}
    packed.push(`[${a},${net},${c},"${codeList[kIdx[i]]}",${installs},${clicks},${impressions},${round(spend)},${round(revenue)},${metaFlag[i]},${round(d0)}]`);
  }
  return {date,start:date,end,utc_offset:formatUtcOffset(off),columns:['app','network','campaign','country_code','installs','clicks','impressions','spend','ad_revenue','meta_hourly','rev_d0'],rev_d0:cohortError?{available:false,error:cohortError}:{available:true,metric:ADJUST_D0_METRIC},apps,campaigns,countries,rows:new GeoRows('['+packed.join(',')+']'),spend_alignment:metaSpendSummary(meta,alignment,off),warnings};
}
// AdMob app ID -> store package (linkedAppInfo.appStoreId), so the dashboard can match the UA roster by the
// package in its Play link instead of by app name (names in the roster and in AdMob often differ).
let admobPackageCache=null;
async function admobPackages(headers,account){if(admobPackageCache&&admobPackageCache.until>Date.now())return admobPackageCache.map;const map=new Map();try{let token='';for(let page=0;page<10;page++){const data=await apiJson(`https://admob.googleapis.com/v1/${account}/apps?pageSize=1000${token?'&pageToken='+encodeURIComponent(token):''}`,headers);for(const app of data.apps||[]){const store=String(app.linkedAppInfo?.appStoreId||'').trim();if(app.appId&&store)map.set(app.appId,store)}token=data.nextPageToken||'';if(!token)break}admobPackageCache={map,until:Date.now()+6*3600000}}catch(e){console.warn('AdMob apps list unavailable',e.status||'',String(e.message||'').slice(0,200));admobPackageCache={map,until:Date.now()+3600000}}return map}
async function admobSummary(env,period,startDate,endDate,off){const access=await admobAccess(env),headers={authorization:`Bearer ${access}`},account=await admobAccount(env,headers),packages=await admobPackages(headers,account);const {start,end}=range(period,startDate,endDate,off);const payload=await apiJson(`https://admob.googleapis.com/v1/${account}/mediationReport:generate`,headers,{reportSpec:{dateRange:{startDate:dateObj(start),endDate:dateObj(end)},dimensions:['DATE','APP'],metrics:['ESTIMATED_EARNINGS','IMPRESSIONS','OBSERVED_ECPM','MATCHED_REQUESTS','MATCH_RATE','AD_REQUESTS'],localizationSettings:{currencyCode:'USD',languageCode:'en-US'}}});const apps=new Map(),daily=new Map();let earnings=0,impressions=0,matched=0,requests=0;for(const part of Array.isArray(payload)?payload:[]){if(!part.row)continue;const dv=part.row.dimensionValues||{},mv=part.row.metricValues||{},app=dv.APP?.displayLabel||dv.APP?.value||'Unknown',appId=dv.APP?.value||'',day=dv.DATE?.value||'',rev=mval(mv.ESTIMATED_EARNINGS),im=mval(mv.IMPRESSIONS),ecpm=mval(mv.OBSERVED_ECPM),mat=mval(mv.MATCHED_REQUESTS),req=mval(mv.AD_REQUESTS);let a=apps.get(app);if(!a){a={app,package:packages.get(appId)||'',earnings:0,impressions:0,weighted_ecpm:0};apps.set(app,a)}a.earnings+=rev;a.impressions+=im;a.weighted_ecpm+=ecpm*im;let d=daily.get(day);if(!d){d={day,earnings:0,impressions:0};daily.set(day,d)}d.earnings+=rev;d.impressions+=im;earnings+=rev;impressions+=im;matched+=mat;requests+=req}const outApps=[...apps.values()].map(a=>({...a,ecpm:a.impressions?a.weighted_ecpm/a.impressions:0})).sort((a,b)=>b.earnings-a.earnings);return {connected:true,summary:{earnings,impressions,ecpm:impressions?earnings*1000/impressions:0,matched,requests,match_rate:requests?matched/requests:0},apps:outApps,app_count:apps.size,daily:[...daily.values()].sort((a,b)=>a.day.localeCompare(b.day)),period:range(period,startDate,endDate,off).period}}
function handleError(e){if(e?.roster)return json({error:e.message},503);if(!String(e?.message||'').startsWith('Choose a valid date'))console.error('Source error',JSON.stringify({status:e?.status||null,message:String(e?.message||e).slice(0,300)}));const message=String(e.message||'').startsWith('Choose a valid date')?'Choose a valid date range. Dates must be valid, no later than today, and the start must not be after the end.':'Unable to load connected source data. Try again or contact an administrator.';return json({error:message},e.status===400?400:502)}
function base64url(bytes){let binary='';for(const b of bytes)binary+=String.fromCharCode(b);return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
function fromBase64url(value){const b64=value.replace(/-/g,'+').replace(/_/g,'/');return Uint8Array.from(atob(b64+'='.repeat((4-b64.length%4)%4)),c=>c.charCodeAt(0))}
async function hmacKey(env){if(!env.AUTH_SESSION_SECRET)throw new Error('Authentication is not configured');return crypto.subtle.importKey('raw',new TextEncoder().encode(env.AUTH_SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])}
async function createSession(email,role,env){const payload=base64url(new TextEncoder().encode(JSON.stringify({email,role,nonce:crypto.randomUUID(),exp:Date.now()+8*60*60*1000}))),key=await hmacKey(env),sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(payload));return `${payload}.${base64url(new Uint8Array(sig))}`}
async function readSession(request,env){try{const raw=request.headers.get('cookie')||'',token=raw.split(';').map(x=>x.trim()).find(x=>x.startsWith('vionyx_session='))?.slice('vionyx_session='.length);if(!token)return null;const [payload,signature]=token.split('.');if(!payload||!signature)return null;const key=await hmacKey(env),valid=await crypto.subtle.verify('HMAC',key,fromBase64url(signature),new TextEncoder().encode(payload));if(!valid)return null;const user=JSON.parse(new TextDecoder().decode(fromBase64url(payload)));if(!(user.exp>Date.now()&&['member','admin','ua'].includes(user.role)))return null;if(user.role!=='ua')return {email:user.email,role:user.role};const account=await uaAccount(env,user.email);return account?.active?{email:user.email,role:'ua',name:account.name}:null}catch{return null}}
const sessionCookie=(token,maxAge=28800)=>`vionyx_session=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
const loginAttempts=new Map(),LOGIN_WINDOW_MS=15*60*1000,LOGIN_MAX_ATTEMPTS=8;
function loginRecord(ip){const now=Date.now();let entry=loginAttempts.get(ip);if(!entry||now-entry.started>=LOGIN_WINDOW_MS){entry={started:now,failed:0};loginAttempts.set(ip,entry)}if(loginAttempts.size>2048){for(const [key,value] of loginAttempts)if(now-value.started>=LOGIN_WINDOW_MS)loginAttempts.delete(key);while(loginAttempts.size>2048)loginAttempts.delete(loginAttempts.keys().next().value)}return entry}
// Failed sign-ins per IP are kept in D1 as well, so the limit holds across every Cloudflare worker
// instance, not only the one that saw the attempts.
let loginGuardReady=null;
async function loginGuardDb(env){if(!env.DB)return null;loginGuardReady??=env.DB.prepare('CREATE TABLE IF NOT EXISTS login_guard (ip TEXT PRIMARY KEY, started INTEGER NOT NULL, failed INTEGER NOT NULL)').run().catch(e=>{loginGuardReady=null;throw e});await loginGuardReady;return env.DB}
async function loginLoad(env,ip,entry){try{const db=await loginGuardDb(env);if(!db)return;const row=await db.prepare('SELECT started,failed FROM login_guard WHERE ip=?').bind(ip).first();if(row&&Date.now()-Number(row.started)<LOGIN_WINDOW_MS&&Number(row.failed)>entry.failed){entry.started=Number(row.started);entry.failed=Number(row.failed)}}catch{}}
async function loginFailed(env,ip,entry){entry.failed++;try{const db=await loginGuardDb(env);if(!db)return;await db.prepare('INSERT INTO login_guard (ip,started,failed) VALUES (?,?,?) ON CONFLICT(ip) DO UPDATE SET started=excluded.started,failed=excluded.failed').bind(ip,entry.started,entry.failed).run();await db.prepare('DELETE FROM login_guard WHERE started<?').bind(Date.now()-LOGIN_WINDOW_MS).run()}catch{}}
async function loginPassed(env,ip){loginAttempts.delete(ip);try{const db=await loginGuardDb(env);if(db)await db.prepare('DELETE FROM login_guard WHERE ip=?').bind(ip).run()}catch{}}
// Compares two secrets in time that does not depend on where they differ.
async function sameSecret(a,b){const key=await crypto.subtle.importKey('raw',crypto.getRandomValues(new Uint8Array(32)),{name:'HMAC',hash:'SHA-256'},false,['sign']),[x,y]=await Promise.all([a,b].map(v=>crypto.subtle.sign('HMAC',key,new TextEncoder().encode(String(v))).then(r=>new Uint8Array(r))));let diff=0;for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0}
async function authRoute(request,env,path){
 if(request.method==='POST'&&['/api/auth/login','/api/auth/logout'].includes(path)&&request.headers.get('origin')!==new URL(request.url).origin)return json({error:'Invalid request origin.'},403);
 if(path==='/api/auth/login'&&request.method==='POST'){
  const ip=request.headers.get('cf-connecting-ip')||'unknown',entry=loginRecord(ip);await loginLoad(env,ip,entry);
  if(Number(request.headers.get('content-length')||0)>2048)return json({error:'Invalid sign-in request.'},413);
  if(entry.failed>=LOGIN_MAX_ATTEMPTS)return json({error:'Too many sign-in attempts. Try again later.'},429,{'retry-after':String(Math.ceil((LOGIN_WINDOW_MS-(Date.now()-entry.started))/1000))});
  if(!env.DASHBOARD_ADMIN_EMAIL||!env.DASHBOARD_ADMIN_PASSWORD||!env.DASHBOARD_MEMBER_EMAIL||!env.DASHBOARD_MEMBER_PASSWORD||!env.AUTH_SESSION_SECRET)return json({error:'Sign-in is temporarily unavailable.'},503);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return json({error:'Invalid sign-in request.'},415);
  try{const raw=await request.text();if(raw.length>2048)return json({error:'Invalid sign-in request.'},413);const body=JSON.parse(raw),email=String(body.email||'').trim().toLowerCase(),password=String(body.password||'');if(email.length>254||password.length>256){await loginFailed(env,ip,entry);return json({error:'Email or password is incorrect.'},401)}let role=null;const adminOk=await sameSecret(password,env.DASHBOARD_ADMIN_PASSWORD),memberOk=await sameSecret(password,env.DASHBOARD_MEMBER_PASSWORD);if(email===String(env.DASHBOARD_ADMIN_EMAIL||'').toLowerCase()&&adminOk)role='admin';else if(email===String(env.DASHBOARD_MEMBER_EMAIL||'').toLowerCase()&&memberOk)role='member';let name;if(!role&&!email.includes('@')){const account=await uaLogin(env,email,password);if(account){role='ua';name=account.name}}if(!role){await loginFailed(env,ip,entry);return json({error:'Username or password is incorrect.'},401)}await loginPassed(env,ip);const token=await createSession(email,role,env);return new Response(JSON.stringify({user:{email,role,...(name&&{name})}}),{headers:{...SECURITY_HEADERS,'content-type':'application/json; charset=utf-8','cache-control':'no-store','set-cookie':sessionCookie(token)}})}catch(e){await loginFailed(env,ip,entry);return json({error:'Invalid sign-in request.'},400)}
 }
 if(path==='/api/auth/me'){if(request.method!=='GET')return json({error:'Method not allowed.'},405,{allow:'GET'});return json({user:await readSession(request,env)})}
 if(path==='/api/auth/logout'&&request.method==='POST'){const response=json({ok:true},200,{'set-cookie':sessionCookie('',0)});response.headers.append('set-cookie',metaCookie('',0));return response}
 return json({error:'Not found.'},404)
}
/* VIONYX_META_WORKER */
/* VIONYX_META_SPEND */
/* VIONYX_USERS */
/* VIONYX_MEDIA */
/* VIONYX_META_JOBS */
// Report responses are the same for every signed-in user, so they are cached at the edge per query.
// Today's data refreshes every 5 minutes, yesterday's every 15, older days hourly; ?fresh=1 skips the cache.
const EDGE_CACHE_VERSION='7';// bump when a cached report's shape changes
const EDGE_CACHED=new Set(['/api/data','/api/ua','/api/ua-today','/api/ua-date','/api/ua-geo','/api/admob/mediation']);
function edgeTtl(url,off){
  const p=url.searchParams,today=dateInZone(0,off),yesterday=dateInZone(-1,off),period=p.get('period')||'7';
  const end=p.get('date')||(url.pathname==='/api/ua-today'||['today','7','30'].includes(period)?today:period==='yesterday'?yesterday:p.get('end')||today);
  return end>=today?300:end===yesterday?900:3600;
}
// UA reports a UA may see only for their own apps (see userScope). /api/data feeds the shared Overview and stays whole.
const SCOPED_REPORTS=new Set(['/api/ua','/api/ua-today','/api/ua-date','/api/ua-geo','/api/admob/mediation']);
// Revenue over long periods stays with admins. The team sign-in and UAs see today and yesterday only where the
// numbers cover every app: Overview and AdMob for both; UA Tracking and Campaigns for the team sign-in (a UA's are
// cut to their own apps, so they keep every period). One more day back is allowed, single, so yesterday can be
// compared with the day before.
function shortOnly(user,path){if(!user||user.role==='admin')return false;if(path==='/api/data'||path==='/api/admob/mediation')return true;return user.role!=='ua'&&SCOPED_REPORTS.has(path)}
function shortRangeOk(url){const q=url.searchParams,off=parseUtcOffset(q.get('utc_offset'),DEFAULT_UTC_OFFSET);if(url.pathname==='/api/ua-today')return true;let start,end;if(q.has('date'))start=end=q.get('date');else{const period=q.get('period')||'7';if(period==='today'||period==='yesterday')return true;if(period!=='custom')return false;start=q.get('start');end=q.get('end')}return start===end&&/^\d{4}-\d{2}-\d{2}$/.test(start||'')&&start<=dateInZone(0,off)&&start>=dateInZone(-2,off)}
const SHORT_RANGE_ERROR='Your account sees today and yesterday only here.';
async function edgeCached(request,env,ctx,unscoped=false){
  const url=new URL(request.url),cache=globalThis.caches?.default;
  const user=request.method==='GET'&&cache&&EDGE_CACHED.has(url.pathname)?await readSession(request,env):null;
  if(!user)return routeRequest(request,env,ctx,unscoped);
  // Before the shared cache: an admin's 30-day report must not reach a team sign-in through it.
  if(!unscoped&&shortOnly(user,url.pathname)&&!shortRangeOk(url))return json({error:SHORT_RANGE_ERROR},403);
  let scope=null;
  if(!unscoped&&SCOPED_REPORTS.has(url.pathname)){try{scope=await userScope(env,user)}catch(e){return handleError(e)}}
  // The country report is heavy: a UA's copy is cut from the shared one in the cache instead of asking Adjust again.
  if(scope&&url.pathname==='/api/ua-geo'){
    const whole=await edgeCached(request,env,ctx,true);
    if(whole.status!==200)return whole;
    const data=geoFromText(await whole.text());
    return geoJson({...data,geo:geoScoped(data.geo,scope)});
  }
  // Relative periods (today, yesterday, 7/30 days) change meaning at midnight, so the key carries the report day.
  // A UA's reports hold only their apps, so their key carries those apps.
  const params=[...url.searchParams].filter(([k])=>k!=='fresh'&&k!=='_day'&&k!=='_v'&&k!=='_scope').concat([['_day',dateInZone(0,parseUtcOffset(url.searchParams.get('utc_offset'),DEFAULT_UTC_OFFSET))],['_v',EDGE_CACHE_VERSION],...(scope?[['_scope',[...scope].sort().join('.')||'none']]:[])]).sort(([a],[b])=>a<b?-1:a>b?1:0);
  const key=new Request(`${url.origin}/__edge/v1${url.pathname}?${new URLSearchParams(params)}`);
  if(url.searchParams.get('fresh')!=='1'){
    const hit=await cache.match(key).catch(()=>null);
    if(hit){const headers=new Headers(hit.headers);headers.set('cache-control','no-store');headers.set('x-edge-cache','HIT');return new Response(hit.body,{status:hit.status,headers})}
  }
  const response=await routeRequest(request,env,ctx,unscoped);
  const headers=new Headers(response.headers);headers.set('x-edge-cache','MISS');
  if(response.status!==200)return new Response(response.body,{status:response.status,headers});
  const stored=new Headers(response.headers);
  stored.set('cache-control',`public, max-age=${ctx&&vxPartial.has(ctx)?30:edgeTtl(url,parseUtcOffset(url.searchParams.get('utc_offset'),DEFAULT_UTC_OFFSET))}`);stored.delete('set-cookie');
  // The body is streamed to the cache and to the browser (a 30-day country report is ~11 MB; no text copies).
  const [toCache,toClient]=response.body?response.body.tee():[null,null];
  const put=cache.put(key,new Response(toCache,{status:200,headers:stored})).catch(()=>{});
  if(ctx?.waitUntil)ctx.waitUntil(put);else await put;
  return new Response(toClient,{status:200,headers});
}
async function routeRequest(request,env,ctx,unscoped=false){const url=new URL(request.url),path=url.pathname,off=parseUtcOffset(url.searchParams.get('utc_offset'),DEFAULT_UTC_OFFSET);if(path==='/privacy')return privacyResponse();if(path.startsWith('/media-link/'))return mediaLinkRoute(request,env);if(path==='/api/jobs/tick')return jobTickRoute(request,env);if(path.startsWith('/api/auth/'))return authRoute(request,env,path);const user=await readSession(request,env);if(!user)return path==='/'?pageResponse():json({error:'Sign in required.'},401);if(path==='/')return pageResponse();if(!unscoped&&shortOnly(user,path)&&!shortRangeOk(url))return json({error:SHORT_RANGE_ERROR},403);if(path.startsWith('/api/meta/'))return metaRoute(request,env,user);if(path.startsWith('/api/media/'))return mediaRoute(request,env,user);if(path.startsWith('/api/meta-jobs/'))return metaJobsRoute(request,env,user);if(['/api/users','/api/meta-activity','/api/page-owners','/api/account/password'].includes(path))return usersRoute(request,env,user);if(path.startsWith('/api/meta-spend/')){try{return await metaSpendRoute(request,env,user)}catch(e){return handleError(e)}}if(path.startsWith('/api/')&&request.method!=='GET')return json({error:'Method not allowed.'},405,{allow:'GET'});if(path==='/api/roster'){try{const upstream=await fetch(UA_ROSTER_URL,{headers:{accept:'text/csv'}});if(!upstream.ok)return json({error:'Unable to load the app roster.'},502);return new Response(await upstream.text(),{headers:{...SECURITY_HEADERS,'content-type':'text/csv; charset=utf-8','cache-control':'no-store'}})}catch{return json({error:'Unable to load the app roster.'},502)}}if(path==='/api/data'){try{const p=['today','yesterday','7','30','custom'].includes(url.searchParams.get('period'))?url.searchParams.get('period'):'7',startDate=url.searchParams.get('start'),endDate=url.searchParams.get('end');range(p,startDate,endDate,off);const [adjustResult,admobResult]=await Promise.allSettled([adjustRows(env,p,null,false,startDate,endDate,off,ctx),admobSummary(env,p,startDate,endDate,off)]);const adjust=adjustResult.status==='fulfilled'?adjustResult.value:null,admob=admobResult.status==='fulfilled'?admobResult.value:{connected:false,apps:[],daily:[],period:range(p,startDate,endDate,off).period},admobFailure=admobResult.status==='rejected'?String(admobResult.reason?.message||''):'',admobStatus=admobResult.status==='fulfilled'?'connected':admobFailure.includes('credentials are not configured')?'not_configured':'unavailable';return json({adjust,admob,source_status:{admob:admobStatus,adjust:adjustResult.status==='fulfilled'?'connected':'unavailable'},source_errors:{adjust:adjustResult.status==='rejected',admob:admobResult.status==='rejected'},generated_at:new Date().toISOString()})}catch(e){return handleError(e)}}if(path==='/api/ua-geo'){try{if(!url.searchParams.has('date')){const p=['today','yesterday','7','30','custom'].includes(url.searchParams.get('period'))?url.searchParams.get('period'):'7',r=range(p,url.searchParams.get('start'),url.searchParams.get('end'),off);return geoJson({geo:geoScoped(await adjustGeo(env,r.start,r.end,off,ctx),unscoped?null:await userScope(env,user)),generated_at:new Date().toISOString()})}const date=url.searchParams.get('date');if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||date>dateInZone(0,off))return json({error:'Choose a valid date no later than today.'},400);const [y,m,d]=date.split('-').map(Number);const valid=new Date(Date.UTC(y,m-1,d));if(valid.getUTCFullYear()!==y||valid.getUTCMonth()+1!==m||valid.getUTCDate()!==d)return json({error:'Choose a valid date.'},400);return geoJson({geo:geoScoped(await adjustGeo(env,date,date,off,ctx),unscoped?null:await userScope(env,user)),generated_at:new Date().toISOString()})}catch(e){return handleError(e)}}if(path==='/api/ua'||path==='/api/ua-today'||path==='/api/ua-date'){try{let p=url.searchParams.get('period')||'7',specific=null;if(path==='/api/ua-today')p='today';if(path==='/api/ua-date'){specific=url.searchParams.get('date');if(!/^\d{4}-\d{2}-\d{2}$/.test(specific||'')||specific>dateInZone(0,off))return json({error:'Choose a valid date no later than today.'},400);const [y,m,d]=specific.split('-').map(Number);const valid=new Date(Date.UTC(y,m-1,d));if(valid.getUTCFullYear()!==y||valid.getUTCMonth()+1!==m||valid.getUTCDate()!==d)return json({error:'Choose a valid date.'},400);p='today'}if(!['today','yesterday','7','30','custom'].includes(p))p='7';const startDate=url.searchParams.get('start'),endDate=url.searchParams.get('end');range(p,startDate,endDate,off);return json({adjust:await adjustRows(env,p,specific,true,startDate,endDate,off,ctx,await userScope(env,user)),generated_at:new Date().toISOString()})}catch(e){return handleError(e)}}if(path==='/api/admob/mediation'){try{const p=['today','yesterday','7','30','custom'].includes(url.searchParams.get('period'))?url.searchParams.get('period'):'7',startDate=url.searchParams.get('start'),endDate=url.searchParams.get('end'),dims=[...new Set((url.searchParams.get('dimensions')||'DATE,APP,AD_SOURCE,AD_UNIT').split(',').filter(Boolean))],mets=[...new Set((url.searchParams.get('metrics')||'').split(',').filter(Boolean))];if(!dims.length||dims.some(x=>!ADMOB_DIMS.has(x)))return json({error:'Choose one or more valid AdMob dimensions.'},400);if(!mets.length||mets.some(x=>!ADMOB_METRICS.has(x)))return json({error:'Choose one or more valid mediation metrics.'},400);if((dims.some(x=>['MOBILE_OS_VERSION','GMA_SDK_VERSION','APP_VERSION_NAME'].includes(x)))&&mets.some(x=>['ESTIMATED_EARNINGS','OBSERVED_ECPM'].includes(x)))return json({error:'Earnings and observed eCPM cannot be combined with OS, SDK, or app-version dimensions.'},400);let filters=[];try{const raw=JSON.parse(url.searchParams.get('filters')||'{}');filters=Object.entries(raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{}).map(([dimension,values])=>({dimension,values:Array.isArray(values)?[...new Set(values.map(String))]:[]})).filter(f=>f.values.length)}catch{return json({error:'Invalid report filters.'},400)}if(filters.some(f=>!ADMOB_DIMS.has(f.dimension)||f.values.length>300||f.values.some(v=>!v||v.length>200)))return json({error:'Invalid report filters.'},400);const scope=await userScope(env,user);if(scope){const mine=await admobScopeApps(env,scope),asked=filters.find(f=>f.dimension==='APP'),apps=asked?asked.values.filter(v=>mine.includes(v)):mine;if(!apps.length)return json({period:range(p,startDate,endDate,off).period,dimensions:dims,metrics:mets,filters,rows:[],row_count:0,truncated:false,scope:[...scope].sort()});filters=[...filters.filter(f=>f.dimension!=='APP'),{dimension:'APP',values:apps}]}const rows=await admobRows(env,p,dims,mets,startDate,endDate,off,filters);return json({period:range(p,startDate,endDate,off).period,dimensions:dims,metrics:mets,filters,rows,row_count:rows.length,truncated:rows.length>=100000})}catch(e){return handleError(e)}}return json({error:'Not found.'},404)}
export default {async scheduled(event,env,ctx){metaUseSecret(env);ctx.waitUntil(syncMetaSpendRecent(env).catch(()=>{}));ctx.waitUntil(jobTick(env).catch(()=>{}))},fetch:(request,env,ctx)=>{metaUseSecret(env);return edgeCached(request,env,ctx)}};
