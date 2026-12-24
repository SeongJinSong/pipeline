#!/usr/bin/env bash
# 앱 백엔드를 읽기만 하는 스크립트 (docs/plans/0032). 봇(pipeline)이 sudo 로 부른다.
# ops-setup.sh 가 /usr/local/sbin/pipeline-app-ops 로 복사한다 (봇이 고칠 수 없게 root 소유).
#
#   pipeline-app-ops stats <slug>                    표마다 개수·최근 접속 (개수만, 줄 내용은 안 나옴)
#   pipeline-app-ops logs <slug> <분> <최대 줄 수>   서버 상태 + 최근 로그 (비밀값·개인정보를 가린 뒤)
set -euo pipefail

die() { echo "❌ $*" >&2; exit 1; }
CMD=${1:-} SLUG=${2:-}
[[ $SLUG =~ ^[a-z0-9][a-z0-9-]{0,40}$ ]] || die "slug 형식이 아니에요"

# 로그에서 가릴 것. 봇에는 가린 줄만 넘어간다
mask() {
  sed -E \
    -e 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/<이메일>/g' \
    -e 's/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)?/<토큰>/g' \
    -e 's/(xox[a-z]-|xapp-|sk-|ghp_|github_pat_|ExponentPushToken\[)[A-Za-z0-9_-]+\]?/<토큰>/g' \
    -e 's/([Bb]earer|[Bb]asic) +[A-Za-z0-9._~+\/=-]+/\1 <토큰>/g' \
    -e 's#([a-z][a-z0-9+.-]*://)[^/@[:space:]]+@#\1<비밀>@#g' \
    -e 's/([?&][A-Za-z0-9_.-]+)=[^&[:space:]"'"'"']*/\1=<값>/g' \
    -e "s/((password|passwd|secret|token|api_?key|authorization|cookie|code)[\"']?[[:space:]]*[:=][[:space:]]*[\"']?)[^\"',[:space:]}]+/\1<비밀>/Ig" \
    -e 's/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/<번호>/g' \
    -e 's/(\+82[- ]?|0)1[016789][- ]?[0-9]{3,4}[- ]?[0-9]{4}/<전화번호>/g' \
    -e 's/\b[0-9]{1,3}(\.[0-9]{1,3}){3}\b/<IP>/g' \
    -e 's/[A-Za-z0-9_-]{32,}/<긴 값>/g'
}

# 테스트에서 가리기만 따로 확인한다 (root 필요 없음)
if [[ $CMD == mask ]]; then mask; exit 0; fi
[[ $EUID -eq 0 ]] || die "root 로 실행해야 해요 (sudo)"

case $CMD in
  stats)
    [[ $# -eq 2 ]] || die "사용법: pipeline-app-ops stats <slug>"
    CONN=/etc/pipeline-apps-ro/$SLUG
    [[ -f $CONN ]] || die "읽기 전용 DB 계정이 아직 없어요 (deploy/README.md '앱 상태 읽기')"
    # 비밀번호가 프로세스 목록에 보이지 않게 환경변수로만 넘긴다
    set -a
    # shellcheck source=/dev/null
    source "$CONN" # PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD PGSSLMODE
    set +a
    # 권한이 열린 열만 세므로, 무엇을 볼 수 있는지는 ops-setup.sh 의 GRANT 가 정한다
    psql -X -qAt -F ' ' -v ON_ERROR_STOP=1 <<'SQL'
SET default_transaction_read_only = on;
SET statement_timeout = '10s';
SET timezone = 'Asia/Seoul';
SELECT format('SELECT %L, %L, count(*), count(*) FILTER (WHERE %I >= current_date), count(*) FILTER (WHERE %I >= current_date - 1 AND %I < current_date), count(*) FILTER (WHERE %I >= current_date - 6) FROM public.%I',
              'count', c.relname, a.attname, a.attname, a.attname, a.attname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
 WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attname = 'created_at' AND has_column_privilege(a.attrelid, a.attnum, 'SELECT')
 ORDER BY c.relname \gexec
SELECT format('SELECT %L, %L, count(DISTINCT user_id), count(DISTINCT user_id) FILTER (WHERE day = current_date), count(DISTINCT user_id) FILTER (WHERE day = current_date - 1), count(DISTINCT user_id) FILTER (WHERE day >= current_date - 6) FROM public.usage_days', 'active', 'usage_days')
 WHERE to_regclass('public.usage_days') IS NOT NULL AND has_column_privilege('public.usage_days', 'user_id', 'SELECT') AND has_column_privilege('public.usage_days', 'day', 'SELECT') \gexec
SELECT format('SELECT %L, %L, count(*), count(*) FILTER (WHERE usage_date = current_date), count(*) FILTER (WHERE usage_date = current_date - 1), count(*) FILTER (WHERE usage_date >= current_date - 6) FROM public.daily_usage', 'daily', 'daily_usage')
 WHERE to_regclass('public.daily_usage') IS NOT NULL AND has_column_privilege('public.daily_usage', 'usage_date', 'SELECT') \gexec
SQL
    ;;
  logs)
    [[ $# -eq 4 ]] || die "사용법: pipeline-app-ops logs <slug> <분> <최대 줄 수>"
    [[ $3 =~ ^[0-9]{1,4}$ ]] && (( 10#$3 >= 1 && 10#$3 <= 1440 )) || die "분은 1~1440"
    [[ $4 =~ ^[0-9]{1,4}$ ]] && (( 10#$4 >= 1 && 10#$4 <= 2000 )) || die "줄 수는 1~2000"
    UNIT=app-$SLUG.service
    [[ -f /etc/systemd/system/$UNIT ]] || die "서버에 app-$SLUG 가 없어요"
    systemctl show "$UNIT" -p ActiveState -p NRestarts -p MemoryCurrent -p ActiveEnterTimestamp
    echo "Release=$(basename "$(readlink "/srv/apps/$SLUG/current" 2>/dev/null || echo '-')")"
    echo "---"
    journalctl -u "$UNIT" --since "-$((10#$3)) min" -n "$((10#$4))" -o short-iso --no-hostname --no-pager -q | mask
    ;;
  *) die "사용법: pipeline-app-ops stats|logs <slug> …" ;;
esac
