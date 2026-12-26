import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import worker from '../src/worker.ts';
import { tournamentMemberId, serializedCompetition, memberAccounts } from '../src/tournamentStore.ts';
import * as E from '../src/competition.ts';
import { statePath, DELETED_NAME } from '../src/accountLifecycle.ts';

const projectId = 'dart-01-8cea6';
const meetingId = 'meeting-1';
const participantCode = 'ABC123';
const adminCode = 'ADMIN123';
const prefix = `/v1/projects/${projectId}/databases/(default)/documents`;
const base = `/meetings/${meetingId}`;
const docs = new Map();
const authUsers = new Map();
const deletedUsers = new Set();
let version = 0;
let failAuthDelete = false;
let failAuthLookup = false;
const originalFetch = globalThis.fetch;
let keyPair, publicJwk, env;
const b64 = bytes => Buffer.from(bytes).toString('base64url');
const hash = async str => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))).toString('hex');
const idFor = async uid => 'member-' + await hash(JSON.stringify([meetingId, uid]));
const encodeFields = values => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { booleanValue: v } : { integerValue: String(v) }]));
function doc(path, fields) { return { name: `projects/${projectId}/databases/(default)/documents${path}`, fields, updateTime: new Date(1700000000000 + ++version).toISOString() }; }
function response(value, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } }); }

async function jwt(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const uid = claims.sub || 'person-1';
  if (!authUsers.has(uid) && !deletedUsers.has(uid)) authUsers.set(uid, {
    localId: uid, email: claims.email || 'test@example.invalid', emailVerified: true, displayName: claims.name || 'Player A', validSince: '0',
  });
  const header = b64(JSON.stringify({ alg: 'RS256', kid: 'test-key' }));
  const payload = b64(JSON.stringify({ aud: projectId, iss: `https://securetoken.google.com/${projectId}`, sub: 'person-1', exp: now + 3600, iat: now, auth_time: now - 5, name: 'Player A', email: 'test@example.invalid', email_verified: true, firebase: { sign_in_provider: 'password' }, ...claims }));
  const data = `${header}.${payload}`;
  return `${data}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, new TextEncoder().encode(data)))}`;
}

