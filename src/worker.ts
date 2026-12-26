import { accountState, create, deleteAccountStep, linkedParticipantId, patch, practiceLinkWrites, statePath, withdrawPractice, revokeAllSessions } from './accountLifecycle.ts';
import type { Store, StoredDocument, Write } from './accountLifecycle.ts';

interface Env {
  GOOGLE_SERVICE_ACCOUNT_JSON_V2: { get(): Promise<string> };
  DART_MASTER_KEY: { get(): Promise<string> };
  ASSETS: { fetch(request: Request): Promise<Response> };
  DART_PREVIEW_MODE?: string;
}

const PROJECT_ID = 'dart-01-8cea6';

type FirestoreDocument = StoredDocument;
type GoogleAccess = { value: string; preview: boolean };

function previewPath(path: string, preview: boolean): string {
  if (!preview) return path;
  const mapped = path.replace(/^\/meetings(?=\/|\?|$)/, '/previewPracticeMeetings')
    .replace(/^\/tournaments(?=\/|\?|$)/, '/previewTournaments')
    .replace(/^\/sharedAccountStates(?=\/|\?|$)/, '/previewPracticeAccountStates');
  if (mapped === path) throw new Error('PREVIEW_PATH_NOT_ALLOWED');
  return mapped;
}

function mapDocumentName(name: string, preview: boolean): string {
  if (!preview) return name;
  const prefix = 'projects/' + PROJECT_ID + '/databases/(default)/documents';
  if (!name.startsWith(prefix + '/')) throw new Error('PREVIEW_PATH_NOT_ALLOWED');
  return prefix + previewPath(name.slice(prefix.length), true);
}

function normalizePreviewDocument(doc: StoredDocument, preview: boolean): StoredDocument {
  if (!preview || !doc.name) return doc;
  return { ...doc, name: doc.name
    .replace('/documents/previewPracticeMeetings/', '/documents/meetings/')
    .replace('/documents/previewTournaments/', '/documents/tournaments/')
    .replace('/documents/previewPracticeAccountStates/', '/documents/sharedAccountStates/') };
}

function previewEmail(email: unknown): boolean {
  return typeof email === 'string' && /\+dart-preview-[0-9]+@[^@]+$/i.test(email);
}


function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

const accessTokenCache = new WeakMap<Env, { token: string; expiration: number }>();
async function getGoogleAccessToken(env: Env): Promise<GoogleAccess> {
  if (env.DART_PREVIEW_MODE !== '0' && env.DART_PREVIEW_MODE !== '1') throw new Error('ENVIRONMENT_NOT_CONFIGURED');
  const preview = env.DART_PREVIEW_MODE === '1';
  const cached = accessTokenCache.get(env);
  if (cached && cached.expiration > Date.now() + 60_000) return { value: cached.token, preview };
  const raw = await env.GOOGLE_SERVICE_ACCOUNT_JSON_V2.get();
  const serviceAccount = JSON.parse(raw) as {
    client_email: string;
    private_key: string;
  };
  const now = Math.floor(Date.now() / 1000);

  const header = bytesToBase64Url(new TextEncoder().encode(
    JSON.stringify({ alg: 'RS256', typ: 'JWT' })
  ));
  const claim = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  })));

  const unsigned = `${header}.${claim}`;
  const pem = serviceAccount.private_key
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s/g, '');

  const keyBytes = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'pkcs8',
    toArrayBuffer(keyBytes),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    toArrayBuffer(new TextEncoder().encode(unsigned))
  );

  const assertion = `${unsigned}.${bytesToBase64Url(new Uint8Array(signature))}`;

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!response.ok) throw new Error('GOOGLE_AUTH_FAILED');
  const received = await response.json() as { access_token: string; expires_in?: number };
  if (!received.access_token) throw new Error('GOOGLE_AUTH_FAILED');
  accessTokenCache.set(env, { token: received.access_token, expiration: Date.now() + (received.expires_in || 3600) * 1000 });
  return { value: received.access_token, preview };
}

async function firestoreRequest(
  token: GoogleAccess,
  path: string,
  options: RequestInit = {}
): Promise<Response> {
  if (token.preview) {
    if (path === ':runQuery') {
      const body = JSON.parse(String(options.body));
      if (body.structuredQuery?.from?.length !== 1 || body.structuredQuery.from[0].collectionId !== 'meetings') throw new Error('PREVIEW_QUERY_NOT_ALLOWED');
      body.structuredQuery.from[0].collectionId = 'previewPracticeMeetings';
      options = { ...options, body: JSON.stringify(body) };
    } else if (path === ':commit') {
      const body = JSON.parse(String(options.body)) as { writes: Array<{ update?: { name: string }; delete?: string }> };
      for (const write of body.writes) {
        if (write.update) write.update.name = mapDocumentName(write.update.name, true);
        else if (write.delete) write.delete = mapDocumentName(write.delete, true);
        else throw new Error('PREVIEW_WRITE_NOT_ALLOWED');
      }
      options = { ...options, body: JSON.stringify(body) };
    } else path = previewPath(path, true);
  }
  return fetch(
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents${path}`,
    {
      ...options,
      headers: {
        Authorization: `Bearer ${token.value}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    }
  );
}

type VerifiedAccount = { uid: string; displayName: string; authTime: number; email: string };

async function verifyFirebaseToken(token: string): Promise<VerifiedAccount | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const decode = (part: string) =>
      JSON.parse(new TextDecoder().decode(base64UrlToBytes(part)));

    const header = decode(parts[0]) as { kid: string; alg: string };
    const payload = decode(parts[1]) as {
      sub: string;
      aud: string;
      iss: string;
      exp: number;
      iat: number;
      auth_time: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
      firebase?: { sign_in_provider?: string };
    };

    const now = Date.now() / 1000;

    if (
      header.alg !== 'RS256' ||
      payload.aud !== PROJECT_ID ||
      payload.iss !== `https://securetoken.google.com/${PROJECT_ID}` ||
      typeof payload.sub !== 'string' ||
      !payload.sub || payload.sub.length > 128 ||
      payload.sub !== payload.sub.trim() ||
      !Number.isFinite(payload.exp) || payload.exp <= now ||
      !Number.isFinite(payload.iat) || payload.iat > now + 60 ||
      !Number.isFinite(payload.auth_time) || payload.auth_time > now + 60 ||
      typeof payload.email !== 'string' || !payload.email ||
      payload.email_verified !== true ||
      payload.firebase?.sign_in_provider !== 'password' ||
      typeof payload.name !== 'string' || !payload.name.trim() ||
      payload.name.trim().length > 20
    ) return null;

    const keysResponse = await fetch(
      'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
    );
    if (!keysResponse.ok) return null;

    const keys = await keysResponse.json() as {
      keys: Array<JsonWebKey & { kid: string }>;
    };
    const jwk = keys.keys.find(item => item.kid === header.kid);
    if (!jwk) return null;

    const publicKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      toArrayBuffer(base64UrlToBytes(parts[2])),
      toArrayBuffer(new TextEncoder().encode(`${parts[0]}.${parts[1]}`))
    );

    return valid ? { uid: payload.sub, displayName: payload.name.trim(), authTime: payload.auth_time, email: payload.email } : null;
  } catch {
    return null;
  }
}

