
interface Env {
  GOOGLE_SERVICE_ACCOUNT_JSON_V2: {
    get(): Promise<string>;
  };
  DART_MASTER_KEY: {
    get(): Promise<string>;
  };
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
}

const PROJECT_ID = 'dart-01-8cea6';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function getGoogleAccessToken(env: Env): Promise<string> {
  const raw = await env.GOOGLE_SERVICE_ACCOUNT_JSON_V2.get();
  const serviceAccount = JSON.parse(raw) as {
    client_email: string;
    private_key: string;
  };

  const now = Math.floor(Date.now() / 1000);
  const header = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  );
  const claim = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    }))
  );

  const unsigned = `${header}.${claim}`;
  const pem = serviceAccount.private_key
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s/g, '');

  const keyBytes = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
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
  const result = await response.json() as { access_token: string };
  return result.access_token;
}

async function firestoreRequest(
  token: string,
  path: string,
  options: RequestInit = {}
): Promise<Response> {
  return fetch(
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents${path}`,
    {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    }
  );
}

async function verifyFirebaseToken(token: string): Promise<{ uid: string } | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const header = JSON.parse(atob(parts[0].replace(/-/g, '+').replace(/_/g, '/'))) as {
      kid: string;
      alg: string;
    };
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub: string;
      aud: string;
      iss: string;
      exp: number;
      iat: number;
    };

    if (
      header.alg !== 'RS256' ||
      payload.aud !== PROJECT_ID ||
      payload.iss !== `https://securetoken.google.com/${PROJECT_ID}` ||
      !payload.sub ||
      payload.sub !== payload.sub.trim() ||
      payload.exp <= Date.now() / 1000 ||
      payload.iat > Date.now() / 1000 + 60
    ) return null;

    const keysResponse = await fetch(
      'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
    );
    if (!keysResponse.ok) return null;

    const keys = await keysResponse.json() as {
      keys: Array<JsonWebKey & { kid: string }>;
    };
    const jwk = keys.keys.find((item) => item.kid === header.kid);
    if (!jwk) return null;

    const publicKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const signature = base64UrlToBytes(parts[2]);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      toArrayBuffer(signature),
      toArrayBuffer(new TextEncoder().encode(`${parts[0]}.${parts[1]}`))
    );

    return valid ? { uid: payload.sub } : null;
  } catch {
    return null;
  }
}

async function authenticatedUid(request: Request): Promise<string | null> {
  const authorization = request.headers.get('Authorization') || '';
  if (!authorization.startsWith('Bearer ')) return null;
  const verified = await verifyFirebaseToken(authorization.slice(7));
  return verified?.uid || null;
}

async function hashValue(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function makeCode(length: number): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => chars[byte % chars.length]).join('');
}

function fields(data: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string') {
      result[key] = { stringValue: value };
    } else if (typeof value === 'number') {
      result[key] = { integerValue: String(value) };
    } else if (typeof value === 'boolean') {
      result[key] = { booleanValue: value };
    }
  }
  return result;
}

function readFields(document: {
  name?: string;
  fields?: Record<string, Record<string, unknown>>;
}): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document.fields || {})) {
    result[key] =
      value.stringValue ??
      value.integerValue ??
      value.booleanValue ??
      null;
  }
  return result;
}

function documentId(document: { name?: string }): string {
  return document.name?.split('/').pop() || '';
}

