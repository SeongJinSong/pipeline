#!/usr/bin/env bash
# 앱 백엔드의 상태를 읽고, 정해 둔 설정만 바꾸는 스크립트 (docs/plans/0032, 0034). 봇(pipeline)이 sudo 로 부른다.
# ops-setup.sh 가 /usr/local/sbin/pipeline-app-ops 로 복사한다 (봇이 고칠 수 없게 root 소유).
#
#   pipeline-app-ops stats <slug>                    표마다 개수·최근 접속 (개수만, 줄 내용은 안 나옴)
#   pipeline-app-ops logs <slug> <분> <최대 줄 수>   서버 상태 + 최근 로그 (비밀값·개인정보를 가린 뒤)
#   pipeline-app-ops settings <slug>                 바꿀 수 있는 설정의 지금 값
#   pipeline-app-ops set <slug> <이름> <값>          설정을 바꾸고 재시작. /health 실패하면 되돌림 (값이 '' 이면 비움)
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

# 바꿀 수 있는 설정과 값 모양. 봇은 이 목록을 넓힐 수 없다 (root 소유).
# 비밀값, 접속 주소, 로그인·권한(LOGIN_REQUIRED, *_FAKE_LOGIN, CORS_ORIGINS), 새 개인정보를 모으기 시작하는 날
# (USAGE_DAYS_FROM, PHOTO_ORIGINAL_FROM), 자동 삭제(ARCHIVE_DAYS)는 넣지 않는다.
DATE='20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])'
declare -A SETTINGS=(
  [INQUIRY_FROM]="(off|$DATE)?"
  [INQUIRY_SLACK_CHANNEL_ID]='([CG][A-Z0-9]{8,12})?'
  [SIGNUP_SLACK_CHANNEL_ID]='([CG][A-Z0-9]{8,12})?'
  [DAILY_FREE_LIMIT]='([0-9]{1,6})?'
  [PHOTO_DAILY_LIMIT]='([1-9][0-9]{0,3})?'
  [PHOTO_PER_DAY_LIMIT]='([1-9][0-9]{0,3})?'
  [PONI_MODEL]='([a-z0-9][a-z0-9.-]{0,60})?'
  [PONI_TIMEOUT_MS]='([1-9][0-9]{3,5})?'
  [PONI_MAX_CONCURRENT]='[1-3]?'
  [APP_STORE_URL]='(https://apps\.apple\.com/[A-Za-z0-9/._%-]{1,200})?'
  [REQUEST_LOG_OFF]='1?'
)
check_setting() {
  [[ $1 =~ ^[A-Z][A-Z0-9_]{0,60}$ && -n ${SETTINGS[$1]+x} ]] || die "$1 은(는) 여기서 바꿀 수 있는 설정이 아니에요. 바꿀 수 있는 것: $(printf '%s\n' "${!SETTINGS[@]}" | sort | paste -sd' ')"
  local re="^(${SETTINGS[$1]})$"
  [[ $2 =~ $re ]] || die "$1 에 넣을 수 있는 값이 아니에요"
}
# 테스트에서 목록과 값 모양만 따로 확인한다 (root 필요 없음)
if [[ $CMD == check-setting ]]; then check_setting "${3:-}" "${4:-}"; echo ok; exit 0; fi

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
  settings | set)
    ENV_FILE=/srv/apps/$SLUG/.env
    UNIT=app-$SLUG.service
    # 파일은 apps 사용자 권한으로만 읽고 쓴다 (apps 폴더의 링크를 root 가 따라가지 않게)
    as_apps() { runuser -u apps -- "$@"; }
    as_apps test -f "$ENV_FILE" || die "서버에 app-$SLUG 설정 파일이 없어요"
    get() { as_apps sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }
    if [[ $CMD == settings ]]; then
      [[ $# -eq 2 ]] || die "사용법: pipeline-app-ops settings <slug>"
      for k in $(printf '%s\n' "${!SETTINGS[@]}" | sort); do
        as_apps grep -q "^$k=" "$ENV_FILE" && echo "$k=$(get "$k")"
      done
      exit 0
    fi
    [[ $# -eq 4 ]] || die "사용법: pipeline-app-ops set <slug> <이름> <값>"
    KEY=$3 VALUE=$4
    check_setting "$KEY" "$VALUE"
    # 이 앱이 쓰지 않는 이름이면 바꿔도 아무 일이 없으니 알린다
    as_apps grep -rqs --include='*.mjs' --include='*.js' --include='*.ts' --exclude-dir=node_modules -w "$KEY" "/srv/apps/$SLUG/current/src/" || die "이 앱의 지금 서버 코드는 $KEY 를 쓰지 않아요"
    [[ -f /etc/systemd/system/$UNIT ]] || die "서버에 app-$SLUG 가 없어요"
    PORT=$(sed -nE 's/^Environment=.*PORT=([0-9]{4}).*/\1/p' "/etc/systemd/system/$UNIT" | head -n 1)
    [[ $PORT =~ ^[0-9]{4}$ ]] || die "app-$SLUG 의 포트를 찾지 못했어요"
    exec 9>"/run/pipeline-app-ops-$SLUG.lock"
    flock -w 30 9 || die "다른 설정 변경이 진행 중이에요"
    BEFORE=$(get "$KEY")
    if [[ $BEFORE == "$VALUE" ]]; then echo "same"; exit 0; fi
    healthy() {
      local ok=0
      for _ in $(seq 1 20); do
        sleep 1
        # 켜졌다가 바로 죽는 경우를 거르려고 두 번 이어서 답해야 한다
        if curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then ok=$((ok + 1)); else ok=0; fi
        (( ok >= 2 )) && return 0
      done
      return 1
    }
    # 원래도 죽어 있으면 설정 탓인지 알 수 없다
    curl -fsS -m 5 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 || die "지금 서버가 /health 에 답하지 않아서 설정을 바꾸지 않았어요"
    BACKUP=$ENV_FILE.ops-prev
    as_apps cp -p "$ENV_FILE" "$BACKUP"
    # 같은 이름의 줄은 첫 자리에 하나만 남긴다. 다른 줄은 그대로
    # shellcheck disable=SC2016
    as_apps env K="$KEY" V="$VALUE" F="$ENV_FILE" bash -c '
      set -e; umask 077
      awk "BEGIN { k = ENVIRON[\"K\"] \"=\"; v = ENVIRON[\"V\"] } index(\$0, k) == 1 { if (!done) { print k v; done = 1 } next } { print } END { if (!done) print k v }" "$F" > "$F.ops-new"
      mv "$F.ops-new" "$F"'
    systemctl restart "$UNIT" || true
    if ! healthy; then
      as_apps cp -p "$BACKUP" "$ENV_FILE.ops-new"
      as_apps mv "$ENV_FILE.ops-new" "$ENV_FILE"
      systemctl restart "$UNIT" || true
      as_apps rm -f "$BACKUP"
      healthy || die "바꾼 뒤 서버가 답하지 않아 원래 값으로 되돌렸는데, 되돌린 뒤에도 답하지 않아요. 서버를 확인해 주세요"
      die "바꾼 뒤 서버가 /health 에 답하지 않아 원래 값으로 되돌렸어요 (지금은 정상)"
    fi
    as_apps rm -f "$BACKUP"
    echo "changed"
    ;;
  *) die "사용법: pipeline-app-ops stats|logs|settings|set <slug> …" ;;
esac
