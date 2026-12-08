// OCI API request signing (https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm),
// implemented with Web Crypto because Oracle's SDK signer (oci-common) depends on Node's crypto through sshpk
// and http-signature, which the app runtime does not provide. It signs the same headers in the same order as
// oci-common's DefaultRequestSigner: x-date, (request-target), host, plus content-type, content-length and
// x-content-sha256 for POST, PUT and PATCH.

export type OciCredentials = {
  tenancyOcid: string;
  userOcid: string;
  fingerprint: string;
  region: string;
  privateKey: string;
};

const encoder = new TextEncoder();

function base64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

function der(tag: number, content: Uint8Array): Uint8Array<ArrayBuffer> {
  const head = [tag, ...derLength(content.length)];
  const out = new Uint8Array(head.length + content.length);
  out.set(head);
  out.set(content, head.length);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// version 0, AlgorithmIdentifier { rsaEncryption, NULL }
const pkcs8Prefix = new Uint8Array([
  0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);

// Accepts the PEM `oci setup keys` writes (PKCS#8 "PRIVATE KEY") and older PKCS#1 "RSA PRIVATE KEY" files, also
// when a password manager stored the newlines as literal "\n" or folded them into spaces.
export function pkcs8FromPem(pem: string): Uint8Array<ArrayBuffer> {
  const text = pem.replace(/\\n/g, "\n").trim();
  if (/ENCRYPTED/.test(text))
    throw new Error("The private key is encrypted with a passphrase. Connect an unencrypted PEM key.");
  const match = /-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (RSA )?PRIVATE KEY-----/.exec(text);
  if (match === null)
    throw new Error("The private key must be a PEM block starting with -----BEGIN PRIVATE KEY-----.");
  const body = Uint8Array.from(atob(match[2].replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  return match[1] === undefined ? body : der(0x30, concat(pkcs8Prefix, der(0x04, body)));
}

const keys = new Map<string, Promise<CryptoKey>>();
function signingKey(pem: string): Promise<CryptoKey> {
  let key = keys.get(pem);
  if (key === undefined) {
    key = crypto.subtle.importKey(
      "pkcs8",
      pkcs8FromPem(pem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    key.catch(() => keys.delete(pem));
    keys.set(pem, key);
  }
  return key;
}

export const keyId = (c: OciCredentials) => `${c.tenancyOcid.trim()}/${c.userOcid.trim()}/${c.fingerprint.trim()}`;

/** Headers that sign one request; `date` is injectable so the signature can be checked against the SDK. */
export async function signedHeaders(
  credentials: OciCredentials,
  method: string,
  url: string,
  body?: string,
  date: string = new Date().toUTCString(),
  contentType = "application/json",
): Promise<Record<string, string>> {
  const target = new URL(url);
  const headers: Record<string, string> = { "x-date": date, host: target.host };
  const names = ["x-date", "(request-target)", "host"];
  const verb = method.toUpperCase();
  if (verb === "POST" || verb === "PUT" || verb === "PATCH") {
    const payload = encoder.encode(body ?? "");
    headers["content-type"] = contentType;
    headers["content-length"] = String(payload.length);
    headers["x-content-sha256"] = base64(await crypto.subtle.digest("SHA-256", payload));
    names.push("content-type", "content-length", "x-content-sha256");
  }
  const signingString = names
    .map((name) =>
      name === "(request-target)"
        ? `(request-target): ${verb.toLowerCase()} ${target.pathname}${target.search}`
        : `${name}: ${headers[name]}`,
    )
    .join("\n");
  const signature = base64(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(credentials.privateKey), encoder.encode(signingString)),
  );
  headers.authorization =
    `Signature version="1",keyId="${keyId(credentials)}",algorithm="rsa-sha256",` +
    `headers="${names.join(" ")}",signature="${signature}"`;
  return headers;
}

export type Service = "iaas" | "identity";

export function endpoint(service: Service, region: string): string {
  const r = region.trim();
  if (!/^[a-z]+-[a-z]+-\d+$/.test(r)) throw new Error(`"${region}" is not an OCI region identifier such as eu-milan-1.`);
  return service === "identity" ? `https://identity.${r}.oci.oraclecloud.com` : `https://iaas.${r}.oraclecloud.com`;
}

export type OciRequest = {
  service: Service;
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  ifMatch?: string;
};

export type OciResponse = { data: unknown; etag?: string; nextPage?: string; requestId?: string };

export async function ociRequest(
  credentials: OciCredentials,
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
  request: OciRequest,
): Promise<OciResponse> {
  const url = new URL(`${endpoint(request.service, credentials.region)}/20160918${request.path}`);
  for (const [name, value] of Object.entries(request.query ?? {}))
    if (value !== undefined && value !== "") url.searchParams.set(name, String(value));
  const body = request.body === undefined ? undefined : JSON.stringify(request.body);
  const signed = await signedHeaders(credentials, request.method, url.toString(), body);
  // Host is set by the runtime from the URL, and content-length from the body; both equal the signed values.
  const { host: _host, "content-length": _length, ...headers } = signed;
  const response = await fetcher(url.toString(), {
    method: request.method,
    signal,
    body,
    headers: { ...headers, accept: "application/json", ...(request.ifMatch ? { "if-match": request.ifMatch } : {}) },
  });
  const text = await response.text();
  const requestId = response.headers.get("opc-request-id") ?? undefined;
  if (!response.ok) {
    let detail = text.slice(0, 500);
    try {
      const parsed = JSON.parse(text) as { code?: string; message?: string };
      detail = `${parsed.code ?? "Error"}: ${parsed.message ?? ""}`;
    } catch {}
    throw new Error(
      `OCI ${request.method} ${url.pathname} failed with ${response.status} ${detail}` +
        (requestId ? ` (opc-request-id ${requestId})` : ""),
    );
  }
  return {
    data: text === "" ? null : JSON.parse(text),
    etag: response.headers.get("etag") ?? undefined,
    nextPage: response.headers.get("opc-next-page") ?? undefined,
    requestId,
  };
}

/**
 * A fetch that signs every request to `origin` with the API key, replacing any Authorization header the caller
 * set; other requests pass through unsigned. Used for the identity-domain API, which accepts OCI request
 * signatures as well as OAuth tokens. The body is read as text, which covers the API's JSON and SCIM bodies.
 */
export function signingFetch(credentials: OciCredentials, origin: string, fetcher: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== origin) return fetcher(request);
    const method = request.method.toUpperCase();
    const body = method === "POST" || method === "PUT" || method === "PATCH" ? await request.text() : undefined;
    const contentType = request.headers.get("content-type") ?? "application/json";
    const signed = await signedHeaders(credentials, method, request.url, body, undefined, contentType);
    const { host: _host, "content-length": _length, ...rest } = signed;
    const headers = new Headers(request.headers);
    headers.delete("authorization");
    for (const [name, value] of Object.entries(rest)) headers.set(name, value);
    return fetcher(request.url, { method, headers, body, signal: request.signal });
  }) as typeof fetch;
}
