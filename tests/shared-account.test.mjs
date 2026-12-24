import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import worker from '../src/worker.ts';

const projectId = 'dart-01-8cea6';
const meetingId = 'meeting-1';
const participantCode = 'ABC123';
const adminCode = 'ADMIN123';
const prefix = `/v1/projects/${projectId}/databases/(default)/documents`;
const base = `/meetings/${meetingId}`;
const docs = new Map();
const originalFetch = globalThis.fetch;
let keyPair, publicJwk, env;
const b64 = bytes => Buffer.from(bytes).toString('base64url');
const hash = async str => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))).toString('hex');
const idFor = async uid => 'member-' + await hash(JSON.stringify([meetingId, uid]));
const encodeFields = values => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { booleanValue: v } : { integerValue: String(v) }]));
function doc(path, fields) { return { name: `projects/${projectId}/databases/(default)/documents${path}`, fields }; }
function response(value, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } }); }

async function jwt(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: 'RS256', kid: 'test-key' }));
  const payload = b64(JSON.stringify({ aud: projectId, iss: `https://securetoken.google.com/${projectId}`, sub: 'person-1', exp: now + 3600, iat: now, auth_time: now - 5, name: 'Player A', email: 'test@example.invalid', email_verified: true, firebase: { sign_in_provider: 'password' }, ...claims }));
  const data = `${header}.${payload}`;
  return `${data}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, new TextEncoder().encode(data)))}`;
}

async function call(path, { token, claims, method = 'GET', body, admin = false } = {}) {
  const headers = new Headers({ 'Content-Type': 'application/json', [admin ? 'X-Admin-Code' : 'X-Participant-Code']: admin ? adminCode : participantCode });
  if (token !== null) headers.set('Authorization', `Bearer ${token || await jwt(claims)}`);
  const result = await worker.fetch(new Request(`https://test.invalid${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }), env);
  return { status: result.status, body: await result.json() };
}

before(async () => {
  keyPair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign','verify']);
  publicJwk = { ...await crypto.subtle.exportKey('jwk', keyPair.publicKey), kid: 'test-key' };
  const pem = Buffer.from(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey)).toString('base64');
  env = {
    GOOGLE_SERVICE_ACCOUNT_JSON_V2: { get: async () => JSON.stringify({ client_email: 'test@example.invalid', private_key: `-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----` }) },
    DART_MASTER_KEY: { get: async () => 'test' },
    ASSETS: { fetch: async () => response({}, 404) },
  };
  docs.set(base, doc(base, encodeFields({ title: 'test', participantCodeHash: await hash(participantCode), adminCodeHash: await hash(adminCode), tournamentStatus: 'open' })));
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'www.googleapis.com') return response({ keys: [publicJwk] });
    if (url.hostname === 'oauth2.googleapis.com') return response({ access_token: 'fake-token' });
    assert.equal(url.hostname, 'firestore.googleapis.com');
    assert.ok(url.pathname.startsWith(prefix));
    const path = url.pathname.slice(prefix.length);
    const method = init.method || 'GET';
    if (method === 'GET' && docs.has(path)) return response(docs.get(path));
    if (method === 'GET' && path.endsWith('/participants')) {
      return response({ documents: [...docs.entries()].filter(([p]) => p.startsWith(path + '/') && !p.slice(path.length+1).includes('/')).map(([,d]) => d) });
    }
    if (method === 'POST' && path.endsWith('/participants')) {
      const target = path + '/' + url.searchParams.get('documentId');
      if (docs.has(target)) return response({}, 409);
      const data = doc(target, JSON.parse(init.body).fields);
      docs.set(target, data);
      return response(data, 200);
    }
    if (method === 'PATCH' && docs.has(path)) {
      const data = doc(path, { ...docs.get(path).fields, ...JSON.parse(init.body).fields });
      docs.set(path, data);
      return response(data);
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
