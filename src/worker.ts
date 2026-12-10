
interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  GOOGLE_SERVICE_ACCOUNT_JSON_V2: {
    get(): Promise<string>;
  };
}

const PROJECT_ID = "dart-01-8cea6";
const encoder = new TextEncoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeBase64url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function pemToBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const binary = atob(base64);
  return Uint8Array.from(binary, c => c.charCodeAt(0)).buffer;
}

async function getGoogleAccessToken(env: Env): Promise<string> {
  const secretJson = await env.GOOGLE_SERVICE_ACCOUNT_JSON_V2.get();
  if (!secretJson) throw new Error("SECRET_EMPTY");

  const account = JSON.parse(secretJson) as {
    client_email: string;
    private_key: string;
  };

  if (!account.client_email || !account.private_key) {
    throw new Error("SERVICE_ACCOUNT_FIELDS_MISSING");
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64url(encoder.encode(
    JSON.stringify({ alg: "RS256", typ: "JWT" })
  ));
  const payload = base64url(encoder.encode(JSON.stringify({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  })));

  const unsigned = `${header}.${payload}`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToBuffer(account.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    toArrayBuffer(encoder.encode(unsigned))
  ));

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${base64url(signature)}`
    })
  });

  if (!response.ok) throw new Error(`GOOGLE_AUTH_HTTP_${response.status}`);

  const result = await response.json() as { access_token?: string };
  if (!result.access_token) throw new Error("GOOGLE_TOKEN_MISSING");

  return result.access_token;
}

async function verifyFirebaseToken(token: string): Promise<string> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("INVALID_TOKEN");

  const header = JSON.parse(
    new TextDecoder().decode(decodeBase64url(parts[0]))
  ) as { alg?: string; kid?: string };

  const claims = JSON.parse(
    new TextDecoder().decode(decodeBase64url(parts[1]))
  ) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
  };

  if (
    header.alg !== "RS256" ||
    !header.kid ||
    claims.aud !== PROJECT_ID ||
    claims.iss !== `https://securetoken.google.com/${PROJECT_ID}` ||
    !claims.sub ||
    claims.sub.length > 128
  ) {
    throw new Error("INVALID_TOKEN_CLAIMS");
  }

  const now = Math.floor(Date.now() / 1000);
  if (
    typeof claims.exp !== "number" ||
    typeof claims.iat !== "number" ||
    claims.exp <= now ||
    claims.iat > now + 300
  ) {
    throw new Error("TOKEN_EXPIRED_OR_INVALID");
  }

  const keyResponse = await fetch(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
  );
  if (!keyResponse.ok) throw new Error("FIREBASE_KEYS_UNAVAILABLE");

  const keySet = await keyResponse.json() as {
    keys: (JsonWebKey & { kid?: string })[];
  };

  const jwk = keySet.keys.find(key => key.kid === header.kid);
  if (!jwk) throw new Error("FIREBASE_SIGNING_KEY_NOT_FOUND");

  const publicKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    toArrayBuffer(decodeBase64url(parts[2])),
    toArrayBuffer(encoder.encode(`${parts[0]}.${parts[1]}`))
  );

  if (!valid) throw new Error("INVALID_TOKEN_SIGNATURE");
  return claims.sub;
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
        "Content-Type": "application/json",
        ...options.headers
      }
    }
  );
}

async function hashCode(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(value)
  );
  return base64url(new Uint8Array(digest));
}