async function call(path, { token, claims, method = 'GET', body, admin = false, code, environment = env } = {}) {
  const headers = new Headers({ 'Content-Type': 'application/json', [admin ? 'X-Admin-Code' : 'X-Participant-Code']: code || (admin ? adminCode : participantCode) });
  if (token !== null) headers.set('Authorization', `Bearer ${token || await jwt(claims)}`);
  const result = await worker.fetch(new Request(`https://test.invalid${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }), environment);
  return { status: result.status, body: await result.json() };
}

before(async () => {
  keyPair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign','verify']);
  publicJwk = { ...await crypto.subtle.exportKey('jwk', keyPair.publicKey), kid: 'test-key' };
  const pem = Buffer.from(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey)).toString('base64');
  env = {
    DART_PREVIEW_MODE: '0',
    GOOGLE_SERVICE_ACCOUNT_JSON_V2: { get: async () => JSON.stringify({ client_email: 'test@example.invalid', private_key: `-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----` }) },
    DART_MASTER_KEY: { get: async () => 'test' },
    ASSETS: { fetch: async () => response({}, 404) },
  };
  docs.set(base, doc(base, encodeFields({ title: 'test', participantCodeHash: await hash(participantCode), adminCodeHash: await hash(adminCode), tournamentStatus: 'open' })));
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'www.googleapis.com') return response({ keys: [publicJwk] });
    if (url.hostname === 'oauth2.googleapis.com') return response({ access_token: 'fake-token' });
    if (url.hostname === 'identitytoolkit.googleapis.com') {
      const body = JSON.parse(init.body);
      if (url.pathname.endsWith('accounts:lookup')) {
        if (failAuthLookup) return response({ error: { message: 'PERMISSION_DENIED' } }, 403);
        return response({ users: body.localId.map(id => authUsers.get(id)).filter(Boolean) });
      }
      if (url.pathname.endsWith('accounts:update')) {
        const user = authUsers.get(body.localId);
        if (!user) return response({ error: { message: 'USER_NOT_FOUND' } }, 400);
        user.validSince = body.validSince;
        return response({ localId: body.localId });
      }
      if (url.pathname.endsWith('accounts:delete')) {
        if (failAuthDelete) return response({ error: { message: 'PERMISSION_DENIED' } }, 403);
        if (!authUsers.has(body.localId)) return response({ error: { message: 'USER_NOT_FOUND' } }, 400);
        authUsers.delete(body.localId);
        deletedUsers.add(body.localId);
        return response({});
      }
    }
    assert.equal(url.hostname, 'firestore.googleapis.com');
    assert.ok(url.pathname.startsWith(prefix));
    const path = url.pathname.slice(prefix.length);
    const method = init.method || 'GET';
    if (method === 'GET' && docs.has(path)) return response(docs.get(path));
    if (method === 'GET' && url.searchParams.has('pageSize')) {
      const all = [...docs.entries()].filter(([p]) => p.startsWith(path + '/') && !p.slice(path.length+1).includes('/')).sort(([a],[b])=>a.localeCompare(b)).map(([,d]) => d);
      const size = Number(url.searchParams.get('pageSize'));
      const offset = Number(url.searchParams.get('pageToken') || '0');
      return response({ documents: all.slice(offset, offset + size), ...(offset + size < all.length ? { nextPageToken: String(offset + size) } : {}) });
    }
    if (method === 'POST' && path === ':runQuery') {
      const collection = JSON.parse(init.body).structuredQuery.from[0].collectionId;
      assert.ok(['meetings', 'previewPracticeMeetings'].includes(collection));
      return response([...docs.entries()].filter(([p]) => p.startsWith('/' + collection + '/') && p.split('/').length === 3).map(([,document])=>({document})));
    }
    if (method === 'POST' && path === ':commit') {
      const { writes } = JSON.parse(init.body);
      const targetPath = write => (write.delete || write.update.name).split('/documents')[1];
      for (const write of writes) {
        const current = docs.get(targetPath(write)), condition = write.currentDocument || {};
        if (condition.exists === false && current || condition.exists === true && !current || condition.updateTime && condition.updateTime !== current?.updateTime) return response({error:{status:'FAILED_PRECONDITION'}}, 400);
      }
      for (const write of writes) {
        const target = targetPath(write);
        if (write.delete) { docs.delete(target); continue; }
        const values = write.update.fields || {};
        const fields = write.updateMask ? { ...docs.get(target)?.fields } : {};
        if (write.updateMask) for (const field of write.updateMask.fieldPaths) {
          if (Object.hasOwn(values, field)) fields[field] = values[field]; else delete fields[field];
        }
        else Object.assign(fields, values);
        docs.set(target, doc(target, fields));
      }
      return response({});
    }
    return response({}, 404);
  };
});
after(() => { globalThis.fetch = originalFetch; });

test('anonymous, unverified, missing and manipulated tokens are denied', async () => {
  for (const opts of [
    { token: null }, { claims: { email_verified: false } },
    { claims: { firebase: { sign_in_provider: 'anonymous' } } },
    { claims: { name: '' } }, { claims: { aud: 'other-project' } },
    { claims: { exp: 0 } },
  ]) assert.equal((await call('/api/session', { method: 'POST', ...opts })).status, 401);
  const original = await jwt();
  const [header, payload, signature] = original.split('.');
  const altered = JSON.parse(Buffer.from(payload, 'base64url').toString());
  altered.sub = 'forged';
  assert.equal((await call('/api/session', { method: 'POST', token: `${header}.${b64(JSON.stringify(altered))}.${signature}` })).status, 401);
  assert.equal((await call('/api/session', { method: 'POST' })).status, 200);
});

test('a participant registers their own signed identity, never a supplied UID or name', async () => {
  const route = `/api${base}/participants`;
  assert.equal((await call(route, { method: 'POST', body: { name: 'Impersonation', guest: true } })).status, 403);
  const result = await call(route, { method: 'POST', body: { self: true, name: 'Impersonation', accountUid: 'victim' } });
  const id = await idFor('person-1');
  assert.deepEqual(result, { status: 201, body: { participant: { id, name: 'Player A', isSelf: true } } });
  assert.equal(docs.get(`${base}/participants/${id}`).fields.accountUid.stringValue, 'person-1');
  const repeat = await call(route, { method: 'POST', body: { self: true }, claims: { name: 'Renamed' } });
  assert.equal(repeat.body.participant.id, id);
  assert.equal(repeat.body.participant.name, 'Player A');
  assert.equal(repeat.status, 200);
});

test('another account cannot claim existing identity; UIDs are not returned', async () => {
  const route = `/api${base}/participants`;
  const result = await call(route, { method: 'POST', body: { self: true }, claims: { sub: 'person-2' } });
  assert.equal(result.status, 201);
  assert.notEqual(result.body.participant.id, await idFor('person-1'));
  const listing = await call(route, { claims: { sub: 'person-2' } });
  assert.equal(listing.body.participants.find(p => p.id === result.body.participant.id).isSelf, true);
  assert.equal(listing.body.participants.find(p => p.id !== result.body.participant.id).isSelf, false);
  assert.equal(JSON.stringify(listing.body).includes('person-1'), false);
  assert.equal(JSON.stringify(listing.body).includes('person-2'), false);
});

test('admin can still add unlinked participants, but cannot forge an account link', async () => {
  const result = await call(`/api${base}/participants`, { method: 'POST', admin: true, body: { guest: true, name: 'Guest', accountUid: 'victim' } });
  assert.equal(result.status, 201);
  assert.equal(result.body.participant.isSelf, false);
  assert.equal(docs.get(`${base}/participants/${result.body.participant.id}`).fields.accountUid, undefined);
});

test('only a match participant can amend their own individual record; admin can amend others', async () => {
  const a = await idFor('person-1'), b = await idFor('person-2');
  const matchPath = `${base}/matches/match1`;
  docs.set(matchPath, doc(matchPath, encodeFields({ playerAId: a, playerBId: b, matchType: 'singles' })));
  const route = `/api${matchPath}/individual-record`;
  const record = id => ({ playerRecords: { [id]: { stats: { '1': 10 } } } });
  assert.equal((await call(route, { method: 'PATCH', body: record(b) })).status, 403);
  assert.equal((await call(route, { method: 'PATCH', body: record(a), claims: { sub: 'outsider' } })).status, 403);
  assert.equal((await call(route, { method: 'PATCH', body: record(a) })).status, 200);
  assert.equal((await call(route, { method: 'PATCH', body: record(b), admin: true })).status, 200);
});

test('finalized practice results cannot be individually changed by participants', async () => {
  const prior = docs.get(base);
  docs.set(base, doc(base, { ...prior.fields, tournamentStatus: { stringValue: 'finalized' } }));
  try {
    const id = await idFor('person-1');
    assert.equal((await call(`/api${base}/matches/match1/individual-record`, { method: 'PATCH', body: { playerRecords: { [id]: { stats: { '1': 99 } } } } })).status, 409);
  } finally { docs.set(base, prior); }
});

test('simultaneous registration from two devices returns one stable participant', async () => {
  const route = `/api${base}/participants`;
  const claims = { sub: 'person-multiple-devices', name: 'Multi' };
  const results = await Promise.all([1,2].map(() => call(route, { method: 'POST', body: { self: true }, claims })));
  assert.ok(results.every(r => [200,201].includes(r.status)));
  assert.equal(results[0].body.participant.id, results[1].body.participant.id);
  assert.equal([...docs.values()].filter(d => d.fields.accountUid?.stringValue === claims.sub).length, 1);
});

test('all-device logout revokes previously issued JWTs, but permits a fresh login', async () => {
  const uid = 'multi-logout';
  const path = await statePath(uid);
  docs.set(path,doc(path,encodeFields({tournamentPushDevicesJson:JSON.stringify([{token:'device',at:100}])})));
  const oldToken = await jwt({ sub: uid });
  assert.equal((await call('/api/account/status', { token: oldToken })).body.state, 'active');
  assert.equal((await call('/api/account/logout-all', { token: oldToken, method: 'POST' })).body.loggedOutAll, true);
  assert.equal(docs.get(path).fields.tournamentPushDevicesJson,undefined);
  assert.ok(docs.get(path).fields.notificationLogoutAt);
  assert.equal((await call('/api/session', { token: oldToken, method: 'POST' })).status, 401);
  const since = Number(authUsers.get(uid).validSince);
  const newToken = await jwt({ sub: uid, auth_time: since + 1 });
  assert.equal((await call('/api/session', { token: newToken, method: 'POST' })).status, 200);
});

test('app-only withdrawal blocks practice, preserves records and common authentication', async () => {
  const uid = 'person-2';
  const p = `${base}/participants/${await idFor(uid)}`;
  const original = structuredClone(docs.get(p));
  assert.equal((await call('/api/account/withdraw', { method: 'POST', claims: { sub: uid, auth_time: Math.floor(Date.now()/1000) - 600 } })).body.error, 'RECENT_LOGIN_REQUIRED');
  assert.equal((await call('/api/account/withdraw', { method: 'POST', claims: { sub: uid } })).body.state, 'withdrawn');
  assert.equal((await call('/api/account/status', { claims: { sub: uid } })).body.state, 'withdrawn');
  assert.equal((await call(`/api${base}/participants`, { claims: { sub: uid } })).body.error, 'PRACTICE_WITHDRAWN');
  assert.deepEqual(docs.get(p), original);
  assert.ok(authUsers.has(uid));
});

test('management API failure fails closed without using protected data', async () => {
  failAuthLookup = true;
  try { assert.equal((await call('/api/session', { method: 'POST' })).body.error, 'AUTH_MANAGEMENT_UNAVAILABLE'); }
  finally { failAuthLookup = false; }
});

test('account deletion is resumable, paginates, anonymizes exact IDs, preserves all scores, and deletes Auth last', async () => {
  const uid = 'person-1', a = await idFor(uid), b = await idFor('person-2');
  const path = await statePath(uid);
  const prior = docs.get(base);
  const groups = [{ ids: [a,b], names: ['Player A','Player A'], legsWon: 2, legRate: 50 }];
  const ranking = [{ id: a, name:'Player A', rank:1, legsWon:2 }, { id:b, name:'Player A', rank:2, legsWon:1 }];
  docs.set(base, doc(base, { ...prior.fields, ...encodeFields({ ownerUid:uid, tieGroupsJson:JSON.stringify(groups), finalRankingJson:JSON.stringify(ranking), tournamentNotice:'Player A・Player Aは各試合のスタッツを入力してください。' }) }));
  for (let i=0;i<43;i++) {
    const mp = `${base}/matches/history-${i.toString().padStart(3,'0')}`;
    docs.set(mp, doc(mp, encodeFields({ playerAId:a, playerAName:'Player A', playerBId:b, playerBName:'Player A', teamAIdsJson:JSON.stringify([a]), teamANamesJson:JSON.stringify(['Player A']), teamBIdsJson:JSON.stringify([b]), teamBNamesJson:JSON.stringify(['Player A']), aLegWins:2, bLegWins:1, leg1PlayerStatsJson:JSON.stringify({[a]:42,[b]:44}) })));
  }
  const doubles = `${base}/matches/doubles`;
  docs.set(doubles, doc(doubles, encodeFields({ playerAId:b, playerAName:'Player A', teamAIdsJson:JSON.stringify([b,a]), teamANamesJson:JSON.stringify(['Player A','Player A']), playerBId:'guest', playerBName:'Guest', aLegWins:1, bLegWins:2 })));
  assert.equal((await call('/api/account/delete', { method:'POST', claims:{ sub:uid, auth_time:Math.floor(Date.now()/1000)-600 } })).body.error, 'RECENT_LOGIN_REQUIRED');
  assert.equal((await call('/api/account/delete', { method:'POST', claims:{ sub:uid } })).body.stage, 'locked');
  assert.equal((await call('/api/account/status', { claims:{sub:uid} })).body.state, 'deleting');
  assert.equal((await call('/api/meetings', { method:'POST', claims:{sub:uid}, body:{title:'Blocked'} })).body.error, 'ACCOUNT_DELETING');
  assert.ok(authUsers.has(uid));
  // Later request (after an interruption). Keep Auth until every history page is processed.
  assert.equal((await call('/api/account/delete', { method:'POST', claims:{sub:uid} })).body.stage, 'records');
  assert.equal(docs.get(`${base}/participants/${a}`).fields.name.stringValue, DELETED_NAME);
  assert.equal(docs.get(`${base}/participants/${a}`).fields.accountUid, undefined);
  assert.equal(docs.get(`${base}/participants/${b}`).fields.name.stringValue, 'Player A');
  const afterMeeting = docs.get(base).fields;
  assert.equal(afterMeeting.ownerUid, undefined);
  assert.deepEqual(JSON.parse(afterMeeting.tieGroupsJson.stringValue)[0].names, [DELETED_NAME,'Player A']);
  assert.equal(JSON.parse(afterMeeting.finalRankingJson.stringValue)[0].rank,1);
  assert.equal(JSON.parse(afterMeeting.finalRankingJson.stringValue)[1].name,'Player A');
  assert.equal((await call(`/api${base}/matches`, { method:'POST', claims:{sub:'other-admin'}, admin:true, body:{playerAId:a,playerBId:b,legs:[{}, {}, {}]} })).body.error, 'PLAYER_ACCOUNT_DELETED');
  failAuthDelete = true;
  let error;
  for (let i=0;i<12;i++) {
    const step = await call('/api/account/delete', { method:'POST', claims:{sub:uid} });
    if (step.status >= 400) {error=step.body.error;break;}
    assert.equal(step.body.done,false);
    assert.ok(authUsers.has(uid));
  }
  assert.equal(error,'AUTH_DELETE_FAILED');
  assert.equal((await call('/api/account/status', { claims:{sub:uid} })).body.state, 'deleting');
  assert.ok(authUsers.has(uid));
  for (let i=0;i<43;i++) {
    const history=docs.get(`${base}/matches/history-${i.toString().padStart(3,'0')}`).fields;
    assert.equal(history.playerAName.stringValue,DELETED_NAME);
    assert.equal(history.playerBName.stringValue,'Player A');
    assert.equal(history.aLegWins.integerValue,'2');
    assert.deepEqual(JSON.parse(history.leg1PlayerStatsJson.stringValue),{[a]:42,[b]:44});
  }
  const ds=docs.get(doubles).fields;
  assert.deepEqual(JSON.parse(ds.teamANamesJson.stringValue),['Player A',DELETED_NAME]);
  assert.equal(ds.playerAName.stringValue,'Player A');
  failAuthDelete = false;
  assert.deepEqual((await call('/api/account/delete', { method:'POST', claims:{sub:uid} })).body,{done:true,stage:'complete'});
  assert.equal(authUsers.has(uid),false);
  assert.equal(docs.has(path),false);
  assert.equal((await call('/api/account/status', { claims:{sub:uid} })).status,401);
  // A new UID (even for the same email) is unrelated to the deleted record.
  assert.equal((await call('/api/account/status', { claims:{sub:'new-person-1'} })).body.state,'active');
  assert.notEqual(await idFor('new-person-1'),a);
});

test('creation of a meeting and its account link are atomic; owner deletion preserves meeting', async () => {
  const uid = 'creator';
  const result = await call('/api/meetings', { method:'POST', claims:{sub:uid}, body:{title:'Keep this practice'} });
  assert.equal(result.status,200);
  const id = result.body.meeting.id;
  const path = await statePath(uid);
  assert.ok(docs.has(path+'/practiceLinks/'+id));
  assert.equal(docs.get('/meetings/'+id).fields.ownerUid.stringValue,uid);
  for (let i=0;i<8;i++) {
    const step = await call('/api/account/delete',{method:'POST',claims:{sub:uid}});
    assert.equal(step.status,200);
    if (step.body.done) break;
  }
  assert.ok(docs.has('/meetings/'+id));
  assert.equal(docs.get('/meetings/'+id).fields.ownerUid,undefined);
  assert.ok(deletedUsers.has(uid));
});

test('deletion through practice cleans active tournament and preserves prior results before Auth deletion', async () => {
  const uid='tournament-linked', path=await statePath(uid), event='tournament-1';
  const player=await tournamentMemberId(event,uid), opponent='opponent', other='other', fourth='fourth';
  const c=E.makeCompetition(event,'Cross-app test',{id:player,name:'Player A'},{format:'robin-tournament',elimination:'single',boards:['1','2'],robinWins:2,tournamentWins:2,autoDisqualifyMinutes:5,advancePerRobin:2,preNotice:false});
  for(const id of [player,opponent,other,fourth])E.join(c,{id,name:id===player?'Player A':'Same name'});
  E.closeRegistration(c);E.prepareRobins(c,[4],3,()=>0.999);E.startRobin(c);E.allocate(c);
  const m=c.matches.find(m=>m.state==='called'&&E.sides(m,c.matches).some(s=>s.id===player));
  E.submitResult(c,m.id,player,{a:2,b:1,statsA:55,statsB:40},true);
  const result=structuredClone(m.result);
  const tp='/tournaments/'+event;
  docs.set(tp,doc(tp,encodeFields({...serializedCompetition(c),memberAccountsJson:JSON.stringify({[player]:path,[opponent]:'/sharedAccountStates/other'})})));
  docs.set(path,doc(path,encodeFields({tournamentPushDevicesJson:JSON.stringify([{token:'device',at:100}])})));
  docs.set(path+'/tournamentLinks/'+event,doc(path+'/tournamentLinks/'+event,encodeFields({tournamentId:event})));
  const first=await call('/api/account/delete',{method:'POST',claims:{sub:uid}});
  assert.equal(first.body.stage,'locked');
  assert.equal(docs.get(path).fields.tournamentPushDevicesJson,undefined);
  assert.ok(authUsers.has(uid));
  const second=await call('/api/account/delete',{method:'POST',claims:{sub:uid}});
  assert.equal(second.body.stage,'records');
  assert.ok(authUsers.has(uid));
  const saved=JSON.parse(docs.get(tp).fields.stateJson.stringValue);
  assert.equal(saved.players.find(p=>p.id===player).name,DELETED_NAME);
  assert.equal(saved.players.find(p=>p.id===opponent).name,'Same name');
  assert.ok(saved.players.find(p=>p.id===player).withdrawn);
  assert.ok(!saved.admins.includes(player));assert.equal(saved.ownerId,'');
  assert.equal(memberAccounts(docs.get(tp))[player],undefined);
  assert.ok(memberAccounts(docs.get(tp))[opponent]);
  assert.deepEqual(saved.matches.find(x=>x.id===m.id).result,result);
  assert.ok(saved.matches.filter(x=>x.id!==m.id&&E.sides(x,saved.matches).some(s=>s.id===player)).every(x=>x.result?.forfeit===true));
  assert.ok(!docs.has(path+'/tournamentLinks/'+event));
  const last=await call('/api/account/delete',{method:'POST',claims:{sub:uid}});
  assert.equal(last.body.done,true);assert.ok(deletedUsers.has(uid));
});

test('preview requires an explicit configured mode and test email', async () => {
  const environment = { ...env, DART_PREVIEW_MODE: '1' };
  assert.equal((await call('/api/health', { environment: {...env, DART_PREVIEW_MODE: undefined} })).body.error, 'ENVIRONMENT_NOT_CONFIGURED');
  const health = await call('/api/health', { environment });
  assert.equal(health.body.environment, 'preview');
  assert.equal(health.body.firestoreHttp, 200);
  assert.equal(health.body.authManagementHttp, 200);
  failAuthLookup = true;
  try {
    const denied = await call('/api/health', { environment });
    assert.equal(denied.status, 503);
    assert.equal(denied.body.authManagementHttp, 403);
    assert.equal(denied.body.firestoreHttp, 200);
    assert.equal(JSON.stringify(denied.body).includes('private_key'), false);
  } finally { failAuthLookup = false; }
  assert.equal((await call('/api/account/status', { environment, claims:{sub: 'not-a-test-account'} })).body.error, 'PREVIEW_TEST_ACCOUNT_REQUIRED');
});

test('preview uses isolated meetings and account state; deletion anonymizes only preview', async () => {
  const environment = { ...env, DART_PREVIEW_MODE: '1' };
  const claims = { sub:'preview-owner', email:'tester+dart-preview-1@example.invalid' };
  const productionBefore = new Map([...docs].filter(([path]) => /^\/(meetings|sharedAccountStates|tournaments)\//.test(path)).map(([p,d])=>[p,structuredClone(d)]));
  assert.deepEqual((await call('/api/meetings',{environment,claims})).body.meetings,[]);
  assert.equal((await call('/api'+base+'/participants',{environment,claims})).body.error,'MEETING_NOT_FOUND');
  const created = await call('/api/meetings',{environment,claims,method:'POST',body:{title:'Preview test'}});
  assert.equal(created.status,200);
  const mid=created.body.meeting.id;
  const pp='/previewPracticeMeetings/'+mid;
  assert.ok(docs.has(pp));
  const joined=await call('/api/meetings/'+mid+'/participants',{environment,claims,method:'POST',body:{self:true},code:created.body.participantCode});
  assert.equal(joined.status,201);
  const pid=joined.body.participant.id;
  const match=pp+'/matches/preview-match';
  docs.set(match, doc(match, encodeFields({playerAId:pid,playerAName:'Player A',playerBId:'guest',playerBName:'Guest',aLegWins:2,bLegWins:0,completed:true,leg1PlayerStatsJson:JSON.stringify({[pid]:80}),leg2PlayerStatsJson:JSON.stringify({[pid]:3})})));
  const sp=(await statePath(claims.sub)).replace('/sharedAccountStates/','/previewPracticeAccountStates/');
  assert.ok(docs.has(sp));
  const event='preview-linked-event', player=await tournamentMemberId(event,claims.sub);
  const c=E.makeCompetition(event,'Preview event',{id:player,name:'Player A'},{format:'tournament-only',elimination:'single',boards:['1'],robinWins:2,tournamentWins:2,autoDisqualifyMinutes:5,advancePerRobin:1,preNotice:false});
  E.join(c,{id:player,name:'Player A'});E.join(c,{id:'other',name:'Guest'});
  E.closeRegistration(c);E.prepareTournament(c,()=>0.999);E.startTournament(c,c.tournamentEntrants);E.allocate(c);
  const tp='/previewTournaments/'+event, link=sp+'/tournamentLinks/'+event;
  docs.set(tp,doc(tp,encodeFields(serializedCompetition(c))));
  docs.set(link,doc(link,encodeFields({tournamentId:event})));
  let done=false;
  for(let i=0;i<12;i++){
    const step=await call('/api/account/delete',{environment,claims,method:'POST'});
    assert.equal(step.status,200,JSON.stringify(step.body));
    if(step.body.done){done=true;break;}
  }
  assert.ok(done);
  assert.equal(docs.get(pp+'/participants/'+pid).fields.name.stringValue,DELETED_NAME);
  assert.equal(docs.get(match).fields.playerAName.stringValue,DELETED_NAME);
  assert.equal(docs.get(match).fields.aLegWins.integerValue,'2');
  assert.ok(deletedUsers.has(claims.sub));
  const redacted=JSON.parse(docs.get(tp).fields.stateJson.stringValue);
  assert.equal(redacted.players.find(p=>p.id===player).name,DELETED_NAME);
  assert.equal(redacted.champion,'other');
  assert.equal(redacted.matches[0].result.forfeit,true);
  assert.ok(!docs.has(link));
  // Re-registration with exactly the same email but a new Auth UID must see
  // the anonymized record without becoming its owner; a new join is separate.
  const freshClaims = { ...claims, sub:'preview-owner-new-registration' };
  const participantRoute = '/api/meetings/'+mid+'/participants';
  const matchRoute = '/api/meetings/'+mid+'/matches';
  const readAsNew = { environment, claims:freshClaims, code:created.body.participantCode };
  const oldList = await call(participantRoute,readAsNew);
  assert.equal(oldList.status,200);
  assert.deepEqual(oldList.body.participants.find(p=>p.id===pid),
    {id:pid,name:DELETED_NAME,isSelf:false,accountDeleted:true});
  const history = await call(matchRoute,readAsNew);
  assert.equal(history.status,200);
  const previousMatch = history.body.matches.find(m=>m.id==='preview-match');
  assert.equal(previousMatch.playerAName,DELETED_NAME);
  assert.equal(Number(previousMatch.aLegWins),2);
  assert.equal(Number(previousMatch.bLegWins),0);
  assert.equal(previousMatch.completed,true);
  assert.deepEqual(JSON.parse(previousMatch.leg1PlayerStatsJson),{[pid]:80});
  assert.deepEqual(JSON.parse(previousMatch.leg2PlayerStatsJson),{[pid]:3});
  const newJoin = await call(participantRoute,{...readAsNew,method:'POST',body:{self:true}});
  assert.equal(newJoin.status,201);
  assert.equal(newJoin.body.participant.isSelf,true);
  assert.notEqual(newJoin.body.participant.id,pid);
  const newList = await call(participantRoute,readAsNew);
  assert.equal(newList.body.participants.find(p=>p.id===pid).isSelf,false);
  assert.equal(newList.body.participants.find(p=>p.id===newJoin.body.participant.id).isSelf,true);
  const forbiddenEdit = await call(matchRoute+'/preview-match/individual-record',
    {...readAsNew,method:'PATCH',body:{playerRecords:{[pid]:{stats:{'1':99}}}}});
  assert.equal(forbiddenEdit.status,403);
  assert.deepEqual((await call(matchRoute,readAsNew)).body.matches.find(m=>m.id==='preview-match'),previousMatch);
  assert.deepEqual(new Map([...docs].filter(([path])=>/^\/(meetings|sharedAccountStates|tournaments)\//.test(path))),productionBefore);
});

test('preview refuses an account linked to production even with a test email', async () => {
  const claims={sub:'preview-production-linked',email:'tester+dart-preview-2@example.invalid'};
  const path=await statePath(claims.sub);
  docs.set(path,doc(path,encodeFields({lastPracticeLinkAt:'existing'})));
  const saved=structuredClone(docs.get(path));
  const environment={...env,DART_PREVIEW_MODE:'1'};
  const result=await call('/api/account/delete',{environment,claims,method:'POST'});
  assert.equal(result.status,403);
  assert.equal(result.body.error,'PREVIEW_PRODUCTION_ACCOUNT');
  assert.ok(authUsers.has(claims.sub));
  assert.deepEqual(docs.get(path),saved);
});

test('reserved preview account cannot access production records or make a production link',async()=>{
 const claims={sub:'reserved-test-account',email:'tester+dart-preview-99@example.invalid'};
 assert.equal((await call('/api/account/status',{claims})).body.error,'PREVIEW_TEST_ONLY');
 assert.equal((await call('/api/meetings',{claims,method:'POST',body:{title:'Not allowed'}})).status,403);
 assert.equal(docs.has(await statePath(claims.sub)),false);
});
