import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * App Store Connect API (docs/plans/0025). 키는 파피 서버에만 둔다: `.env` `ASC_KEYS=<키ID>:<발급자ID>,...`,
 * 키 파일은 `ASC_KEY_DIR/AuthKey_<키ID>.p8`. 앱마다 그 앱을 볼 수 있는 키를 골라 쓴다 (개인·회사 개발자 계정이 섞여 있어서).
 * 코드 수정 에이전트에는 이 키를 주지 않는다.
 */
export interface AscKey {
  keyId: string;
  issuerId: string;
  privateKey: string;
}

export const ASC_BASE = "https://api.appstoreconnect.apple.com";

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** ES256 JWT (20분이 최대. 여유 있게 15분) */
export function ascToken(key: AscKey, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const head = b64url(JSON.stringify({ alg: "ES256", kid: key.keyId, typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: key.issuerId, iat, exp: iat + 15 * 60, aud: "appstoreconnect-v1" }));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: createPrivateKey(key.privateKey), dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64url(sig)}`;
}

/** `ASC_KEYS` 와 키 폴더에서 키를 읽는다. 파일이 없는 키는 건너뛰고 이유를 돌려준다 */
export async function loadAscKeys(cfg: { ASC_KEYS: string[]; ASC_KEY_DIR: string }): Promise<{ keys: AscKey[]; problems: string[] }> {
  const keys: AscKey[] = [];
  const problems: string[] = [];
  for (const entry of cfg.ASC_KEYS) {
    const [keyId, issuerId] = entry.split(":").map((s) => s.trim());
    if (!keyId || !issuerId) {
      problems.push(`\`ASC_KEYS\` 의 \`${entry.slice(0, 12)}\` 는 \`키ID:발급자ID\` 모양이 아니에요`);
      continue;
    }
    const file = join(cfg.ASC_KEY_DIR, `AuthKey_${keyId}.p8`);
    const privateKey = await readFile(file, "utf8").catch(() => undefined);
    if (!privateKey) problems.push(`키 파일 \`${file}\` 이 없어요`);
    else keys.push({ keyId, issuerId, privateKey });
  }
  return { keys, problems };
}

export interface AscResource {
  type: string;
  id: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: { type: string; id: string } | Array<{ type: string; id: string }> | null }>;
}

export interface AscDoc {
  data: AscResource | AscResource[] | null;
  included?: AscResource[];
  links?: { next?: string };
}

export class AscError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    readonly details: string,
  ) {
    super(`App Store Connect ${status} ${method} ${path}${details ? `: ${details}` : ""}`);
    this.name = "AscError";
  }
}

export interface UploadOperation {
  method: string;
  url: string;
  offset: number;
  length: number;
  requestHeaders?: Array<{ name: string; value: string }>;
}

type Fetch = typeof fetch;

export class AscClient {
  private token?: { value: string; at: number };

  constructor(
    readonly key: AscKey,
    private readonly fetchImpl: Fetch = fetch,
    private readonly base = ASC_BASE,
  ) {}

  private auth(): string {
    const now = Date.now();
    if (!this.token || now - this.token.at > 10 * 60 * 1000) this.token = { value: ascToken(this.key, now), at: now };
    return this.token.value;
  }

  async request(method: string, path: string, body?: unknown): Promise<AscDoc | undefined> {
    const res = await this.fetchImpl(path.startsWith("http") ? path : `${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.auth()}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      let details = text.slice(0, 300);
      try {
        const errors = (JSON.parse(text) as { errors?: Array<{ title?: string; detail?: string }> }).errors ?? [];
        if (errors.length) details = errors.map((e) => e.detail ?? e.title).join(" / ").slice(0, 500);
      } catch {
        /* 본문이 JSON 이 아니면 그대로 */
      }
      throw new AscError(res.status, method, path.replace(this.base, ""), details);
    }
    return text ? (JSON.parse(text) as AscDoc) : undefined;
  }

  get = (path: string) => this.request("GET", path) as Promise<AscDoc>;
  post = (path: string, body: unknown) => this.request("POST", path, body) as Promise<AscDoc>;
  patch = (path: string, body: unknown) => this.request("PATCH", path, body);
  del = (path: string) => this.request("DELETE", path);

  /** 목록 (data 배열). next 링크를 따라 최대 pages 쪽 */
  async list(path: string, pages = 5): Promise<AscResource[]> {
    const out: AscResource[] = [];
    let next: string | undefined = path;
    for (let i = 0; next && i < pages; i++) {
      const doc: AscDoc = await this.get(next);
      out.push(...(Array.isArray(doc.data) ? doc.data : doc.data ? [doc.data] : []));
      next = doc.links?.next;
    }
    return out;
  }

  /** 예약한 업로드 조각을 올린다 (애플이 준 주소, 인증 헤더 없이) */
  async upload(ops: UploadOperation[], data: Buffer): Promise<void> {
    for (const op of ops) {
      const headers = Object.fromEntries((op.requestHeaders ?? []).map((h) => [h.name, h.value]));
      const res = await this.fetchImpl(op.url, { method: op.method, headers, body: new Uint8Array(data.subarray(op.offset, op.offset + op.length)) });
      if (!res.ok) throw new AscError(res.status, op.method, "(업로드)", (await res.text()).slice(0, 200));
    }
  }
}

export const md5 = (data: Buffer) => createHash("md5").update(data).digest("hex");

/** 이 앱(App Store Connect 앱 번호)을 볼 수 있는 키의 클라이언트. 없으면 undefined */
export async function clientForApp(keys: AscKey[], ascAppId: string, fetchImpl: Fetch = fetch): Promise<AscClient | undefined> {
  for (const key of keys) {
    const c = new AscClient(key, fetchImpl);
    try {
      await c.get(`/v1/apps/${encodeURIComponent(ascAppId)}?fields[apps]=bundleId`);
      return c;
    } catch (err) {
      if (err instanceof AscError && (err.status === 401 || err.status === 403 || err.status === 404)) continue;
      throw err;
    }
  }
  return undefined;
}