type RequestAccount = { account: VerifiedAccount; token: GoogleAccess; store: Store; path: string; state: StoredDocument | null };
const requestAccounts = new WeakMap<Request, RequestAccount>();

async function readDocument(token: GoogleAccess, path: string): Promise<StoredDocument | null> {
  const response = await firestoreRequest(token, path);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('DOCUMENT_READ_FAILED');
  return normalizePreviewDocument(await response.json() as StoredDocument, token.preview);
}

async function collectionPage(token: GoogleAccess, path: string, pageSize: number, pageToken?: string) {
  const params = new URLSearchParams({ pageSize: String(pageSize), orderBy: '__name__' });
  if (pageToken) params.set('pageToken', pageToken);
  const response = await firestoreRequest(token, `${path}?${params}`);
  if (!response.ok) {
    if (pageToken && response.status === 400) throw new Error('INVALID_PAGE_TOKEN');
    throw new Error('COLLECTION_LIST_FAILED');
  }
  const result = await response.json() as { documents?: StoredDocument[]; nextPageToken?: string };
  return { documents: (result.documents || []).map(doc => normalizePreviewDocument(doc, token.preview)), nextPageToken: result.nextPageToken };
}

async function commitWrites(token: GoogleAccess, writes: Write[]): Promise<boolean> {
  const response = await firestoreRequest(token, ':commit', { method: 'POST', body: JSON.stringify({ writes }) });
  if (response.ok) return true;
  const result = await response.json().catch(() => ({})) as { error?: { status?: string } };
  if ([409,412].includes(response.status) || ['ABORTED','FAILED_PRECONDITION','ALREADY_EXISTS','NOT_FOUND'].includes(result.error?.status || '')) return false;
  throw new Error('DATABASE_WRITE_FAILED');
}

function makeStore(token: GoogleAccess): Store {
  return {
    get: path => readDocument(token, path),
    page: (path, size, cursor) => collectionPage(token, path, size, cursor),
    commit: writes => commitWrites(token, writes),
    auth: (action, body) => fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:${action}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  };
}

async function authorizeRequest(request: Request, env: Env): Promise<RequestAccount | null> {
  const authorization = request.headers.get('Authorization') || '';
  if (!authorization.startsWith('Bearer ')) return null;
  const account = await verifyFirebaseToken(authorization.slice(7));
  if (!account) return null;
  if (env.DART_PREVIEW_MODE === '1' && !previewEmail(account.email)) throw new Error('PREVIEW_TEST_ACCOUNT_REQUIRED');
  if (env.DART_PREVIEW_MODE === '0' && previewEmail(account.email)) throw new Error('PREVIEW_TEST_ONLY');
  const token = await getGoogleAccessToken(env);
  const store = makeStore(token);
  // Checking the current Firebase account on every protected request also
  // rejects JWTs issued before password changes, revocation or account deletion.
  const result = await store.auth('lookup', { localId: [account.uid] });
  if (!result.ok) throw new Error('AUTH_MANAGEMENT_UNAVAILABLE');
  const { users } = await result.json() as { users?: Array<{ localId?: string; disabled?: boolean; email?: string; emailVerified?: boolean; displayName?: string; validSince?: string }> };
  const user = users?.find(user => user.localId === account.uid);
  const since = Number(user?.validSince || 0);
  // Equality is rejected too, covering sessions authenticated in the same
  // second as revocation. A fresh login the following second is accepted.
  if (!user || user.disabled || user.emailVerified !== true || !Number.isFinite(since) || (since > 0 && account.authTime <= since)) return null;
  if (token.preview && (!previewEmail(user.email) || user.email?.toLowerCase() !== account.email.toLowerCase())) throw new Error('PREVIEW_TEST_ACCOUNT_REQUIRED');
  if (!token.preview && previewEmail(user.email)) throw new Error('PREVIEW_TEST_ONLY');
  const name = String(user.displayName || '').trim();
  if (!name || name.length > 20) return null;
  account.displayName = name;
  const path = await statePath(account.uid);
  if (token.preview && await readDocument({ ...token, preview: false }, path)) throw new Error('PREVIEW_PRODUCTION_ACCOUNT');
  const state = await store.get(path);
  return { account, token, store, path, state };
}
async function authenticatedAccount(request: Request): Promise<VerifiedAccount | null> {
  return requestAccounts.get(request)?.account || null;
}
async function authenticatedUid(request: Request): Promise<string | null> {
  return (await authenticatedAccount(request))?.uid || null;
}
function context(request: Request): RequestAccount {
  const value = requestAccounts.get(request);
  if (!value) throw new Error('UNAUTHORIZED');
  return value;
}

async function handleAccount(request: Request, path: string): Promise<Response> {
  const ctx = context(request);
  const { account, store, state } = ctx;
  if (path === '/api/account/status' && request.method === 'GET') return json({ state: accountState(state), displayName: account.displayName });
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  if (path === '/api/account/logout-all') {
    const result = await revokeAllSessions(store, ctx.path, state, account.uid);
    if (result !== 'ok') return json({ error: result }, result === 'RETRY_OPERATION' ? 409 : 503);
    return json({ loggedOutAll: true });
  }
  if (path === '/api/account/withdraw' || path === '/api/account/delete') {
    if (Date.now() / 1000 - account.authTime > 300) return json({ error: 'RECENT_LOGIN_REQUIRED' }, 403);
    if (path === '/api/account/withdraw') {
      if (accountState(state) === 'deleting') return json({ error: 'ACCOUNT_DELETING' }, 409);
      const saved = await withdrawPractice(store, ctx.path, state);
      return saved ? json({ state: 'withdrawn' }) : json({ error: 'RETRY_OPERATION' }, 409);
    }
    // Auth is shared across preview and production: a preview must never delete
    // a UID which has a production account state or linked records.
    if (ctx.token.preview) {
      const production = { ...ctx.token, preview: false };
      const productionState = await readDocument(production, ctx.path);
      if (productionState) return json({ error: 'PREVIEW_PRODUCTION_ACCOUNT' }, 403);
    }
    return json(await deleteAccountStep(store, ctx.path, state, account.uid));
  }
  return json({ error: 'NOT_FOUND' }, 404);
}

