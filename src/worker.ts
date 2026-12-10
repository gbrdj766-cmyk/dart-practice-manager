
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

function pemToBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");

  const binary = atob(base64);
  const bytes = Uint8Array.from(
    binary,
    c => c.charCodeAt(0)
  );

  return bytes.buffer;
}

async function getGoogleAccessToken(env: Env): Promise<string> {
  let secretJson: string;

  try {
    secretJson = await env.GOOGLE_SERVICE_ACCOUNT_JSON_V2.get();
  } catch {
    throw new Error("SECRETS_STORE_READ_FAILED");
  }

  if (!secretJson) {
    throw new Error("SECRET_EMPTY");
  }

  let account: {
    client_email: string;
    private_key: string;
  };

  try {
    account = JSON.parse(secretJson);
  } catch {
    throw new Error("SERVICE_ACCOUNT_JSON_INVALID");
  }

  if (!account.client_email || !account.private_key) {
    throw new Error("SERVICE_ACCOUNT_FIELDS_MISSING");
  }

  const now = Math.floor(Date.now() / 1000);

  const header = base64url(
    encoder.encode(
      JSON.stringify({ alg: "RS256", typ: "JWT" })
    )
  );

  const payload = base64url(
    encoder.encode(
      JSON.stringify({
        iss: account.client_email,
        scope: "https://www.googleapis.com/auth/datastore",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600
      })
    )
  );

  const unsigned = `${header}.${payload}`;

  let key: CryptoKey;

  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      pemToBuffer(account.private_key),
      {
        name: "RSASSA-PKCS1-v1_5",
        hash: "SHA-256"
      },
      false,
      ["sign"]
    );
  } catch {
    throw new Error("PRIVATE_KEY_INVALID");
  }

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key,
      encoder.encode(unsigned)
    )
  );

  const assertion =
    `${unsigned}.${base64url(signature)}`;

  let response: Response;

  try {
    response = await fetch(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          grant_type:
            "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion
        })
      }
    );
  } catch {
    throw new Error("GOOGLE_AUTH_NETWORK_ERROR");
  }

  if (!response.ok) {
    throw new Error(`GOOGLE_AUTH_HTTP_${response.status}`);
  }

  const result = await response.json() as {
    access_token?: string;
  };

  if (!result.access_token) {
    throw new Error("GOOGLE_TOKEN_MISSING");
  }

  return result.access_token;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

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

    if (url.pathname === "/api/health") {
      if (request.method !== "GET") {
        return json({ ok: false }, 405);
      }

      let token: string;

      try {
        token = await getGoogleAccessToken(env);
      } catch (error) {
        return json({
          ok: false,
          stage: "google_authentication",
          error: error instanceof Error
            ? error.message
            : "UNKNOWN_ERROR"
        }, 500);
      }

      try {
        const check = await fetch(
          `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:runQuery`,
          {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${token}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              structuredQuery: {
                from: [
                  { collectionId: "_worker_healthcheck" }
                ],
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
          stage: "firestore",
          error: "FIRESTORE_NETWORK_ERROR"
        }, 500);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return json({
        ok: false,
        error: "NOT_FOUND"
      }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};