function makeCode(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

async function handleMeetings(
  request: Request,
  env: Env
): Promise<Response> {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer (.+)$/);

  if (!match) {
    return json({ ok: false, error: "AUTHENTICATION_REQUIRED" }, 401);
  }

  let uid: string;
  try {
    uid = await verifyFirebaseToken(match[1]);
  } catch {
    return json({ ok: false, error: "AUTHENTICATION_FAILED" }, 401);
  }

  let accessToken: string;
  try {
    accessToken = await getGoogleAccessToken(env);
  } catch {
    return json({ ok: false, error: "GOOGLE_AUTH_FAILED" }, 500);
  }

  if (request.method === "POST") {
    let body: { title?: string };

    try {
      body = await request.json() as { title?: string };
    } catch {
      return json({ ok: false, error: "INVALID_JSON" }, 400);
    }

    const title = body.title?.trim();

    if (!title || title.length > 80) {
      return json({ ok: false, error: "INVALID_TITLE" }, 400);
    }

    const id = crypto.randomUUID();
    const participantCode = makeCode(5);
    const adminCode = makeCode(6);
    const createdAt = new Date().toISOString();

    const participantCodeHash = await hashCode(participantCode);
    const adminCodeHash = await hashCode(adminCode);

    const document = {
      fields: {
        title: { stringValue: title },
        ownerUid: { stringValue: uid },
        createdAt: { stringValue: createdAt },
        participantCodeHash: { stringValue: participantCodeHash },
        adminCodeHash: { stringValue: adminCodeHash }
      }
    };

    const response = await firestoreRequest(
      accessToken,
      `/meetings?documentId=${encodeURIComponent(id)}`,
      {
        method: "POST",
        body: JSON.stringify(document)
      }
    );

    if (!response.ok) {
      return json({ ok: false, error: "FIRESTORE_CREATE_FAILED" }, 500);
    }

    return json({
      ok: true,
      meeting: { id, title, createdAt },
      participantCode,
      adminCode
    }, 201);
  }

  if (request.method === "GET") {
    const response = await firestoreRequest(
      accessToken,
      ":runQuery",
      {
        method: "POST",
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: "meetings" }],
            where: {
              fieldFilter: {
                field: { fieldPath: "ownerUid" },
                op: "EQUAL",
                value: { stringValue: uid }
              }
            },
            limit: 100
          }
        })
      }
    );

    if (!response.ok) {
      return json({ ok: false, error: "FIRESTORE_READ_FAILED" }, 500);
    }

    const rows = await response.json() as {
      document?: {
        name: string;
        fields: {
          title?: { stringValue?: string };
          createdAt?: { stringValue?: string };
        };
      };
    }[];

    const meetings = rows
      .filter(row => row.document)
      .map(row => ({
        id: row.document!.name.split("/").pop(),
        title: row.document!.fields.title?.stringValue || "",
        createdAt: row.document!.fields.createdAt?.stringValue || ""
      }));

    meetings.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return json({ ok: true, meetings });
  }

  return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/env-check") {
      return json({
        bindingNames: Object.keys(env),
        secretsStoreBinding:
          typeof env.GOOGLE_SERVICE_ACCOUNT_JSON_V2?.get === "function"
      });
    }

    if (url.pathname === "/api/session") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
      }

      const authorization = request.headers.get("Authorization") || "";
      const match = authorization.match(/^Bearer (.+)$/);

      if (!match) {
        return json({ ok: false, error: "AUTHENTICATION_REQUIRED" }, 401);
      }

      try {
        const uid = await verifyFirebaseToken(match[1]);
        return json({ ok: true, authenticated: true, uid });
      } catch {
        return json({ ok: false, error: "AUTHENTICATION_FAILED" }, 401);
      }
    }

    if (url.pathname === "/api/meetings") {
      return handleMeetings(request, env);
    }

    if (url.pathname === "/api/health") {
      if (request.method !== "GET") return json({ ok: false }, 405);

      try {
        const token = await getGoogleAccessToken(env);
        const check = await firestoreRequest(
          token,
          ":runQuery",
          {
            method: "POST",
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: "_worker_healthcheck" }],
                limit: 1
              }
            })
          }
        );

        if (!check.ok) {
          return json({
            ok: false,
            stage: "firestore",
            error: `FIRESTORE_HTTP_${check.status}`
          }, 500);
        }

        return json({
          ok: true,
          authentication: "connected",
          firestore: "connected"
        });
      } catch {
        return json({
          ok: false,
          stage: "google_authentication",
          error: "CONNECTION_FAILED"
        }, 500);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ ok: false, error: "NOT_FOUND" }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};