async function memberId(meetingId: string, uid: string): Promise<string> {
  return linkedParticipantId(meetingId, uid);
}

async function hashValue(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

function makeCode(length: number): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(
    crypto.getRandomValues(new Uint8Array(length)),
    byte => chars[byte % chars.length]
  ).join('');
}

function fields(data: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string') {
      result[key] = { stringValue: value };
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = Number.isInteger(value)
        ? { integerValue: String(value) }
        : { doubleValue: value };
    } else if (typeof value === 'boolean') {
      result[key] = { booleanValue: value };
    }
  }

  return result;
}

function readFields(document: FirestoreDocument): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(document.fields || {})) {
    result[key] =
      value.stringValue ??
      value.integerValue ??
      value.doubleValue ??
      value.booleanValue ??
      null;
  }

  return result;
}

function documentId(document: { name?: string }): string {
  return document.name?.split('/').pop() || '';
}

async function getMeeting(
  token: GoogleAccess,
  meetingId: string
): Promise<Record<string, unknown> | null> {
  const response = await firestoreRequest(
    token,
    `/meetings/${encodeURIComponent(meetingId)}`
  );

  if (response.status === 404) return null;
  if (!response.ok) throw new Error('MEETING_READ_FAILED');

  const document = await response.json() as FirestoreDocument;
  return { ...readFields(document), _document: document };
}

async function listCollection(token: GoogleAccess, path: string): Promise<FirestoreDocument[]> {
  const docs: FirestoreDocument[] = [];
  let cursor: string | undefined;
  do {
    const page = await collectionPage(token, path, 100, cursor);
    docs.push(...page.documents);
    cursor = page.nextPageToken;
  } while (cursor);
  return docs;
}

function meetingVersion(meeting: Record<string, unknown>): StoredDocument {
  return meeting._document as StoredDocument;
}

function touchMeeting(meetingId: string, meeting: Record<string, unknown>) {
  return patch('/meetings/' + meetingId, { activityVersion: crypto.randomUUID() }, meetingVersion(meeting));
}

async function verifyParticipantCode(
  meeting: Record<string, unknown>,
  code: string
): Promise<boolean> {
  return !!code &&
    await hashValue(code) === meeting.participantCodeHash;
}

async function verifyAdminCode(
  meeting: Record<string, unknown>,
  code: string
): Promise<boolean> {
  return !!code &&
    await hashValue(code) === meeting.adminCodeHash;
}

async function verifyMeetingAccess(
  request: Request,
  meeting: Record<string, unknown>
): Promise<'participant' | 'admin' | null> {
  const adminCode = request.headers.get('X-Admin-Code') || '';
  const participantCode = request.headers.get('X-Participant-Code') || '';

  if (await verifyAdminCode(meeting, adminCode)) return 'admin';
  if (await verifyParticipantCode(meeting, participantCode)) return 'participant';

  return null;
}

const MATCH_AWARDS = new Set(['LOW TON', 'HIGT TON', 'HIGH OUT', 'HAT TRICK', '3 IN A BED', 'TON 80', '3 IN THE BLACK', 'WHIT HORSE']);

async function handleMeetings(request: Request, env: Env): Promise<Response> {
  const uid = await authenticatedUid(request);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);

  const token = context(request).token;

  if (request.method === 'GET') {
    // 作成者で絞り込まず、すべての練習会を一覧に表示する
    const response = await firestoreRequest(token, ':runQuery', {
      method: 'POST',
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'meetings' }],
        },
      }),
    });

    if (!response.ok) return json({ error: 'MEETING_LIST_FAILED' }, 500);

    const rows = await response.json() as Array<{
      document?: FirestoreDocument;
    }>;

    const meetings = rows.filter(row => row.document).map(row => {
      const doc = row.document!;
      const data = readFields(doc);
      return {
        id: documentId(doc),
        title: data.title,
        createdAt: data.createdAt,
        selectedAwardsJson: data.selectedAwardsJson || '[]',
      };
    }).sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt))
    );

    return json({ meetings });
  }

  if (request.method === 'POST') {
    const body = await request.json() as { title?: string; selectedAwards?: string[] };
    const title = body.title?.trim();

    if (!title || title.length > 80) {
      return json({ error: 'INVALID_TITLE' }, 400);
    }

    const selectedAwards = body.selectedAwards || [];
    if (!Array.isArray(selectedAwards) || selectedAwards.some(award => !MATCH_AWARDS.has(award)) || new Set(selectedAwards).size !== selectedAwards.length) {
      return json({ error: 'INVALID_SELECTED_AWARDS' }, 400);
    }

    const id = crypto.randomUUID();
    const participantCode = makeCode(6);
    const adminCode = makeCode(8);

    const ctx = context(request);
    const saved = await commitWrites(token, [
      ...practiceLinkWrites(ctx.path, ctx.state, id),
      create('/meetings/' + id, {
        title, ownerUid: uid, createdAt: new Date().toISOString(),
        participantCodeHash: await hashValue(participantCode),
        adminCodeHash: await hashValue(adminCode),
        participantCount: 0, selectedAwardsJson: JSON.stringify(selectedAwards),
      }),
    ]);
    if (!saved) return json({ error: 'RETRY_OPERATION' }, 409);

    return json({
      meeting: {
        id,
        title,
        createdAt: new Date().toLocaleDateString('ja-JP'),
        selectedAwardsJson: JSON.stringify(selectedAwards),
      },
      participantCode,
      adminCode,
    });
  }

  return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
}

