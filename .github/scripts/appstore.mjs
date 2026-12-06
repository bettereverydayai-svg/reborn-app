// App Store Connect: fills the version page from store/appstore/ (listing.json + screenshots).
// STEP=submit sends the open version to App Review (only on M's go; release stays MANUAL).
// STEP=status only reads. STEP=fill writes text, categories, age rating, price, screenshots and the build.
// STEP=reviewer makes the review login in the app's own sign-in and sends its verification email;
// STEP=verify takes that email's code, then puts the login in the review details.
// The review password is derived from the API key secret and is never printed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const { KEY_ID, ISSUER, BUNDLE, P8, STEP = 'status', BUILD = '', OOB = '', PLIST = '' } = process.env;
const DIR = 'store/appstore';
const L = fs.existsSync(path.join(DIR, 'listing.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'listing.json'), 'utf8')) : JSON.parse(process.env.LISTING || 'null');
const REVIEW_EMAIL = 'bettereveryday.ai+applereview@gmail.com';
const PASSWORD = 'Rr-' + crypto.createHmac('sha256', P8).update('apple-review-1').digest('base64url').slice(0, 14) + '7';

const NOTES = `Sign-in: please use Sign in with Apple on the first screen (no demo account is needed). Sign-in is required because the core feature is a private cloud backup of each person's training, nutrition and health logs, synced between their devices. Accounts can be deleted at any time in Me > Account > Delete account.

The app is a fitness and nutrition tracker with AI coaching: log food and macros (Fuel tab), workouts (Train tab), daily supplements (Stack tab) and read the health encyclopedia (Learn tab).

Learn is a harm-prevention reference. Steroid pages cover only harms and risks, with no use, dose or source information. Unapproved peptides are shown as research only and can't be added from the app. The app never suggests doses and never links to sellers. Every claim links to its published study.

Apple Health (HealthKit): on the Today tab, scroll to the card labelled "Apple Health" and tap "Connect Apple Health". After the person grants permission, the same card ("From Apple Health today") shows steps, active calories, heart rate and weight read from Apple Health. On a device without HealthKit, such as iPad, the card says Apple Health is not available on this device. Read only; nothing is written to Apple Health, nothing is used for ads or shared.

Not a medical device. For information only. Contact: info@rebornrising.com, +1 786-681-0899.`;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' });
  const body = b64({ iss: ISSUER, iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' });
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: P8, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${head}.${body}.${sig}`;
}
let problems = 0;
async function api(p, opts = {}, soft = false) {
  const url = p.startsWith('http') ? p : 'https://api.appstoreconnect.apple.com/' + (p.startsWith('v') ? p : 'v1/' + p);
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' } });
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = `${opts.method || 'GET'} ${p} ${r.status} ` + JSON.stringify((j.errors || []).map((e) => e.detail || e.title));
    if (soft) { console.log('PROBLEM ' + msg); problems++; return null; }
    throw new Error(msg);
  }
  return j;
}
const send = (method, p, data, soft = true) => api(p, { method, body: JSON.stringify(data) }, soft);
const rel = (type, id) => ({ data: { type, id } });

async function main() {
  const app = (await api('apps?filter[bundleId]=' + BUNDLE)).data[0];
  console.log('app', app.id, app.attributes.name, 'primary locale', app.attributes.primaryLocale, 'content rights', app.attributes.contentRightsDeclaration);

  const builds = (await api(`builds?filter[app]=${app.id}&sort=-uploadedDate&limit=5`)).data;
  for (const b of builds) console.log(`build ${b.attributes.version}: ${b.attributes.processingState}, expired ${b.attributes.expired}`);

  const infos = (await api(`apps/${app.id}/appInfos`)).data;
  const info = infos.find((i) => !/READY_FOR_DISTRIBUTION|REPLACED/.test(i.attributes.appStoreState || i.attributes.state)) || infos[0];
  console.log('appInfo', info.id, info.attributes.appStoreState || info.attributes.state, 'age', info.attributes.appStoreAgeRating);

  let ver = (await api(`apps/${app.id}/appStoreVersions?filter[platform]=IOS`)).data
    .find((v) => /PREPARE_FOR_SUBMISSION|DEVELOPER_REJECTED|REJECTED|METADATA_REJECTED/.test(v.attributes.appStoreState || v.attributes.appVersionState));
  for (const v of (await api(`apps/${app.id}/appStoreVersions?filter[platform]=IOS`)).data) console.log('all versions', v.attributes.versionString, v.attributes.appStoreState, v.attributes.appVersionState || '');
  console.log('version', ver ? `${ver.attributes.versionString} ${ver.attributes.appStoreState} ${ver.attributes.appVersionState || ''}` : 'none open');

  // release: only when M asked in his own words; releases the approved version waiting for a manual release.
  if (STEP === 'release') {
    const wait = (await api(`apps/${app.id}/appStoreVersions?filter[platform]=IOS`)).data
      .find((v) => (v.attributes.appStoreState || v.attributes.appVersionState) === 'PENDING_DEVELOPER_RELEASE' && v.attributes.versionString === process.env.VERSION);
    if (!wait) { console.log('PROBLEM no version', process.env.VERSION, 'waiting for release'); process.exit(1); }
    const r = await send('POST', 'appStoreVersionReleaseRequests', { data: { type: 'appStoreVersionReleaseRequests', relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: wait.id } } } } }, false);
    console.log('release requested', wait.attributes.versionString, r ? 'yes' : 'no');
    return;
  }
  const age = (await api(`appInfos/${info.id}/ageRatingDeclaration`, {}, true))?.data;
  if (age) console.log('age rating answers', JSON.stringify(age.attributes));
  const price = await api(`apps/${app.id}/appPriceSchedule/manualPrices?limit=5`, {}, true);
  console.log('price schedule', price ? `set (${price.data.length} prices)` : 'not set');
  const avail = await api(`apps/${app.id}/appAvailabilityV2`, {}, true);
  console.log('availability', avail ? JSON.stringify(avail.data.attributes) : 'not set');
  if (!price || !avail) problems -= (!price) + (!avail); // missing ones are filled below

  // stats: App Store download numbers. Sales summary when VENDOR is given; Analytics Reports (ongoing request) otherwise.
  if (STEP === 'stats') {
    const zlib = await import('node:zlib');
    const V = process.env.VENDOR || '';
    if (V) {
      for (let d = 1; d <= 8; d++) {
        const day = new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
        const url = `https://api.appstoreconnect.apple.com/v1/salesReports?filter[frequency]=DAILY&filter[reportType]=SALES&filter[reportSubType]=SUMMARY&filter[version]=1_1&filter[vendorNumber]=${V}&filter[reportDate]=${day}`;
        const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token(), Accept: 'application/a-gzip' } });
        if (!r.ok) { console.log('sales', day, r.status, (await r.text()).slice(0, 200)); continue; }
        const rows = zlib.gunzipSync(Buffer.from(await r.arrayBuffer())).toString().split('\n').filter(Boolean);
        const h = rows[0].split('\t'); const iU = h.indexOf('Units'), iT = h.indexOf('Product Type Identifier'), iC = h.indexOf('Country Code'), iS = h.indexOf('SKU');
        let n = 0; const by = {};
        for (const line of rows.slice(1)) { const c = line.split('\t'); if (!/^1/.test(c[iT])) continue; const u = +c[iU]; n += u; by[c[iC]] = (by[c[iC]] || 0) + u; }
        console.log('DOWNLOADS', day, n, JSON.stringify(by));
      }
    }
    const reqs = (await api(`apps/${app.id}/analyticsReportRequests`, {}, true))?.data || [];
    console.log('analytics requests', reqs.map((x) => x.attributes.accessType + (x.attributes.stoppedDueToInactivity ? ' stopped' : '')).join(', ') || 'none');
    let req = reqs.find((x) => x.attributes.accessType === 'ONGOING' && !x.attributes.stoppedDueToInactivity);
    if (!req) { req = (await send('POST', 'analyticsReportRequests', { data: { type: 'analyticsReportRequests', attributes: { accessType: 'ONGOING' }, relationships: { app: rel('apps', app.id) } } }))?.data; console.log('made ongoing analytics request', req ? req.id : 'failed'); return; }
    const reps = (await api(`analyticsReportRequests/${req.id}/reports?filter[category]=APP_STORE_ENGAGEMENT,COMMERCE&limit=200`, {}, true))?.data || [];
    console.log('reports', reps.map((x) => x.attributes.name).join(' | '));
    const want = reps.find((x) => /App Downloads Standard/i.test(x.attributes.name)) || reps.find((x) => /Downloads/i.test(x.attributes.name));
    if (!want) return;
    const inst = (await api(`analyticsReports/${want.id}/instances?filter[granularity]=DAILY&limit=10`, {}, true))?.data || [];
    const totals = {};
    for (const i of inst) {
      const segs = (await api(`analyticsReportInstances/${i.id}/segments`, {}, true))?.data || [];
      for (const sg of segs) {
        const buf = Buffer.from(await (await fetch(sg.attributes.url)).arrayBuffer());
        const rows = zlib.gunzipSync(buf).toString().split('\n').filter(Boolean);
        const h = rows[0].split('\t'); const iD = h.indexOf('Date'), iC = h.indexOf('Counts'), iK = h.indexOf('Download Type'), iTer = h.indexOf('Territory');
        for (const line of rows.slice(1)) { const c = line.split('\t'); const k = `${c[iD]} ${c[iK]}`; totals[k] = (totals[k] || 0) + (+c[iC] || 0); }
      }
    }
    for (const k of Object.keys(totals).sort()) console.log('ANALYTICS', k, totals[k]);
    return;
  }
  // submit: sends the open version (build already attached by fill) to App Review. Release stays MANUAL.
  if (STEP === 'submit') {
    if (!ver) { console.log('PROBLEM no open version to submit'); process.exit(1); }
    const b = await api(`appStoreVersions/${ver.id}/build`, {}, true);
    if (!b || !b.data) { console.log('PROBLEM no build attached to', ver.attributes.versionString); process.exit(1); }
    let sub = (await api(`reviewSubmissions?filter[app]=${app.id}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`)).data[0];
    if (!sub) sub = (await send('POST', 'reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: rel('apps', app.id) } } }, false)).data;
    const item = await send('POST', 'reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: rel('reviewSubmissions', sub.id), appStoreVersion: rel('appStoreVersions', ver.id) } } });
    console.log('submission item', item ? 'added' : 'not added (may already be in it)');
    const done = await send('PATCH', `reviewSubmissions/${sub.id}`, { data: { type: 'reviewSubmissions', id: sub.id, attributes: { submitted: true } } }, false);
    console.log('submitted for review', ver.attributes.versionString, 'build', b.data.attributes.version, done ? 'yes' : 'no');
    return;
  }
  if (STEP === 'status') {
    if (ver) {
      const vl = (await api(`appStoreVersions/${ver.id}/appStoreVersionLocalizations`)).data;
      for (const l of vl) {
        const sets = (await api(`appStoreVersionLocalizations/${l.id}/appScreenshotSets?include=appScreenshots`));
        console.log('locale', l.attributes.locale, 'desc', (l.attributes.description || '').length, 'kw', (l.attributes.keywords || '').length,
          'shots', sets.data.map((s) => `${s.attributes.screenshotDisplayType}:${s.relationships.appScreenshots.data.length}`).join(' '));
      }
      const b = await api(`appStoreVersions/${ver.id}/build`, {}, true);
      console.log('attached build', b?.data?.attributes?.version || 'none');
      const rd = await api(`appStoreVersions/${ver.id}/appStoreReviewDetail`, {}, true);
      console.log('review detail', rd?.data ? JSON.stringify({ ...rd.data.attributes, demoAccountPassword: rd.data.attributes.demoAccountPassword ? 'set' : '' }) : 'none');
    }
    return;
  }

  if (STEP === 'reviewer' || STEP === 'verify') return reviewer(ver);
  if (STEP === 'fix') return fix(app, info, ver);
  if (STEP === 'device') {
    const b = builds.find((x) => x.attributes.version === (BUILD || '110'));
    const bb = await api(`builds/${b.id}/buildBundles`, {}, true) || await api(`builds/${b.id}?include=buildBundles`, {}, true);
    console.log('build', b.attributes.version, JSON.stringify(b.attributes));
    for (const x of (bb.data && bb.data.length ? bb.data : bb.included || [])) console.log('bundle', JSON.stringify(x.attributes));
    return;
  }
  if (STEP === 'notes') return reviewDetail(ver, { demoAccountRequired: false, demoAccountName: '', demoAccountPassword: '', notes: NOTES });

  // ---- fill ----
  for (const u of L ? [L.supportUrl, L.marketingUrl, ...Object.values(L.privacyUrl)] : []) {
    const r = await fetch(u, { redirect: 'follow' }).catch(() => null);
    console.log('url', u, r ? r.status : 'unreachable');
  }
  if (app.attributes.contentRightsDeclaration == null)
    await send('PATCH', `apps/${app.id}`, { data: { type: 'apps', id: app.id, attributes: { contentRightsDeclaration: 'USES_THIRD_PARTY_CONTENT' } } });

  await send('PATCH', `appInfos/${info.id}`, { data: { type: 'appInfos', id: info.id, relationships: {
    primaryCategory: rel('appCategories', 'HEALTH_AND_FITNESS'), secondaryCategory: rel('appCategories', 'FOOD_AND_DRINK') } } });

  const il = (await api(`appInfos/${info.id}/appInfoLocalizations`)).data;
  for (const [loc, v] of Object.entries(L ? L.locales : {})) {
    const attributes = { name: L.name, subtitle: v.subtitle, privacyPolicyUrl: L.privacyUrl[loc] };
    const have = il.find((x) => x.attributes.locale === loc);
    if (have) await send('PATCH', `appInfoLocalizations/${have.id}`, { data: { type: 'appInfoLocalizations', id: have.id, attributes } });
    else await send('POST', 'appInfoLocalizations', { data: { type: 'appInfoLocalizations', attributes: { locale: loc, ...attributes }, relationships: { appInfo: rel('appInfos', info.id) } } });
    console.log('app info', loc, 'done');
  }

  if (age && !age.attributes.ageRatingOverrideV2) {
    // Answers from store-readiness/store-forms: medical info frequent, drug references infrequent (harms only), 18+.
    const a = {};
    for (const [k, val] of Object.entries(age.attributes)) {
      if (val !== null) continue;
      if (/Override|kidsAgeBand|developerAgeRatingInfoUrl/i.test(k)) continue;
      a[k] = typeof val === 'boolean' ? false : 'NONE';
    }
    const grade = (k, level) => { if (k in age.attributes) a[k] = level; };
    const enumOf = (s) => (/INTENSE|MILD/.test(JSON.stringify(age.attributes)) ? s : s.split('_')[0]);
    grade('medicalOrTreatmentInformation', enumOf('FREQUENT_OR_INTENSE'));
    grade('alcoholTobaccoOrDrugUseOrReferences', enumOf('INFREQUENT_OR_MILD'));
    if ('healthOrWellnessTopics' in age.attributes) a.healthOrWellnessTopics = true;
    if ('ageRatingOverrideV2' in age.attributes) a.ageRatingOverrideV2 = 'EIGHTEEN_PLUS';
    else if ('ageRatingOverride' in age.attributes) a.ageRatingOverride = 'SEVENTEEN_PLUS';
    const ok = await send('PATCH', `ageRatingDeclarations/${age.id}`, { data: { type: 'ageRatingDeclarations', id: age.id, attributes: a } });
    console.log('age rating', ok ? 'saved' : 'not saved', JSON.stringify(a));
  }

  if (!price) {
    const pts = (await api(`apps/${app.id}/appPricePoints?filter[territory]=USA&limit=200`)).data;
    const free = pts.find((p) => Number(p.attributes.customerPrice) === 0);
    const ok = free && await send('POST', 'appPriceSchedules', {
      data: { type: 'appPriceSchedules', relationships: { app: rel('apps', app.id), baseTerritory: rel('territories', 'USA'),
        manualPrices: { data: [{ type: 'appPrices', id: '${free}' }] } } },
      included: [{ type: 'appPrices', id: '${free}', attributes: { startDate: null }, relationships: { appPricePoint: rel('appPricePoints', free.id) } }] });
    console.log('price free', ok ? 'saved' : 'not saved');
  }
  if (!avail) {
    const terr = (await api('territories?limit=200')).data;
    const ok = await send('POST', 'v2/appAvailabilities', {
      data: { type: 'appAvailabilities', attributes: { availableInNewTerritories: true }, relationships: { app: rel('apps', app.id),
        territoryAvailabilities: { data: terr.map((t, i) => ({ type: 'territoryAvailabilities', id: '${t' + i + '}' })) } } },
      included: terr.map((t, i) => ({ type: 'territoryAvailabilities', id: '${t' + i + '}', attributes: { available: true },
        relationships: { territory: rel('territories', t.id) } })) });
    console.log('availability all', terr.length, 'countries', ok ? 'saved' : 'not saved');
  }

  if (!ver) {
    ver = (await send('POST', 'appStoreVersions', { data: { type: 'appStoreVersions',
      attributes: { platform: 'IOS', versionString: process.env.VERSION || '1.0' }, relationships: { app: rel('apps', app.id) } } }, false)).data;
    console.log('made version', process.env.VERSION || '1.0');
  }
  // Manual release: Android and iPhone go live together, so M releases after approval.
  await send('PATCH', `appStoreVersions/${ver.id}`, { data: { type: 'appStoreVersions', id: ver.id,
    attributes: { copyright: '2026 REBORN RISING LLC', releaseType: 'MANUAL' } } });

  const vl = (await api(`appStoreVersions/${ver.id}/appStoreVersionLocalizations`)).data;
  for (const [loc, v] of Object.entries(L ? L.locales : {})) {
    const attributes = { description: v.description, keywords: v.keywords, promotionalText: v.promotionalText, supportUrl: L.supportUrl, marketingUrl: L.marketingUrl };
    // Updates after 1.0 need What's New text.
    if (v.whatsNew && ver.attributes && ver.attributes.versionString !== '1.0') attributes.whatsNew = v.whatsNew;
    let have = vl.find((x) => x.attributes.locale === loc);
    if (have) await send('PATCH', `appStoreVersionLocalizations/${have.id}`, { data: { type: 'appStoreVersionLocalizations', id: have.id, attributes } });
    else have = (await send('POST', 'appStoreVersionLocalizations', { data: { type: 'appStoreVersionLocalizations', attributes: { locale: loc, ...attributes }, relationships: { appStoreVersion: rel('appStoreVersions', ver.id) } } }))?.data;
    console.log('version text', loc, have ? 'done' : 'failed');
    if (have) await screenshots(have.id, path.join(DIR, loc));
  }

  // Languages that exist on the page but are not in listing.json (e.g. ar-SA): set only What's New.
  if (ver.attributes && ver.attributes.versionString !== '1.0') {
    const vl2 = (await api(`appStoreVersions/${ver.id}/appStoreVersionLocalizations`)).data;
    for (const [loc, text] of Object.entries((L && L.whatsNewOnly) || {})) {
      const have = vl2.find((x) => x.attributes.locale === loc);
      if (!have) { console.log('whats new', loc, 'no such language'); continue; }
      const ok = await send('PATCH', `appStoreVersionLocalizations/${have.id}`, { data: { type: 'appStoreVersionLocalizations', id: have.id, attributes: { whatsNew: text } } });
      console.log('whats new', loc, ok ? 'done' : 'failed');
    }
  }

  const want = builds.find((b) => (BUILD ? b.attributes.version === BUILD : true) && b.attributes.processingState === 'VALID');
  if (want) {
    const ok = await send('PATCH', `appStoreVersions/${ver.id}/relationships/build`, rel('builds', want.id));
    console.log('attached build', want.attributes.version, ok ? 'yes' : 'no');
  } else console.log('PROBLEM no processed build', BUILD);

}

// Fixes what App Store Connect lists as missing: privacy URL on every app-info language,
// screenshots that never finished processing, and prints app-info fields (medical device question).
async function fix(app, info, ver) {
  console.log('appInfo fields', JSON.stringify(info.attributes));
  const il = (await api(`appInfos/${info.id}/appInfoLocalizations`)).data;
  for (const l of il) {
    console.log('app info', l.attributes.locale, 'privacy', l.attributes.privacyPolicyUrl);
    if (!l.attributes.privacyPolicyUrl) {
      const url = l.attributes.locale.startsWith('es') ? 'https://bettereverydayai-svg.github.io/reborn-app/privacy/es/' : 'https://bettereverydayai-svg.github.io/reborn-app/privacy/';
      const ok = await send('PATCH', `appInfoLocalizations/${l.id}`, { data: { type: 'appInfoLocalizations', id: l.id, attributes: { privacyPolicyUrl: url } } });
      console.log('  privacy url set', !!ok);
    }
  }
  const vl = (await api(`appStoreVersions/${ver.id}/appStoreVersionLocalizations`)).data;
  for (const l of vl) {
    const sets = await api(`appStoreVersionLocalizations/${l.id}/appScreenshotSets?include=appScreenshots&limit[appScreenshots]=50`);
    const shots = Object.fromEntries((sets.included || []).map((x) => [x.id, x]));
    for (const set of sets.data) {
      for (const r of set.relationships.appScreenshots.data) {
        const sh = shots[r.id] || (await api(`appScreenshots/${r.id}`)).data;
        const st = sh.attributes.assetDeliveryState || {};
        console.log(l.attributes.locale, set.attributes.screenshotDisplayType, sh.attributes.fileName, st.state, JSON.stringify(st.errors || []));
        if (st.state === 'COMPLETE') continue;
        const file = path.join(DIR, l.attributes.locale, sh.attributes.fileName || '');
        if (set.attributes.screenshotDisplayType !== 'APP_IPHONE_67' || !fs.existsSync(file)) {
          // A half-uploaded picture with no file here: remove it so it stops blocking Submit.
          const ok = await api(`appScreenshots/${sh.id}`, { method: 'DELETE' }, true);
          console.log('  removed stuck', sh.attributes.fileName, ok ? 'ok' : 'failed');
          continue;
        }
        await api(`appScreenshots/${sh.id}`, { method: 'DELETE' }, true);
        await uploadOne(set.id, file);
      }
    }
  }
}

async function uploadOne(setId, file) {
  const f = path.basename(file);
  const buf = fs.readFileSync(file);
  const shot = (await send('POST', 'appScreenshots', { data: { type: 'appScreenshots', attributes: { fileName: f, fileSize: buf.length },
    relationships: { appScreenshotSet: rel('appScreenshotSets', setId) } } }))?.data;
  if (!shot) return;
  for (const op of shot.attributes.uploadOperations) {
    const headers = Object.fromEntries(op.requestHeaders.map((h) => [h.name, h.value]));
    const r = await fetch(op.url, { method: op.method, headers, body: buf.subarray(op.offset, op.offset + op.length) });
    if (!r.ok) { console.log('PROBLEM upload', f, r.status); problems++; }
  }
  const md5 = crypto.createHash('md5').update(buf).digest('hex');
  const ok = await send('PATCH', `appScreenshots/${shot.id}`, { data: { type: 'appScreenshots', id: shot.id, attributes: { uploaded: true, sourceFileChecksum: md5 } } });
  console.log('  re-uploaded', f, ok ? 'ok' : 'failed');
}

async function screenshots(locId, dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
  const sets = (await api(`appStoreVersionLocalizations/${locId}/appScreenshotSets?include=appScreenshots`)).data;
  let set = sets.find((s) => s.attributes.screenshotDisplayType === 'APP_IPHONE_67');
  if (set && set.relationships.appScreenshots.data.length >= files.length) { console.log('  screenshots already there'); return; }
  if (set) for (const s of set.relationships.appScreenshots.data) await api(`appScreenshots/${s.id}`, { method: 'DELETE' }, true);
  else set = (await send('POST', 'appScreenshotSets', { data: { type: 'appScreenshotSets', attributes: { screenshotDisplayType: 'APP_IPHONE_67' },
    relationships: { appStoreVersionLocalization: rel('appStoreVersionLocalizations', locId) } } }))?.data;
  if (!set) return;
  for (const f of files) {
    const buf = fs.readFileSync(path.join(dir, f));
    const shot = (await send('POST', 'appScreenshots', { data: { type: 'appScreenshots', attributes: { fileName: f, fileSize: buf.length },
      relationships: { appScreenshotSet: rel('appScreenshotSets', set.id) } } }))?.data;
    if (!shot) continue;
    for (const op of shot.attributes.uploadOperations) {
      const headers = Object.fromEntries(op.requestHeaders.map((h) => [h.name, h.value]));
      const r = await fetch(op.url, { method: op.method, headers, body: buf.subarray(op.offset, op.offset + op.length) });
      if (!r.ok) { console.log('PROBLEM upload', f, r.status); problems++; }
    }
    const md5 = crypto.createHash('md5').update(buf).digest('hex');
    const ok = await send('PATCH', `appScreenshots/${shot.id}`, { data: { type: 'appScreenshots', id: shot.id, attributes: { uploaded: true, sourceFileChecksum: md5 } } });
    console.log('  screenshot', f, ok ? 'uploaded' : 'failed');
  }
}

async function reviewDetail(ver, attributes) {
  if (!ver) { console.log('PROBLEM no open version'); problems++; return; }
  const users = (await api('users?limit=50')).data;
  const holder = users.find((u) => (u.attributes.roles || []).includes('ACCOUNT_HOLDER')) || users[0];
  const rd = await api(`appStoreVersions/${ver.id}/appStoreReviewDetail`, {}, true);
  const now = rd?.data?.attributes || {};
  // Contact details already saved in App Store Connect stay as they are (business phone +1 786-681-0899).
  const base = { contactFirstName: now.contactFirstName || holder.attributes.firstName, contactLastName: now.contactLastName || holder.attributes.lastName,
    contactPhone: now.contactPhone || '+1 786 681 0899', contactEmail: now.contactEmail || 'info@rebornrising.com', ...attributes };
  const ok = rd?.data
    ? await send('PATCH', `appStoreReviewDetails/${rd.data.id}`, { data: { type: 'appStoreReviewDetails', id: rd.data.id, attributes: base } })
    : await send('POST', 'appStoreReviewDetails', { data: { type: 'appStoreReviewDetails', attributes: base, relationships: { appStoreVersion: rel('appStoreVersions', ver.id) } } });
  console.log('review details', ok ? 'saved' : 'not saved', Object.keys(base).join(','));
}

async function reviewer(ver) {
  const key = (PLIST.match(/<key>API_KEY<\/key>\s*<string>([^<]+)<\/string>/) || [])[1];
  if (!key) throw new Error('no Firebase API key in the plist secret');
  const fbx = async (method, body) => {
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${method}?key=${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ios-Bundle-Identifier': BUNDLE }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) console.log('firebase', method, r.status, j.error && j.error.message);
    return r.ok ? j : null;
  };
  if (STEP === 'reviewer') {
    let s = await fbx('signUp', { email: REVIEW_EMAIL, password: PASSWORD, returnSecureToken: true });
    if (!s) s = await fbx('signInWithPassword', { email: REVIEW_EMAIL, password: PASSWORD, returnSecureToken: true });
    if (!s) throw new Error('could not make the review login');
    const look = await fbx('lookup', { idToken: s.idToken });
    const verified = look && look.users[0].emailVerified;
    console.log('review login ready, verified', verified);
    if (!verified) console.log('verification email', (await fbx('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: s.idToken })) ? 'sent' : 'failed');
    else await reviewDetail(ver, { demoAccountName: REVIEW_EMAIL, demoAccountPassword: PASSWORD, demoAccountRequired: true });
    return;
  }
  if (OOB) console.log('verify', (await fbx('update', { oobCode: OOB })) ? 'done' : 'failed');
  const s = await fbx('signInWithPassword', { email: REVIEW_EMAIL, password: PASSWORD, returnSecureToken: true });
  const look = s && await fbx('lookup', { idToken: s.idToken });
  const verified = !!(look && look.users[0].emailVerified);
  console.log('review login verified', verified);
  if (verified) await reviewDetail(ver, { demoAccountName: REVIEW_EMAIL, demoAccountPassword: PASSWORD, demoAccountRequired: true });
}

main().then(() => { console.log(problems ? `finished with ${problems} problem(s)` : 'finished'); })
  .catch((e) => { console.log(String(e.message || e)); process.exit(1); });
