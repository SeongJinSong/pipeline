/**
 * 자동 머지에서 멈출 변경인지 바뀐 파일로 판단한다 (docs/plans/0033).
 * 요청 문장의 낱말(tracking.ts assessRisk)은 놓칠 수 있어, 실제로 바뀐 경로와 줄을 본다.
 * 헷갈리면 멈추는 쪽이다: 잘못 멈추면 버튼 한 번이지만, 잘못 넘기면 운영 DB·로그인이 바뀐다.
 */
export interface PrFile {
  filename: string;
  previous?: string;
  /** 바뀐 줄 수 */
  changes: number;
  /** GitHub 가 큰 변경·이진 파일에는 주지 않는다 */
  patch?: string;
}

const DOCS = /(^|\/)docs?\/|\.(md|mdx|txt)$/i;
const TESTS = /(^|\/)(tests?|__tests__|qa|testdata)\/|\.(test|spec)\.[a-z]+$/i;
const ASSETS = /\.(png|jpe?g|gif|webp|svg|ico|ttf|otf|woff2?|mp3|mp4|wav)$/i;
const LOCKS = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;
/** 화면 쪽 코드: 로그인 화면은 경로로, 나머지 줄 내용은 보지 않는다 (서버가 막는다) */
const CLIENT = /^(mobile|web|site|ios|android)\//;

const PATH_RULES: Array<[RegExp, string]> = [
  [/(^|\/)migrations?\/|\.sql$|schema\.prisma$/, "DB 구조"],
  [/(^|[/._-])(auth|login|logout|signin|signup|sessions?|oauth|kakao|apple|google|accounts?|withdraw(al)?|passwords?|permissions?)([/._-]|$)/, "로그인·탈퇴"],
  [/(^|[/._-])(legal|privacy|terms|polic(y|ies)|consents?|agreements?)([/._-]|$)/, "약관·개인정보"],
  [/^\.github\/|^infra\/|(^|\/)\.env|(^|\/)dockerfile/, "배포 설정"],
];

const LINE_RULES: Array<[RegExp, string]> = [
  [/\b(delete\s+from|drop\s+(table|column|index)|truncate|alter\s+table|create\s+table)\b/i, "DB 구조·데이터 삭제"],
  [/authoriz|bearer|\bsessions?\b|token|password|withdraw|log(in|out)\b/i, "로그인·탈퇴"],
];

const kebab = (path: string) => path.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
const changedLines = (patch: string) => patch.split("\n").filter((l) => /^[+-]/.test(l));

/** 멈출 이유들. 비어 있으면 자동으로 머지해도 되는 변경 */
export function riskyFiles(files: PrFile[]): string[] {
  const out = new Map<string, string>();
  for (const f of files) {
    const paths = [f.filename, ...(f.previous ? [f.previous] : [])];
    if (paths.every((p) => DOCS.test(p) || TESTS.test(p) || ASSETS.test(p) || LOCKS.test(p))) continue;
    let hit = PATH_RULES.find(([re]) => paths.some((p) => re.test(kebab(p))))?.[1];
    if (!hit && !paths.every((p) => CLIENT.test(p))) {
      if (f.patch === undefined && f.changes > 0) hit = "변경이 커서 내용을 확인하지 못함";
      else hit = LINE_RULES.find(([re]) => changedLines(f.patch ?? "").some((l) => re.test(l)))?.[1];
    }
    if (hit && !out.has(hit)) out.set(hit, f.filename);
  }
  return [...out].map(([why, file]) => `${why} (\`${file}\`)`);
}

/** 이 폴더 아래 코드가 바뀌었나 (문서만 바뀐 것은 뺀다) */
export function touches(files: PrFile[], dir: string): boolean {
  return files.some((f) => [f.filename, f.previous ?? ""].some((p) => p.startsWith(`${dir}/`) && !DOCS.test(p)));
}

/** 앱 업데이트로는 안 되고 새 빌드가 필요한 변경 */
export function needsNewBuild(files: PrFile[]): boolean {
  return files.some((f) => /^mobile\/(package\.json|app\.json|app\.config\.\w+|eas\.json|google-services\.json|GoogleService-Info\.plist|plugins\/|ios\/|android\/)/.test(f.filename));
}

/** 검사할 코드가 바뀐 최상위 폴더. 폴더에 package.json 이 없으면 루트("")로 본다 */
export function codeFiles(files: PrFile[]): string[] {
  return files.map((f) => f.filename).filter((p) => !DOCS.test(p) && !ASSETS.test(p));
}