async function handleParticipants(
  request: Request,
  env: Env,
  meetingId: string
): Promise<Response> {
  const account = await authenticatedAccount(request);
  if (!account) return json({ error: 'UNAUTHORIZED' }, 401);

  const token = context(request).token;
  const meeting = await getMeeting(token, meetingId);
  if (!meeting) return json({ error: 'MEETING_NOT_FOUND' }, 404);

  const access = await verifyMeetingAccess(request, meeting);
  if (!access) return json({ error: 'INVALID_PARTICIPANT_CODE' }, 403);

  const path = `/meetings/${encodeURIComponent(meetingId)}/participants`;

  if (request.method === 'GET') {
    const documents = await listCollection(token, path);
    return json({
      participants: documents.map(doc => {
        const data = readFields(doc);
        return { id: documentId(doc), name: data.name, isSelf: data.accountUid === account.uid, accountDeleted: data.accountDeleted === true };
      }),
    });
  }

  if (request.method === 'POST') {
    if (meeting.tournamentStatus && meeting.tournamentStatus !== 'open') return json({ error: 'TOURNAMENT_CLOSED' }, 409);
    const body = await request.json() as { name?: string; self?: boolean; guest?: boolean };
    const self = body.self === true && body.guest !== true;
    if (!self && (body.guest !== true || access !== 'admin')) {
      return json({ error: 'SELF_REGISTRATION_REQUIRED' }, 403);
    }
    // Never accept a client-provided name or UID for a linked participant.
    const name = self ? account.displayName : typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 20) return json({ error: 'INVALID_PARTICIPANT_NAME' }, 400);

    const id = self ? await memberId(meetingId, account.uid) : crypto.randomUUID();
    const existing = await listCollection(token, path);
    if (self) {
      const registered = existing.find(doc => readFields(doc).accountUid === account.uid);
      if (registered) return json({ participant: { id: documentId(registered), name: readFields(registered).name, isSelf: true } });
    }
    if (existing.filter(doc => readFields(doc).accountDeleted !== true).length >= 16) return json({ error: 'PARTICIPANT_LIMIT_REACHED' }, 400);
    if (!self && existing.some(doc => String(readFields(doc).name).toLowerCase() === name.toLowerCase())) {
      return json({ error: 'DUPLICATE_PARTICIPANT' }, 409);
    }

    const data = { name, createdAt: new Date().toISOString(), ...(self ? { accountUid: account.uid } : {}) };
    const ctx = context(request);
    const writes = [
      touchMeeting(meetingId, meeting),
      create(path + '/' + id, data),
      ...(self ? practiceLinkWrites(ctx.path, ctx.state, meetingId) : []),
    ];
    const saved = await commitWrites(token, writes);
    if (!saved) {
      if (self) {
        const prior = await readDocument(token, path + '/' + id);
        if (prior) {
          const registered = readFields(prior);
          if (registered.accountUid === account.uid) return json({ participant: { id, name: registered.name, isSelf: true } });
        }
      }
      return json({ error: 'RETRY_OPERATION' }, 409);
    }
    return json({ participant: { id, name, isSelf: self } }, 201);
  }

  return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
}

async function handleAdminCheck(
  request: Request,
  env: Env,
  meetingId: string
): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  }

  const uid = await authenticatedUid(request);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);

  const token = context(request).token;
  const meeting = await getMeeting(token, meetingId);
  if (!meeting) return json({ error: 'MEETING_NOT_FOUND' }, 404);

  const body = await request.json() as { adminCode?: string };

  if (!await verifyAdminCode(meeting, body.adminCode || '')) {
    return json({ error: 'INVALID_ADMIN_CODE' }, 403);
  }

  return json({ authorized: true });
}


const MATCH_GAMES = new Set(['501', '701', 'Cricket', 'Count Up']);

function safeObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function statToContinuousIndex(value: number, game: '01' | 'Cricket'): number {
  const anchors = game === '01'
    ? [0, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 102, 109, 116, 123, 130]
    : [0, 1.30, 1.50, 1.70, 1.90, 2.10, 2.30, 2.50, 2.70, 2.90, 3.10, 3.30, 3.50, 3.75, 4.00, 4.25, 4.50, 4.75];
  if (!Number.isFinite(value) || value <= 0) return 1;
  if (value >= anchors[anchors.length - 1]) return 18;
  for (let i = 1; i < anchors.length; i++) {
    if (value <= anchors[i]) {
      const ratio = (value - anchors[i - 1]) / (anchors[i] - anchors[i - 1]);
      return i + ratio;
    }
  }
  return 18;
}

function tournamentPlayerRows(participantDocs: FirestoreDocument[], matchDocs: FirestoreDocument[]) {
  const participants = participantDocs.map(doc => ({ id: documentId(doc), ...readFields(doc) } as Record<string, unknown> & { id: string }));
  const completed = matchDocs.map(doc => ({ id: documentId(doc), ...readFields(doc) } as Record<string, unknown> & { id: string }))
    .filter(match => match.completed === true || match.completed === 'true');
  return participants.map(player => {
    let legsWon = 0;
    let legsLost = 0;
    const oneZeroOne: number[] = [];
    const cricket: number[] = [];
    for (const match of completed) {
      const teamA: string[] = match.matchType === 'doubles'
        ? (() => { try { return JSON.parse(String(match.teamAIdsJson || '[]')); } catch { return []; } })()
        : [String(match.playerAId || '')];
      const teamB: string[] = match.matchType === 'doubles'
        ? (() => { try { return JSON.parse(String(match.teamBIdsJson || '[]')); } catch { return []; } })()
        : [String(match.playerBId || '')];
      const isA = teamA.includes(String(player.id));
      const isB = teamB.includes(String(player.id));
      if (!isA && !isB) continue;
      legsWon += Number(isA ? match.aLegWins : match.bLegWins) || 0;
      legsLost += Number(isA ? match.bLegWins : match.aLegWins) || 0;
      for (let n = 1; n <= 3; n++) {
        const winner = String(match[`leg${n}WinnerId`] || '');
        if (!winner) continue;
        const game = String(match[`leg${n}Game`] || '');
        if (game !== '501' && game !== '701' && game !== 'Cricket') continue;
        const stats = safeObject(match[`leg${n}PlayerStatsJson`]);
        let raw: unknown = stats[String(player.id)];
        if ((raw === undefined || raw === null || raw === '') && match.matchType !== 'doubles') {
          raw = isA ? match[`leg${n}AStat`] : match[`leg${n}BStat`];
        }
        const stat = raw === undefined || raw === null || raw === '' ? 0 : Number(raw);
        const value = Number.isFinite(stat) && stat >= 0 ? stat : 0;
        if (game === '501' || game === '701') oneZeroOne.push(value);
        if (game === 'Cricket') cricket.push(value);
      }
    }
    const legTotal = legsWon + legsLost;
    const avg01 = oneZeroOne.length ? oneZeroOne.reduce((a, b) => a + b, 0) / oneZeroOne.length : null;
    const avgCricket = cricket.length ? cricket.reduce((a, b) => a + b, 0) / cricket.length : null;
    const converted: number[] = [];
    if (avg01 !== null) converted.push(statToContinuousIndex(avg01, '01'));
    if (avgCricket !== null) converted.push(statToContinuousIndex(avgCricket, 'Cricket'));
    const statScore = converted.length ? converted.reduce((a, b) => a + b, 0) / converted.length : 1;
    return {
      id: String(player.id),
      name: String(player.name || ''),
      legsWon,
      legsLost,
      legTotal,
      legRate: legTotal ? legsWon / legTotal : 0,
      avg01,
      avgCricket,
      statScore,
    };
  });
}

