/**
 * Expo(EAS) API 최소 클라이언트. eas-cli 를 서버에서 돌리지 않고(앱 레포 코드를 토큰과 함께 실행하지 않게)
 * eas-cli 28.5.0 이 쓰는 것과 같은 GraphQL 질의만 보낸다 (docs/plans/0022).
 */
interface GraphQLReply {
  data?: Record<string, any> | null;
  errors?: Array<{ message?: string; extensions?: { errorCode?: string } }>;
}

export class ExpoClient {
  constructor(
    private token: string,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private async call(query: string, variables: Record<string, unknown>): Promise<GraphQLReply> {
    const res = await this.fetchFn("https://api.expo.dev/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => undefined)) as GraphQLReply | undefined;
    if (!body || (!res.ok && !body.errors?.length)) throw new Error(`Expo API 오류 (HTTP ${res.status})`);
    return body;
  }

  private fail(errors: GraphQLReply["errors"]): Error {
    const text = (errors ?? []).map((e) => e.message ?? "").join(" / ") || "알 수 없는 오류";
    return new Error(`Expo API 오류: ${text.split(this.token).join("***").slice(0, 400)}`);
  }

  async findProject(account: string, slug: string): Promise<string | null> {
    const { data, errors } = await this.call(
      `query AppByFullNameQuery($fullName: String!) { app { byFullName(fullName: $fullName) { id } } }`,
      { fullName: `@${account}/${slug}` },
    );
    if (errors?.length) {
      if (errors.every((e) => e.extensions?.errorCode === "EXPERIENCE_NOT_FOUND")) return null;
      throw this.fail(errors);
    }
    return data?.app?.byFullName?.id ?? null;
  }

  /** 있으면 그 프로젝트, 없으면 만든다 (다시 불러도 두 개가 되지 않는다) */
  async ensureProject(account: string, slug: string): Promise<string> {
    const existing = await this.findProject(account, slug);
    if (existing) return existing;
    const found = await this.call(`query AccountByName($accountName: String!) { account { byName(accountName: $accountName) { id } } }`, {
      accountName: account,
    });
    if (found.errors?.length) throw this.fail(found.errors);
    const accountId = found.data?.account?.byName?.id;
    if (!accountId) throw new Error(`Expo 계정 ${account} 을 찾지 못했어요. 토큰이 이 계정 것인지 확인해 주세요.`);
    const made = await this.call(`mutation CreateAppMutation($appInput: AppInput!) { app { createApp(appInput: $appInput) { id } } }`, {
      appInput: { accountId, projectName: slug },
    });
    if (made.errors?.length) throw this.fail(made.errors);
    const id = made.data?.app?.createApp?.id;
    if (!id) throw new Error("Expo 프로젝트를 만들었지만 ID 를 받지 못했어요.");
    return id;
  }

  /** TestFlight 제출이 끝난 기록에서 App Store Connect 앱 번호. 아직 없으면 null */
  async findAscAppId(projectId: string): Promise<string | null> {
    const { data, errors } = await this.call(
      `query GetAllSubmissionsForApp($appId: String!, $offset: Int!, $limit: Int!, $status: SubmissionStatus, $platform: AppPlatform) {
        app { byId(appId: $appId) { id submissions(filter: { status: $status, platform: $platform }, offset: $offset, limit: $limit) { id iosConfig { ascAppIdentifier } } } }
      }`,
      { appId: projectId, offset: 0, limit: 10, status: "FINISHED", platform: "IOS" },
    );
    if (errors?.length) throw this.fail(errors);
    const list = (data?.app?.byId?.submissions ?? []) as Array<{ iosConfig?: { ascAppIdentifier?: string } | null }>;
    const id = list.map((s) => s.iosConfig?.ascAppIdentifier).find((v) => v && /^\d+$/.test(v));
    return id ?? null;
  }
}
