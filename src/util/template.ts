import { appendFile, cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const TEMPLATE_DIR = new URL("../../templates/app/", import.meta.url).pathname;
/** 앱인토스(토스 미니앱)로도 내는 앱에 덧씌우는 파일 */
export const TOSS_TEMPLATE_DIR = new URL("../../templates/toss/", import.meta.url).pathname;
/** 백엔드를 기존 EC2 + shared-postgres 에 올리는 앱에 덧씌우는 파일 (docs/plans/0008) */
export const EC2_TEMPLATE_DIR = new URL("../../templates/ec2/", import.meta.url).pathname;

/** 휴대폰 앱 시작 코드 (Expo + 공통 키트). EC2 앱 레포에 mobile-kit/ 으로 넣는다 (docs/plans/0035) */
export const MOBILE_KIT_DIR = new URL("../../templates/mobile/kit/", import.meta.url).pathname;

/** 백엔드 없음 / AWS Lambda + DynamoDB (Terraform) / 기존 EC2 + shared-postgres */
export type BackendKind = "none" | "lambda" | "ec2";
/** 템플릿이 넣는 앱인토스 SDK 버전 (ait deploy 는 1.4.0 이상 필요) */
export const APPS_IN_TOSS_SDK_VERSION = "^3.11.0";

export type TemplateVars = Record<string, string>;

export function render(text: string, vars: TemplateVars): string {
  return text.replace(/__([A-Z0-9_]+)__/g, (m, key: string) => (key in vars ? vars[key] : m));
}

/** 템플릿을 dest로 복사하고 __KEY__ 자리표시자를 채운다. */
export async function renderTemplate(
  dest: string,
  vars: TemplateVars,
  { backend, withToss = false }: { backend: BackendKind; withToss?: boolean },
): Promise<void> {
  await cp(TEMPLATE_DIR, dest, { recursive: true });
  if (withToss) await addTossOverlay(dest);
  if (backend !== "lambda") {
    for (const p of ["backend", "infra", ".github/workflows/backend.yml"]) {
      await rm(join(dest, p), { recursive: true, force: true });
    }
  }
  if (backend === "ec2") await addEc2Overlay(dest);
  // 토스 미니앱은 웹으로만 낸다
  if (backend === "ec2" && !withToss) await cp(MOBILE_KIT_DIR, join(dest, "mobile-kit"), { recursive: true });
  if (vars.APP_SLUG) vars = { APP_ID: appIdSegment(vars.APP_SLUG), ...vars };
  // 소개 문구에 따옴표나 줄바꿈이 있어도 app.json·legal.json 이 깨지지 않게
  const jsonVars = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, JSON.stringify(v).slice(1, -1)]));
  for (const file of await walk(dest)) {
    const text = await readFile(file, "utf8");
    const out = render(text, file.endsWith(".json") ? jsonVars : vars);
    if (out !== text) await writeFile(file, out);
  }
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

/**
 * 앱인토스 미니앱용 파일을 얹는다: apps-in-toss.config.ts, 정적 내보내기 next.config.ts,
 * docs/apps-in-toss.md, package.json 의 build:ait 스크립트와 SDK 의존성, CLAUDE.md/README 안내.
 */
async function addTossOverlay(dest: string): Promise<void> {
  await cp(join(TOSS_TEMPLATE_DIR, "web"), join(dest, "web"), { recursive: true });
  await cp(join(TOSS_TEMPLATE_DIR, "docs"), join(dest, "docs"), { recursive: true });
  await appendFile(join(dest, "CLAUDE.md"), await readFile(join(TOSS_TEMPLATE_DIR, "CLAUDE.toss.md"), "utf8"));
  await appendFile(join(dest, "README.md"), await readFile(join(TOSS_TEMPLATE_DIR, "README.toss.md"), "utf8"));

  const pkgPath = join(dest, "web/package.json");
  const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
  pkg.scripts = { ...pkg.scripts, "build:ait": "AIT_EXPORT=1 next build && ait build" };
  pkg.dependencies = { ...pkg.dependencies, "@apps-in-toss/web-framework": APPS_IN_TOSS_SDK_VERSION };
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

  const ignore = join(dest, ".gitignore");
  await appendFile(ignore, "\n# 앱인토스 번들\n*.ait\nweb/out/\n");
}

/** 기존 EC2 + shared-postgres 백엔드: backend/ 서버 골격, CLAUDE.md/README 안내 */
async function addEc2Overlay(dest: string): Promise<void> {
  await cp(join(EC2_TEMPLATE_DIR, "backend"), join(dest, "backend"), { recursive: true });
  await appendFile(join(dest, "CLAUDE.md"), await readFile(join(EC2_TEMPLATE_DIR, "CLAUDE.ec2.md"), "utf8"));
  await appendFile(join(dest, "README.md"), await readFile(join(EC2_TEMPLATE_DIR, "README.ec2.md"), "utf8"));
  await appendFile(join(dest, ".gitignore"), "\n# 백엔드\nbackend/node_modules/\n");
  // 약관 정보는 서버가 띄우니 backend/ 안에 둔다 (배포는 backend/ 만 올린다, docs/plans/0023)
  const legal = JSON.parse(await readFile(join(dest, "legal.json"), "utf8"));
  legal.processors = [
    { name: "Amazon Web Services (서울 리전)", purpose: "서버와 데이터베이스 운영" },
    { name: "Cloudflare", purpose: "API 접속 경로(터널) 운영" },
    ...(legal.processors ?? []),
  ];
  await writeFile(join(dest, "backend/legal.json"), `${JSON.stringify(legal, null, 2)}\n`);
  await rm(join(dest, "legal.json"));
}

/** 앱 식별자 kr.<여기>.app. 안드로이드는 - 와 숫자로 시작하는 이름을 받지 않는다 */
export const appIdSegment = (slug: string) => slug.replace(/[^a-z0-9]/g, "").replace(/^(?=\d)/, "app");

/** shared-postgres 의 앱 DB·사용자 이름: app_<slug, - 는 _> (deploy/provision-app-db.sh 와 같은 규칙) */
export const appDbName = (slug: string) => `app_${slug.replace(/-/g, "_")}`;