function compareBase(a: { legsWon: number; legTotal: number }, b: { legsWon: number; legTotal: number }): number {
  const aDenominator = a.legTotal || 1;
  const bDenominator = b.legTotal || 1;
  const leftProduct = a.legsWon * bDenominator;
  const rightProduct = b.legsWon * aDenominator;
  if (leftProduct !== rightProduct) return rightProduct - leftProduct;
  return b.legsWon - a.legsWon;
}

async function handleMatches(
  request: Request,
  env: Env,
  meetingId: string,
  matchId = ''
): Promise<Response> {
  const uid = await authenticatedUid(request);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);

  const token = context(request).token;
  const meeting = await getMeeting(token, meetingId);
  if (!meeting) return json({ error: 'MEETING_NOT_FOUND' }, 404);

  const access = await verifyMeetingAccess(request, meeting);
  if (!access) return json({ error: 'INVALID_MEETING_CODE' }, 403);

  const path = `/meetings/${encodeURIComponent(meetingId)}/matches`;

  if (request.method === 'GET') {
    const documents = await listCollection(token, path);
    const matches: Array<Record<string, unknown> & { id: string }> =
      documents.map(doc => ({ id: documentId(doc), ...readFields(doc) }));
    matches.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    return json({
      matches,
      tournamentStatus: String(meeting.tournamentStatus || 'open'),
      tieGroupsJson: String(meeting.tieGroupsJson || '[]'),
      tournamentNotice: String(meeting.tournamentNotice || ''),
      finalRankingJson: String(meeting.finalRankingJson || '[]'),
    });
  }

  if (request.method === 'POST') {
    if (meeting.tournamentStatus && meeting.tournamentStatus !== 'open') return json({ error: 'TOURNAMENT_CLOSED' }, 409);
    const body = await request.json() as {
      matchType?: 'singles' | 'doubles';
      playerAId?: string; playerBId?: string;
      teamAIds?: string[]; teamBIds?: string[];
      boardNumber?: number | null; handicap?: boolean;
      legs?: Array<{
        gameType?: string; winnerId?: string | null;
        playerAStat?: number | null; playerBStat?: number | null;
        playerStats?: Record<string, number | null>;
        playerAwards?: Record<string, Record<string, number>>;
      }>;
    };
    const matchType = body.matchType === 'doubles' ? 'doubles' : 'singles';
    const teamAIds = matchType === 'doubles' ? (body.teamAIds || []) : [body.playerAId || ''];
    const teamBIds = matchType === 'doubles' ? (body.teamBIds || []) : [body.playerBId || ''];
    const allIds = [...teamAIds, ...teamBIds];
    if (teamAIds.length !== (matchType === 'doubles' ? 2 : 1) ||
        teamBIds.length !== (matchType === 'doubles' ? 2 : 1) ||
        allIds.some(id => !id) || new Set(allIds).size !== allIds.length) {
      return json({ error: 'INVALID_PLAYERS' }, 400);
    }
    if (!Array.isArray(body.legs) || body.legs.length !== 3) return json({ error: 'THREE_LEGS_REQUIRED' }, 400);
    if (body.boardNumber != null && (!Number.isInteger(body.boardNumber) || body.boardNumber < 1 || body.boardNumber > 5)) {
      return json({ error: 'INVALID_BOARD_NUMBER' }, 400);
    }
    let selectedAwards: string[] = [];
    try { selectedAwards = JSON.parse(String(meeting.selectedAwardsJson || '[]')); } catch { selectedAwards = []; }
    if (!Array.isArray(selectedAwards) || selectedAwards.some(award => !MATCH_AWARDS.has(award))) {
      return json({ error: 'INVALID_MEETING_AWARDS' }, 400);
    }
    const participantDocs = await listCollection(token, `/meetings/${encodeURIComponent(meetingId)}/participants`);
    const participants: Array<Record<string, unknown> & { id: string }> = participantDocs.map(doc => ({ id: documentId(doc), ...readFields(doc) }));
    const selected = allIds.map(id => participants.find(player => player.id === id));
    if (selected.some(player => !player)) return json({ error: 'PLAYER_NOT_FOUND' }, 400);
    if (selected.some(player => player?.accountDeleted === true)) return json({ error: 'PLAYER_ACCOUNT_DELETED' }, 409);
    const byId = new Map(participants.map(player => [player.id, player]));
    const teamANames = teamAIds.map(id => String(byId.get(id)?.name || ''));
    const teamBNames = teamBIds.map(id => String(byId.get(id)?.name || ''));
    let aWins = 0, bWins = 0;
    const legs = body.legs.map(leg => {
      if (!leg || !MATCH_GAMES.has(String(leg.gameType))) throw new Error('INVALID_GAME_TYPE');
      const winnerId = leg.winnerId || '';
      const validWinner = matchType === 'doubles'
        ? (winnerId === 'A' || winnerId === 'B')
        : (winnerId === teamAIds[0] || winnerId === teamBIds[0]);
      if (winnerId && !validWinner) throw new Error('INVALID_LEG_WINNER');
      if (matchType === 'doubles') {
        for (const [id, stat] of Object.entries(leg.playerStats || {})) {
          if (!allIds.includes(id) || (stat != null && (typeof stat !== 'number' || !Number.isFinite(stat) || stat < 0))) throw new Error('INVALID_STAT');
        }
      } else {
        for (const stat of [leg.playerAStat, leg.playerBStat]) {
          if (stat != null && (typeof stat !== 'number' || !Number.isFinite(stat) || stat < 0)) throw new Error('INVALID_STAT');
        }
      }
      const playerAwards = leg.playerAwards || {};
      for (const [playerId, counts] of Object.entries(playerAwards)) {
        if (!allIds.includes(playerId) || !counts || typeof counts !== 'object') throw new Error('INVALID_AWARD');
        for (const [award, count] of Object.entries(counts)) {
          if (!selectedAwards.includes(award) || !MATCH_AWARDS.has(award) || !Number.isInteger(count) || count < 0) throw new Error('INVALID_AWARD');
        }
      }
      if (winnerId === (matchType === 'doubles' ? 'A' : teamAIds[0])) aWins++;
      if (winnerId === (matchType === 'doubles' ? 'B' : teamBIds[0])) bWins++;
      return { gameType: String(leg.gameType), winnerId, aStat: leg.playerAStat, bStat: leg.playerBStat, playerStats: leg.playerStats || {}, playerAwards };
    });
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const data: Record<string, unknown> = {
      matchType,
      playerAId: teamAIds[0], playerAName: teamANames[0],
      playerBId: teamBIds[0], playerBName: teamBNames[0],
      teamAIdsJson: JSON.stringify(teamAIds), teamANamesJson: JSON.stringify(teamANames),
      teamBIdsJson: JSON.stringify(teamBIds), teamBNamesJson: JSON.stringify(teamBNames),
      handicap: !!body.handicap, completed: aWins >= 2 || bWins >= 2,
      aLegWins: aWins, bLegWins: bWins, createdAt: now, updatedAt: now,
    };
    if (body.boardNumber != null) data.boardNumber = body.boardNumber;
    legs.forEach((leg, index) => {
      const number = index + 1;
      data[`leg${number}Game`] = leg.gameType;
      data[`leg${number}WinnerId`] = leg.winnerId;
      const playerStats: Record<string, number | null> = matchType === 'doubles'
        ? { ...(leg.playerStats || {}) }
        : { [teamAIds[0]]: leg.aStat ?? null, [teamBIds[0]]: leg.bStat ?? null };
      data[`leg${number}PlayerStatsJson`] = JSON.stringify(playerStats);
      data[`leg${number}PlayerAwardsJson`] = JSON.stringify(leg.playerAwards || {});
      if (matchType === 'singles') {
        if (leg.aStat != null) data[`leg${number}AStat`] = leg.aStat;
        if (leg.bStat != null) data[`leg${number}BStat`] = leg.bStat;
      }
    });
    const saved = await commitWrites(token, [touchMeeting(meetingId, meeting), create(path + '/' + id, data)]);
    if (!saved) return json({ error: 'RETRY_OPERATION' }, 409);
    return json({ match: { id, ...data } }, 201);
  }

  if (request.method === 'PATCH') {
    const body = await request.json() as {
      playerRecords?: Record<string, {
        stats?: Record<string, number | null>;
        awards?: Record<string, Record<string, number | null>>;
      }>;
    };
    const records = body.playerRecords || {};
    if (!matchId) return json({ error: 'MATCH_NOT_FOUND' }, 404);
    const actualPath = `${path}/${encodeURIComponent(matchId)}`;
    const actualResponse = await firestoreRequest(token, actualPath);
    if (!actualResponse.ok) return json({ error: 'MATCH_NOT_FOUND' }, 404);
    const currentDocument = await actualResponse.json() as FirestoreDocument;
    const current = readFields(currentDocument);
    const teamA: string[] = current.matchType === 'doubles'
      ? JSON.parse(String(current.teamAIdsJson || '[]')) : [String(current.playerAId || '')];
    const teamB: string[] = current.matchType === 'doubles'
      ? JSON.parse(String(current.teamBIdsJson || '[]')) : [String(current.playerBId || '')];
    const allIds = [...teamA, ...teamB].filter(Boolean);
    if (Object.keys(records).some(id => !allIds.includes(id))) return json({ error: 'PLAYER_NOT_IN_MATCH' }, 400);
    if (access !== 'admin') {
      if (meeting.tournamentStatus === 'finalized') return json({ error: 'TOURNAMENT_CLOSED' }, 409);
      const ownId = await memberId(meetingId, uid);
      if (!allIds.includes(ownId) || Object.keys(records).length !== 1 || !Object.hasOwn(records, ownId)) {
        return json({ error: 'OWN_RECORD_ONLY' }, 403);
      }
      const participant = await firestoreRequest(token, `/meetings/${encodeURIComponent(meetingId)}/participants/${encodeURIComponent(ownId)}`);
      if (!participant.ok || readFields(await participant.json() as FirestoreDocument).accountUid !== uid) {
        return json({ error: 'OWN_RECORD_ONLY' }, 403);
      }
    }
    let selectedAwards: string[] = [];
    try { selectedAwards = JSON.parse(String(meeting.selectedAwardsJson || current.selectedAwardsJson || '[]')); } catch { selectedAwards = []; }
    const update: Record<string, unknown> = {};
    for (const n of [1, 2, 3]) {
      let parsedStats: Record<string, unknown> = {};
      try { parsedStats = JSON.parse(String(current[`leg${n}PlayerStatsJson`] || '{}')); } catch { parsedStats = {}; }
      let parsedAwards: Record<string, Record<string, number>> = {};
      try { parsedAwards = JSON.parse(String(current[`leg${n}PlayerAwardsJson`] || '{}')); } catch { parsedAwards = {}; }
      for (const [playerId, record] of Object.entries(records)) {
        const value = record?.stats?.[String(n)];
        if (value !== undefined) {
          if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) return json({ error: 'INVALID_STAT' }, 400);
          if (value === null) delete parsedStats[playerId]; else parsedStats[playerId] = value;
        }
        const awardValues = record?.awards?.[String(n)];
        if (awardValues !== undefined) {
          if (selectedAwards.length === 0 && Object.keys(awardValues).length > 0) return json({ error: 'AWARDS_NOT_ENABLED_FOR_MATCH' }, 400);
          const playerCounts = { ...(parsedAwards[playerId] || {}) };
          for (const [award, count] of Object.entries(awardValues)) {
            if (!selectedAwards.includes(award) || !MATCH_AWARDS.has(award)) return json({ error: 'INVALID_AWARD' }, 400);
            if (count !== null && (!Number.isInteger(count) || count < 0)) return json({ error: 'INVALID_AWARD_COUNT' }, 400);
            if (count === null || count === 0) delete playerCounts[award];
            else playerCounts[award] = count;
          }
          parsedAwards[playerId] = playerCounts;
        }
      }
      update[`leg${n}PlayerStatsJson`] = JSON.stringify(parsedStats);
      update[`leg${n}PlayerAwardsJson`] = JSON.stringify(parsedAwards);
      if (current.matchType !== 'doubles') {
        if (records[String(current.playerAId)]?.stats?.[String(n)] !== undefined) {
          update[`leg${n}AStat`] = records[String(current.playerAId)].stats![String(n)];
        }
        if (records[String(current.playerBId)]?.stats?.[String(n)] !== undefined) {
          update[`leg${n}BStat`] = records[String(current.playerBId)].stats![String(n)];
        }
      }
    }
    update.updatedAt = new Date().toISOString();
    const saved = await commitWrites(token, [touchMeeting(meetingId, meeting), patch(actualPath, update, currentDocument)]);
    if (!saved) return json({ error: 'RETRY_OPERATION' }, 409);
    return json({ match: { id: matchId, ...current, ...update } });
  }

  return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
}


