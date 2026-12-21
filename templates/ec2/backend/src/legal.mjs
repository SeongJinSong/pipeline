// 약관·개인정보처리방침·계정 삭제 안내·고객 지원 페이지 (파피 템플릿, pipeline docs/plans/0023)
// 내용은 모두 backend/legal.json 에서 읽는다. 상호·대표자·문의 이메일·수집 항목은 그 파일만 고친다.
// 앱은 이 주소를 앱 안 브라우저로 열고, 스토어에는 /privacy·/support(App Store 지원 URL)·/account-deletion(Play) 주소를 넣는다.
import { readFile } from "node:fs/promises";

const LEGAL_FILE = new URL("../legal.json", import.meta.url);
export const LEGAL_PATHS = ["/terms", "/privacy", "/account-deletion", "/support"];

let cached;
async function loadLegal() {
  cached ??= JSON.parse(await readFile(LEGAL_FILE, "utf8"));
  return cached;
}

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function page(title, legal, body) {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(legal.appName)}</title>
<style>
body{margin:0;font:16px/1.7 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;color:#222;background:#fff}
main{max-width:720px;margin:0 auto;padding:24px 20px 64px}
h1{font-size:24px;margin:8px 0 4px}h2{font-size:18px;margin:28px 0 8px}
p,li{margin:6px 0}.meta{color:#666;font-size:14px}
table{border-collapse:collapse;width:100%;font-size:15px}th,td{border:1px solid #ddd;padding:8px;text-align:left;vertical-align:top}th{background:#f6f6f6}
a{color:#2b6cb0}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}th{background:#222}th,td{border-color:#444}.meta{color:#aaa}a{color:#90cdf4}}
</style></head>
<body><main><h1>${esc(title)}</h1><p class="meta">${esc(legal.appName)} · 시행일 ${esc(legal.effectiveDate)}</p>
${body}
<h2>문의</h2><p>${esc(legal.company)} (대표자 ${esc(legal.owner)}) · <a href="mailto:${esc(legal.email)}">${esc(legal.email)}</a></p>
</main></body></html>`;
}

function terms(l) {
  return page(
    "서비스 이용약관",
    l,
    `<h2>1. 목적</h2><p>이 약관은 ${esc(l.company)}(이하 "회사")가 제공하는 ${esc(l.appName)}(이하 "서비스")를 이용하는 조건과 절차, 회사와 이용자의 권리·의무를 정합니다.</p>
<h2>2. 계정</h2><p>이용자는 회사가 정한 방법(소셜 로그인 등)으로 가입합니다. 계정은 본인만 사용해야 하며, 다른 사람의 정보로 가입해서는 안 됩니다.</p>
<h2>3. 이용자의 의무</h2><ul><li>법령과 이 약관을 지키고, 다른 이용자나 제3자의 권리를 침해하지 않습니다.</li><li>서비스를 비정상적으로 이용하거나 운영을 방해하지 않습니다.</li><li>이용자가 올린 내용의 책임은 이용자에게 있습니다.</li></ul>
<h2>4. 서비스의 제공과 변경</h2><p>회사는 서비스를 계속 제공하도록 노력합니다. 점검·장애·운영상 필요로 서비스 일부를 바꾸거나 멈출 수 있으며, 중요한 변경은 앱 안에서 미리 알립니다.</p>
<h2>5. 탈퇴와 이용 제한</h2><p>이용자는 언제든지 ${esc(l.deletion?.inApp ?? "앱 안 회원 탈퇴")}에서 탈퇴할 수 있습니다. 이용자가 이 약관을 어기면 회사는 이용을 제한할 수 있습니다.</p>
<h2>6. 책임의 제한</h2><p>회사는 천재지변, 이용자의 잘못, 회사의 고의·과실이 없는 장애로 생긴 손해에 대해 책임지지 않습니다. 무료로 제공하는 서비스의 손해는 법령이 정한 경우에만 책임집니다.</p>
<h2>7. 약관의 변경</h2><p>약관을 바꿀 때는 시행 7일 전(이용자에게 불리하면 30일 전)부터 앱 안에서 알립니다.</p>
<h2>8. 준거법</h2><p>이 약관은 대한민국 법을 따르며, 분쟁은 민사소송법이 정한 법원에서 해결합니다.</p>`,
  );
}

function privacy(l) {
  const rows = (l.collected ?? [])
    .map((c) => `<tr><td>${esc(c.item)}</td><td>${esc(c.purpose)}</td><td>${esc(c.retention)}</td></tr>`)
    .join("");
  const collected = rows
    ? `<table><tr><th>항목</th><th>목적</th><th>보관 기간</th></tr>${rows}</table>`
    : "<p>지금은 개인정보를 수집하지 않습니다.</p>";
  const procs = (l.processors ?? []).map((p) => `<li>${esc(p.name)}: ${esc(p.purpose)}</li>`).join("");
  return page(
    "개인정보처리방침",
    l,
    `<p>${esc(l.company)}(이하 "회사")는 「개인정보 보호법」에 따라 이용자의 개인정보를 보호하고, 관련 고충을 빠르게 처리하기 위해 이 방침을 둡니다.</p>
<h2>1. 수집하는 개인정보와 목적, 보관 기간</h2>${collected}
<h2>2. 처리 위탁과 제3자 제공</h2>${procs ? `<p>서비스 운영을 위해 아래 업체에 처리를 맡깁니다.</p><ul>${procs}</ul>` : "<p>처리를 맡기는 업체가 없습니다.</p>"}<p>법령에 근거가 있거나 이용자가 동의한 경우가 아니면 개인정보를 제3자에게 제공하지 않습니다.</p>
<h2>3. 파기</h2><p>${esc(l.deletion?.removed ?? "탈퇴하면 개인정보를 지체 없이 파기합니다.")} ${esc(l.deletion?.kept ?? "")}</p>
<h2>4. 이용자의 권리</h2><p>이용자는 언제든지 자신의 개인정보를 열람·정정·삭제하거나 처리 정지를 요구할 수 있습니다. 앱의 ${esc(l.deletion?.inApp ?? "회원 탈퇴")}에서 바로 탈퇴할 수 있고, 아래 이메일로도 요청할 수 있습니다.</p>
<h2>5. 개인정보 보호책임자</h2><p>${esc(l.owner)} · <a href="mailto:${esc(l.email)}">${esc(l.email)}</a></p>
<h2>6. 방침의 변경</h2><p>이 방침을 바꾸면 시행 7일 전부터 앱 안에서 알립니다.</p>`,
  );
}

function accountDeletion(l) {
  return page(
    "계정 삭제 안내",
    l,
    `<h2>앱에서 삭제하기</h2><p>${esc(l.appName)} 앱을 열고 <b>${esc(l.deletion?.inApp ?? "더보기 › 회원 탈퇴")}</b>를 누르면 바로 삭제됩니다.</p>
<h2>앱을 쓸 수 없을 때</h2><p>가입한 계정(카카오·애플·구글 등)과 함께 <a href="mailto:${esc(l.email)}?subject=${encodeURIComponent(`${l.appName} 계정 삭제 요청`)}">${esc(l.email)}</a>로 삭제를 요청해 주세요. 본인 확인 뒤 7일 안에 삭제합니다.</p>
<h2>삭제되는 것</h2><p>${esc(l.deletion?.removed ?? "")}</p><p>${esc(l.deletion?.kept ?? "")}</p>`,
  );
}

function support(l) {
  return page(
    "고객 지원",
    l,
    `<p>${esc(l.appName)} 이용 중 궁금한 점이나 불편한 점은 아래 이메일로 보내 주세요. 영업일 기준 3일 안에 답장드립니다.</p>
<h2>자주 묻는 질문</h2><ul><li><b>계정을 지우고 싶어요.</b> ${esc(l.deletion?.inApp ?? "앱 › 더보기 › 회원 탈퇴")}에서 바로 지울 수 있습니다. <a href="/account-deletion">계정 삭제 안내</a></li><li><b>개인정보는 어떻게 처리되나요?</b> <a href="/privacy">개인정보처리방침</a>을 확인해 주세요.</li><li><b>이용 조건이 궁금해요.</b> <a href="/terms">서비스 이용약관</a>을 확인해 주세요.</li></ul>
<h2>Support (English)</h2><p>For help with ${esc(l.appName)}, email <a href="mailto:${esc(l.email)}">${esc(l.email)}</a>. We reply within 3 business days.</p>`,
  );
}

const RENDER = { "/terms": terms, "/privacy": privacy, "/account-deletion": accountDeletion, "/support": support };

/** legal.json 내용으로 페이지 HTML 을 만든다 (시험용으로 따로 둔다) */
export function renderLegal(path, legal) {
  const fn = RENDER[path];
  return fn ? fn(legal) : undefined;
}

/** GET /terms, /privacy, /account-deletion, /support 이면 HTML 로 답하고 true */
export async function handleLegal(req, res, url) {
  if (req.method !== "GET" || !RENDER[url.pathname]) return false;
  const html = renderLegal(url.pathname, await loadLegal());
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" });
  res.end(html);
  return true;
}
