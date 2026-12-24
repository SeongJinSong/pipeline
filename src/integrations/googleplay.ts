import { createSign } from "node:crypto";
import { openAsBlob } from "node:fs";

/**
 * Google Play Developer API (docs/plans/0034). 비공개 테스트(alpha) 트랙에 AAB 를 올리는 것만 한다.
 * 키는 파피 서버의 GOOGLE_PLAY_KEY_FILE. 코드 수정 에이전트에는 주지 않는다.
 */
const API = "https://androidpublisher.googleapis.com";
/** Play Console 의 기본 비공개 테스트 트랙 이름. 프로덕션은 여기서 다루지 않는다 */
export const CLOSED_TRACK = "alpha";

export class PlayError extends Error {
  constructor(
    readonly status: number,
    readonly details: string,
  ) {
    super(`Google Play ${status}: ${details}`);
    this.name = "PlayError";
  }
}

export interface PlayKey {
  client_email: string;
  private_key: string;
}

export class PlayClient {
  private token?: string;

  constructor(
    private readonly key: PlayKey,
    private readonly packageName: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async auth(): Promise<string> {
    if (this.token) return this.token;
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const iat = Math.floor(Date.now() / 1000);
    const head = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: this.key.client_email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 })}`;
    const assertion = `${head}.${createSign("RSA-SHA256").update(head).sign(this.key.private_key, "base64url")}`;
    const res = await this.fetchImpl("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }) });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
    if (!res.ok || !body.access_token) throw new PlayError(res.status, `구글 로그인 실패 ${body.error_description ?? ""}`.trim());
    return (this.token = body.access_token);
  }

  private async call<T>(method: string, path: string, body?: BodyInit, type?: string): Promise<T> {
    const res = await this.fetchImpl(`${API}${path}`, { method, headers: { authorization: `Bearer ${await this.auth()}`, ...(type ? { "content-type": type } : {}) }, body });
    const text = await res.text();
    if (!res.ok) {
      let details = text.slice(0, 300);
      try {
        details = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? details;
      } catch {
        /* JSON 이 아니면 그대로 */
      }
      throw new PlayError(res.status, details);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  /**
   * 비공개 테스트에 출시한다. file 이 없으면 Play 에 이미 있는 가장 새 파일을 쓴다.
   * needsReview: 구글 규칙상 사람이 Play Console 에서 '검토를 위해 전송'을 눌러야 한다.
   */
  async releaseClosed(file?: string): Promise<{ versionCode: number; needsReview: boolean }> {
    const app = `/androidpublisher/v3/applications/${encodeURIComponent(this.packageName)}/edits`;
    const edit = await this.call<{ id: string }>("POST", app, "{}", "application/json");
    try {
      let versionCode: number;
      if (file) {
        // 파일을 통째로 메모리에 올리지 않는다 (작은 공용 서버)
        const up = await this.call<{ versionCode: number }>("POST", `/upload${app}/${edit.id}/bundles?uploadType=media`, await openAsBlob(file), "application/octet-stream");
        versionCode = up.versionCode;
      } else {
        const { bundles = [] } = await this.call<{ bundles?: Array<{ versionCode: number }> }>("GET", `${app}/${edit.id}/bundles`);
        if (!bundles.length) throw new Error("Play 에 올라간 AAB 가 없어요");
        versionCode = Math.max(...bundles.map((b) => b.versionCode));
      }
      const track = JSON.stringify({ track: CLOSED_TRACK, releases: [{ versionCodes: [String(versionCode)], status: "completed" }] });
      await this.call("PUT", `${app}/${edit.id}/tracks/${CLOSED_TRACK}`, track, "application/json");
      try {
        await this.call("POST", `${app}/${edit.id}:commit`);
        return { versionCode, needsReview: false };
      } catch (err) {
        if (!(err instanceof PlayError) || !/changesNotSentForReview/.test(err.details)) throw err;
        await this.call("POST", `${app}/${edit.id}:commit?changesNotSentForReview=true`);
        return { versionCode, needsReview: true };
      }
    } catch (err) {
      // 끝내지 않은 편집은 지운다. 못 지워도 구글이 나중에 없앤다
      await this.call("DELETE", `${app}/${edit.id}`).catch(() => undefined);
      throw err;
    }
  }
}