async function handleTournament(
  request: Request,
  env: Env,
  meetingId: string,
  action: 'end' | 'finalize'
): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  const uid = await authenticatedUid(request);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);
  const token = context(request).token;
  const meeting = await getMeeting(token, meetingId);
  if (!meeting) return json({ error: 'MEETING_NOT_FOUND' }, 404);
  const access = await verifyMeetingAccess(request, meeting);
  if (access !== 'admin') return json({ error: 'ADMIN_REQUIRED' }, 403);

  const participantsPath = `/meetings/${encodeURIComponent(meetingId)}/participants`;
  const matchesPath = `/meetings/${encodeURIComponent(meetingId)}/matches`;
  const [participantDocs, matchDocs] = await Promise.all([
    listCollection(token, participantsPath),
    listCollection(token, matchesPath),
  ]);

  if (action === 'end') {
    if (meeting.tournamentStatus === 'finalized') return json({ error: 'TOURNAMENT_ALREADY_FINALIZED' }, 409);
    if (meeting.tournamentStatus === 'ended') return json({ error: 'TOURNAMENT_ALREADY_ENDED' }, 409);
    if (matchDocs.length === 0) return json({ error: 'NO_MATCHES' }, 400);
    const unfinished = matchDocs.filter(doc => {
      const data = readFields(doc);
      return data.completed !== true && data.completed !== 'true';
    });
    if (unfinished.length) return json({ error: 'UNFINISHED_MATCHES', count: unfinished.length }, 409);

    const rows = tournamentPlayerRows(participantDocs, matchDocs);
    const groups: Array<{ ids: string[]; names: string[]; legsWon: number; legRate: number }> = [];
    const buckets: typeof rows[] = [];
    for (const row of rows) {
      const existing = buckets.find(group => {
        const first = group[0];
        return first.legsWon === row.legsWon &&
          first.legsWon * (row.legTotal || 1) === row.legsWon * (first.legTotal || 1);
      });
      if (existing) existing.push(row); else buckets.push([row]);
    }
    for (const group of buckets.filter(item => item.length > 1)) {
      groups.push({
        ids: group.map(item => item.id),
        names: group.map(item => item.name),
        legsWon: group[0].legsWon,
        legRate: group[0].legRate * 100,
      });
    }
    const namesText = groups.map(group => group.names.join('・')).join('、');
    const notice = groups.length
      ? `${namesText}は各試合のスタッツを入力してください。同率順で終了する場合は未記入で完了してください。未入力は0として扱います。`
      : 'レグ勝率・勝ちレグ数で同率の参加者はいません。管理者が最終順位を確定できます。';
    const update = {
      tournamentStatus: 'ended',
      tieGroupsJson: JSON.stringify(groups),
      tournamentNotice: notice,
      tournamentEndedAt: new Date().toISOString(),
      finalRankingJson: '[]',
    };
    const saved = await commitWrites(token, [patch('/meetings/' + meetingId, update, meetingVersion(meeting))]);
    if (!saved) return json({ error: 'RETRY_OPERATION' }, 409);
    return json(update);
  }

  if (meeting.tournamentStatus !== 'ended') return json({ error: 'TOURNAMENT_NOT_ENDED' }, 409);
  const rows = tournamentPlayerRows(participantDocs, matchDocs);
  let tieGroups: Array<{ ids: string[]; names: string[] }> = [];
  try { tieGroups = JSON.parse(String(meeting.tieGroupsJson || '[]')); } catch { tieGroups = []; }
  const tiedIds = new Set(tieGroups.flatMap(group => group.ids || []));
  const sorted = [...rows].sort((a, b) => {
    const base = compareBase(a, b);
    if (Math.abs(base) > 1e-12) return base;
    if (tiedIds.has(a.id) && tiedIds.has(b.id) && Math.abs(a.statScore - b.statScore) > 1e-9) return b.statScore - a.statScore;
    return 0;
  });
  let currentRank = 0;
  const ranking = sorted.map((row, index) => {
    if (index === 0) currentRank = 1;
    else {
      const previous = sorted[index - 1];
      const sameBase = Math.abs(compareBase(row, previous)) <= 1e-12;
      const sameStat = !tiedIds.has(row.id) || !tiedIds.has(previous.id) || Math.abs(row.statScore - previous.statScore) <= 1e-9;
      if (!sameBase || !sameStat) currentRank = index + 1;
    }
    return {
      id: row.id,
      name: row.name,
      rank: currentRank,
      legsWon: row.legsWon,
      legsLost: row.legsLost,
      legRate: row.legRate * 100,
      statScore: tiedIds.has(row.id) ? row.statScore : null,
      avg01: row.avg01,
      avgCricket: row.avgCricket,
    };
  });
  const update = {
    tournamentStatus: 'finalized',
    finalRankingJson: JSON.stringify(ranking),
    rankingFinalizedAt: new Date().toISOString(),
  };
  const saved = await commitWrites(token, [patch('/meetings/' + meetingId, update, meetingVersion(meeting))]);
  if (!saved) return json({ error: 'RETRY_OPERATION' }, 409);
  return json(update);
}