async function getMeeting(
  token: string,
  meetingId: string
): Promise<Record<string, unknown> | null> {
  const response = await firestoreRequest(
    token,
    `/meetings/${encodeURIComponent(meetingId)}`
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('MEETING_READ_FAILED');

  const document = await response.json() as {
    fields?: Record<string, Record<string, unknown>>;
  };
  return readFields(document);
}

async function handleMeetings(request: Request, env: Env): Promise<Response> {
  const uid = await authenticatedUid(request);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);

  const token = await getGoogleAccessToken(env);

  if (request.method === 'GET') {
    const response = await firestoreRequest(token, ':runQuery', {
      method: 'POST',
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'meetings' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'ownerUid' },
              op: 'EQUAL',
              value: { stringValue: uid },
            },
          },
        },
      }),
    });

    if (!response.ok) return json({ error: 'MEETING_LIST_FAILED' }, 500);

    const rows = await response.json() as Array<{
      document?: {
        name?: string;
        fields?: Record<string, Record<string, unknown>>;
      };
    }>;

    const meetings = rows
      .filter((row) => row.document)
      .map((row) => {
        const data = readFields(row.document!);
        return {
          id: documentId(row.document!),
          title: data.title,
          createdAt: data.createdAt,
        };
      })
      .sort((a, b) =>
        String(b.createdAt).localeCompare(String(a.createdAt))
      );

    return json({ meetings });
  }

  if (request.method === 'POST') {
    const body = await request.json() as { title?: string };
    const title = body.title?.trim();

    if (!title || title.length > 80) {
      return json({ error: 'INVALID_TITLE' }, 400);
    }

    const id = crypto.randomUUID();
    const participantCode = makeCode(6);
    const adminCode = makeCode(8);

    const response = await firestoreRequest(
      token,
      `/meetings?documentId=${encodeURIComponent(id)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          fields: fields({
            title,
            ownerUid: uid,
            createdAt: new Date().toISOString(),
            participantCodeHash: await hashValue(participantCode),
            adminCodeHash: await hashValue(adminCode),
            participantCount: 0,
          }),
        }),
      }
    );

    if (!response.ok) return json({ error: 'MEETING_CREATE_FAILED' }, 500);

    return json({
      meeting: {
        id,
        title,
        createdAt: new Date().toLocaleDateString('ja-JP'),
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
  const uid = await authenticatedUid(request);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);

  const token = await getGoogleAccessToken(env);
  const meeting = await getMeeting(token, meetingId);

  if (!meeting) return json({ error: 'MEETING_NOT_FOUND' }, 404);

  if (request.method === 'GET') {
    const code = request.headers.get('X-Participant-Code') || '';
    const codeHash = await hashValue(code);

    if (!code || codeHash !== meeting.participantCodeHash) {
      return json({ error: 'INVALID_PARTICIPANT_CODE' }, 403);
    }

    const response = await firestoreRequest(
      token,
      `/meetings/${encodeURIComponent(meetingId)}/participants`
    );
    if (!response.ok) return json({ error: 'PARTICIPANT_LIST_FAILED' }, 500);

    const result = await response.json() as {
      documents?: Array<{
        name?: string;
        fields?: Record<string, Record<string, unknown>>;
      }>;
    };

    const participants = (result.documents || []).map((document) => {
      const data = readFields(document);
      return { id: documentId(document), name: data.name };
    });

    return json({ participants });
  }

  if (request.method === 'POST') {
    const code = request.headers.get('X-Participant-Code') || '';
    if (!code || await hashValue(code) !== meeting.participantCodeHash) {
      return json({ error: 'INVALID_PARTICIPANT_CODE' }, 403);
    }

    const body = await request.json() as { name?: string };
    const name = body.name?.trim();

    if (!name || name.length > 20) {
      return json({ error: 'INVALID_PARTICIPANT_NAME' }, 400);
    }

    const listResponse = await firestoreRequest(
      token,
      `/meetings/${encodeURIComponent(meetingId)}/participants`
    );
    if (!listResponse.ok) {
      return json({ error: 'PARTICIPANT_LIST_FAILED' }, 500);
    }

    const list = await listResponse.json() as {
      documents?: Array<{
        name?: string;
        fields?: Record<string, Record<string, unknown>>;
      }>;
    };

    const existing = list.documents || [];
    if (existing.length >= 16) {
      return json({ error: 'PARTICIPANT_LIMIT_REACHED' }, 400);
    }

    if (existing.some((document) => {
      const data = readFields(document);
      return String(data.name).toLowerCase() === name.toLowerCase();
    })) {
      return json({ error: 'DUPLICATE_PARTICIPANT' }, 409);
    }

    const participantId = crypto.randomUUID();
    const response = await firestoreRequest(
      token,
      `/meetings/${encodeURIComponent(meetingId)}/participants?documentId=${encodeURIComponent(participantId)}`,
      {
        method: 'POST',
        body: JSON.stringify({
          fields: fields({
            name,
            createdAt: new Date().toISOString(),
          }),
        }),
      }
    );

    if (!response.ok) return json({ error: 'PARTICIPANT_SAVE_FAILED' }, 500);

    return json({
      participant: { id: participantId, name },
    }, 201);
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

  const token = await getGoogleAccessToken(env);
  const meeting = await getMeeting(token, meetingId);
  if (!meeting) return json({ error: 'MEETING_NOT_FOUND' }, 404);

  const body = await request.json() as { adminCode?: string };
  const code = body.adminCode || '';

  if (!code || await hashValue(code) !== meeting.adminCodeHash) {
    return json({ error: 'INVALID_ADMIN_CODE' }, 403);
  }

  return json({ authorized: true });
}

// マスターキーの確認
async function verifyMasterKey(request: Request, env: Env): Promise<boolean> {
  const supplied = request.headers.get('X-Master-Key') || '';
  if (!supplied) return false;

  const stored = await env.DART_MASTER_KEY.get();
  if (!stored) throw new Error('MASTER_KEY_NOT_CONFIGURED');

  return (await hashValue(supplied)) === (await hashValue(stored));
}

// マスター管理API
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

  const token = await getGoogleAccessToken(env);

  // 全練習会の一覧
  if (path === '/api/master/meetings' && request.method === 'GET') {
    const response = await firestoreRequest(token, ':runQuery', {
      method: 'POST',
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'meetings' }],
        },
      }),
    });

    if (!response.ok) {
      return json({ error: 'MASTER_MEETING_LIST_FAILED' }, 500);
    }

    const rows = await response.json() as Array<{
      document?: {
        name?: string;
        fields?: Record<string, Record<string, unknown>>;
      };
    }>;

    const meetings = rows
      .filter((row) => row.document)
      .map((row) => {
        const data = readFields(row.document!);
        return {
          id: documentId(row.document!),
          title: data.title,
          createdAt: data.createdAt,
          ownerUid: data.ownerUid,
        };
      })
      .sort((a, b) =>
        String(b.createdAt).localeCompare(String(a.createdAt))
      );

    return json({ meetings });
  }

  // 練習会と参加者データの削除
  const deleteMatch = path.match(/^\/api\/master\/meetings\/([^/]+)$/);

  if (deleteMatch && request.method === 'DELETE') {
    const meetingId = decodeURIComponent(deleteMatch[1]);
    const meeting = await getMeeting(token, meetingId);

    if (!meeting) return json({ error: 'MEETING_NOT_FOUND' }, 404);

    // 参加者サブコレクションを先に削除
    const participantsResponse = await firestoreRequest(
      token,
      `/meetings/${encodeURIComponent(meetingId)}/participants`
    );

    if (!participantsResponse.ok) {
      return json({ error: 'PARTICIPANT_LIST_FAILED' }, 500);
    }

    const participantsResult = await participantsResponse.json() as {
      documents?: Array<{ name?: string }>;
    };

    for (const participant of participantsResult.documents || []) {
      const participantId = documentId(participant);
      if (!participantId) continue;

      const deleteParticipant = await firestoreRequest(
        token,
        `/meetings/${encodeURIComponent(meetingId)}/participants/${encodeURIComponent(participantId)}`,
        { method: 'DELETE' }
      );

      if (!deleteParticipant.ok) {
        return json({ error: 'PARTICIPANT_DELETE_FAILED' }, 500);
      }
    }

    const deleteMeeting = await firestoreRequest(
      token,
      `/meetings/${encodeURIComponent(meetingId)}`,
      { method: 'DELETE' }
    );

    if (!deleteMeeting.ok) {
      return json({ error: 'MEETING_DELETE_FAILED' }, 500);
    }

    return json({
      deleted: true,
      meetingId,
      deletedParticipants: (participantsResult.documents || []).length,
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

        if (!response.ok) throw new Error('FIRESTORE_FAILED');

        return json({
          ok: true,
          authentication: 'connected',
          firestore: 'connected',
        });
      }

      if (path === '/api/env-check') {
        return json({
          bindingNames: Object.keys(env),
          secretsStoreBinding: !!env.GOOGLE_SERVICE_ACCOUNT_JSON_V2,
          masterKeyBinding: !!env.DART_MASTER_KEY,
        });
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

      const participantMatch = path.match(
        /^\/api\/meetings\/([^/]+)\/participants$/
      );

      if (participantMatch) {
        return await handleParticipants(
          request,
          env,
          decodeURIComponent(participantMatch[1])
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

      if (path.startsWith('/api/master/')) {
        return await handleMaster(request, env, path);
      }

      if (path.startsWith('/api/')) {
        return json({ error: 'NOT_FOUND' }, 404);
      }

      return env.ASSETS.fetch(request);
    } catch (error) {
      return json({
        error: error instanceof Error ? error.message : 'INTERNAL_ERROR',
      }, 500);
    }
  },
};