async function verifyMasterKey(request: Request, env: Env): Promise<boolean> {
  const supplied = request.headers.get('X-Master-Key') || '';
  if (!supplied) return false;

  const stored = await env.DART_MASTER_KEY.get();
  if (!stored) throw new Error('MASTER_KEY_NOT_CONFIGURED');

  return (await hashValue(supplied)) === (await hashValue(stored));
}

async function handleMaster(
  request: Request,
  env: Env,
  path: string
): Promise<Response> {
  const uid = await authenticatedUid(request);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);

  if (!await verifyMasterKey(request, env)) {
    return json({ error: 'INVALID_MASTER_KEY' }, 403);
  }

  const token = context(request).token;

  if (path === '/api/master/meetings' && request.method === 'GET') {
    const response = await firestoreRequest(token, ':runQuery', {
      method: 'POST',
      body: JSON.stringify({
        structuredQuery: { from: [{ collectionId: 'meetings' }] },
      }),
    });

    if (!response.ok) {
      return json({ error: 'MASTER_MEETING_LIST_FAILED' }, 500);
    }

    const rows = await response.json() as Array<{
      document?: FirestoreDocument;
    }>;

    const meetings = rows.filter(row => row.document).map(row => {
      const doc = row.document!;
      const data = readFields(doc);

      return {
        id: documentId(doc),
        title: data.title,
        createdAt: data.createdAt,
        ownerUid: data.ownerUid,
      };
    }).sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt))
    );

    return json({ meetings });
  }

  const match = path.match(/^\/api\/master\/meetings\/([^/]+)$/);

  if (match && request.method === 'DELETE') {
    const meetingId = decodeURIComponent(match[1]);
    const meeting = await getMeeting(token, meetingId);

    if (!meeting) return json({ error: 'MEETING_NOT_FOUND' }, 404);

    let deletedMatches = 0;
    let deletedParticipants = 0;

    for (const [collection, label] of [
      ['matches', 'matches'],
      ['participants', 'participants'],
    ] as const) {
      const docs = await listCollection(
        token,
        `/meetings/${encodeURIComponent(meetingId)}/${collection}`
      );

      for (const doc of docs) {
        const id = documentId(doc);
        if (!id) continue;

        const response = await firestoreRequest(
          token,
          `/meetings/${encodeURIComponent(meetingId)}/${collection}/${encodeURIComponent(id)}`,
          { method: 'DELETE' }
        );

        if (!response.ok) {
          return json({
            error: label === 'matches'
              ? 'MATCH_DELETE_FAILED'
              : 'PARTICIPANT_DELETE_FAILED',
          }, 500);
        }

        if (label === 'matches') deletedMatches++;
        else deletedParticipants++;
      }
    }

    const deleted = await firestoreRequest(
      token,
      `/meetings/${encodeURIComponent(meetingId)}`,
      { method: 'DELETE' }
    );

    if (!deleted.ok) return json({ error: 'MEETING_DELETE_FAILED' }, 500);

    return json({
      deleted: true,
      meetingId,
      deletedParticipants,
      deletedMatches,
    });
  }

  if (path.startsWith('/api/master/')) {
    return json({ error: 'MASTER_ROUTE_NOT_FOUND' }, 404);
  }

  return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Document identifiers in API routes are generated UUIDs, legacy
      // Firestore IDs, or the deterministic member IDs. Reject path escapes.
      const routeIds = path.match(/^\/api\/(?:master\/)?meetings\/([^/]+)(?:\/matches\/([^/]+))?/);
      if (routeIds && routeIds.slice(1).filter(Boolean).some(id => !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
        return json({ error: 'INVALID_ID' }, 400);
      }
      if (path === '/api/health') {
        const token = await getGoogleAccessToken(env);
        const response = await firestoreRequest(token, ':runQuery', {
          method: 'POST',
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'meetings' }],
              limit: 1,
            },
          }),
        });

        if (token.preview) {
          // Diagnostic data is deliberately limited to status codes. Never
          // return upstream messages, service-account credentials or records.
          const serviceAccount = JSON.parse(await env.GOOGLE_SERVICE_ACCOUNT_JSON_V2.get()) as { client_email?: string };
          const serviceAccountMatches = serviceAccount.client_email === 'dart-worker@dart-01-8cea6.iam.gserviceaccount.com';
          const firestoreError = response.ok ? {} : await response.json().catch(() => ({})) as { error?: { status?: string } };
          const firestoreCode = (firestoreError as { error?: { status?: string } }).error?.status;
          const authResponse = await makeStore(token).auth('lookup', { localId: ['dart-preview-healthcheck-no-user'] });
          return json({
            ok: response.ok && authResponse.ok,
            environment: 'preview',
            release: 'shared-account-release-candidate-2',
            serviceAccountMatches,
            authentication: 'connected',
            firestore: response.ok ? 'connected' : 'failed',
            firestoreHttp: response.status,
            ...(typeof firestoreCode === 'string' && /^[A-Z_]+$/.test(firestoreCode) ? { firestoreCode } : {}),
            authManagement: authResponse.ok ? 'connected' : 'failed',
            authManagementHttp: authResponse.status,
          }, response.ok && authResponse.ok ? 200 : 503);
        }
        if (!response.ok) throw new Error('FIRESTORE_FAILED');

        return json({
          ok: true,
          authentication: 'connected',
          firestore: 'connected',
          environment: token.preview ? 'preview' : 'production',
          release: 'shared-account-release-candidate-2',
        });
      }

      if (path === '/api/env-check') {
        return json({
          bindingNames: Object.keys(env),
          secretsStoreBinding: !!env.GOOGLE_SERVICE_ACCOUNT_JSON_V2,
          masterKeyBinding: !!env.DART_MASTER_KEY,
        });
      }

      if (path.startsWith('/api/')) {
        const ctx = await authorizeRequest(request, env);
        if (!ctx) return json({ error: 'SESSION_INVALID' }, 401);
        requestAccounts.set(request, ctx);
        if (path.startsWith('/api/account/')) return await handleAccount(request, path);
        const state = accountState(ctx.state);
        if (state !== 'active') return json({ error: state === 'deleting' ? 'ACCOUNT_DELETING' : 'PRACTICE_WITHDRAWN' }, 403);
      }

      if (path === '/api/session') {
        if (request.method !== 'POST') {
          return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
        }

        const uid = await authenticatedUid(request);
        if (!uid) return json({ authenticated: false }, 401);

        return json({ authenticated: true });
      }

      if (path === '/api/meetings') {
        return await handleMeetings(request, env);
      }

      const tournamentMatch = path.match(
        /^\/api\/meetings\/([^/]+)\/tournament\/(end|finalize)$/
      );

      if (tournamentMatch) {
        return await handleTournament(
          request,
          env,
          decodeURIComponent(tournamentMatch[1]),
          tournamentMatch[2] as 'end' | 'finalize'
        );
      }

      const participantsMatch = path.match(
        /^\/api\/meetings\/([^/]+)\/participants$/
      );

      if (participantsMatch) {
        return await handleParticipants(
          request,
          env,
          decodeURIComponent(participantsMatch[1])
        );
      }

      const adminMatch = path.match(
        /^\/api\/meetings\/([^/]+)\/admin-check$/
      );

      if (adminMatch) {
        return await handleAdminCheck(
          request,
          env,
          decodeURIComponent(adminMatch[1])
        );
      }

      const individualRecordMatch = path.match(
        /^\/api\/meetings\/([^/]+)\/matches\/([^/]+)\/individual-record$/
      );

      if (individualRecordMatch) {
        return await handleMatches(
          request,
          env,
          decodeURIComponent(individualRecordMatch[1]),
          decodeURIComponent(individualRecordMatch[2])
        );
      }

      const matchesMatch = path.match(
        /^\/api\/meetings\/([^/]+)\/matches$/
      );

      if (matchesMatch) {
        return await handleMatches(
          request,
          env,
          decodeURIComponent(matchesMatch[1])
        );
      }

      if (path.startsWith('/api/master/')) {
        return await handleMaster(request, env, path);
      }

      if (path.startsWith('/api/')) {
        return json({ error: 'NOT_FOUND' }, 404);
      }

      return env.ASSETS.fetch(request);
    } catch (error) {
      const code = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'INTERNAL_ERROR';
      return json({ error: code }, ['PREVIEW_TEST_ACCOUNT_REQUIRED', 'PREVIEW_PRODUCTION_ACCOUNT', 'PREVIEW_TEST_ONLY'].includes(code) ? 403 : 500);
    }
  },
};
