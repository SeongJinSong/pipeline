#!/usr/bin/env bash
# 파피가 앱 상태를 읽을 수 있게 준비한다 (docs/plans/0032). 사람이 실행한다. 다시 실행해도 된다 (비밀번호만 바뀜).
# DB 관리자 비밀번호는 봇이 모르게 Mac 의 AWS 권한으로 꺼내 표준입력으로만 넘긴다:
#
#   aws secretsmanager get-secret-value --secret-id <shared-postgres 관리자 시크릿> --query SecretString --output text \
#     | ssh pipeline-bot 'sudo bash /home/pipeline/pipeline/deploy/ops-setup.sh <slug> [<slug> …]'
#
# 하는 일: pipeline-app-ops 를 root 소유로 설치, 봇에게 그 스크립트만 sudo 허용,
#          앱마다 읽기 전용 DB 계정 <slug>_ro 를 만들고 아래 COLUMNS 의 열만 연다.
# 앱에 표가 새로 생겨 세고 싶으면 COLUMNS 에 더하고 다시 실행한다.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "sudo 로 실행해주세요"; exit 1; }
[[ $# -ge 1 ]] || { echo "앱 slug 를 하나 이상 주세요"; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=deploy/db-names.sh
source "$HERE/db-names.sh"
for s in "$@"; do app_db_name "$s" >/dev/null || exit 1; done

# 셀 수 있는 열 전부. 이름·이메일·글·사진·일정 내용은 넣지 않는다 (표.열)
COLUMNS="users.created_at couples.created_at events.created_at todos.created_at photos.created_at inquiries.created_at
conversations.created_at messages.created_at measurements.created_at stitch_counts.created_at guest_entries.created_at
usage_days.user_id usage_days.day daily_usage.usage_date"

PIPELINE_USER=${PIPELINE_USER:-pipeline}
DB_HOST=${DB_HOST:-shared-postgres.ct8iikso4s6y.ap-northeast-2.rds.amazonaws.com}
DB_PORT=${DB_PORT:-5432}
DB_SSLMODE=${DB_SSLMODE:-require}
CONN_DIR=${CONN_DIR:-/etc/pipeline-apps-ro}
SBIN=${SBIN:-/usr/local/sbin}
SUDOERS_DIR=${SUDOERS_DIR:-/etc/sudoers.d}

SECRET=$(cat)
ADMIN=$(python3 -I -c 'import json,sys; print(json.load(sys.stdin)["username"])' <<<"$SECRET")
PGPASSWORD=$(python3 -I -c 'import json,sys; print(json.load(sys.stdin)["password"])' <<<"$SECRET")
export PGPASSWORD
unset SECRET
psqla() { psql -X "host=$DB_HOST port=$DB_PORT dbname=$1 user=$ADMIN sslmode=$DB_SSLMODE" -v ON_ERROR_STOP=1 -qAt; }

install -d -o root -g root -m 700 "$CONN_DIR"
for SLUG in "$@"; do
  DB=$(app_db_name "$SLUG")
  ROLE=${DB}_ro
  [[ $(psqla postgres <<<"SELECT 1 FROM pg_database WHERE datname='$DB'") == 1 ]] || { echo "⚠️ DB $DB 가 없어 건너뛰었어요"; continue; }
  PW=$(openssl rand -hex 24)
  EXISTS=$(psqla postgres <<<"SELECT 1 FROM pg_roles WHERE rolname='$ROLE'")
  # 비밀번호가 프로세스 목록에 보이지 않게 SQL 은 표준입력으로만 넘긴다
  psqla postgres <<SQL
$([[ $EXISTS == 1 ]] && echo ALTER || echo CREATE) ROLE "$ROLE" WITH LOGIN NOINHERIT CONNECTION LIMIT 3 PASSWORD '$PW';
ALTER ROLE "$ROLE" SET default_transaction_read_only = on;
ALTER ROLE "$ROLE" SET statement_timeout = '10s';
GRANT CONNECT ON DATABASE "$DB" TO "$ROLE";
SQL
  # 앞서 연 것을 모두 닫고 목록에 있는 열만 다시 연다
  psqla "$DB" <<SQL
SET client_min_messages = error;
GRANT USAGE ON SCHEMA public TO "$ROLE";
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "$ROLE";
SELECT format('REVOKE ALL (%I) ON public.%I FROM "$ROLE"', a.attname, c.relname)
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL \gexec
SELECT format('GRANT SELECT (%I) ON public.%I TO "$ROLE"', a.attname, c.relname)
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND NOT a.attisdropped
   AND c.relname || '.' || a.attname = ANY (regexp_split_to_array('$(echo $COLUMNS)', ' ')) \gexec
SQL
  (umask 077; printf 'PGHOST=%s\nPGPORT=%s\nPGDATABASE=%s\nPGUSER=%s\nPGPASSWORD=%s\nPGSSLMODE=%s\n' "$DB_HOST" "$DB_PORT" "$DB" "$ROLE" "$PW" "$DB_SSLMODE" > "$CONN_DIR/$SLUG.new")
  mv "$CONN_DIR/$SLUG.new" "$CONN_DIR/$SLUG"
  echo "✅ $SLUG: 읽기 전용 계정 $ROLE"
done
unset PGPASSWORD

install -o root -g root -m 755 "$HERE/app-ops.sh" "$SBIN/pipeline-app-ops"
echo "$PIPELINE_USER ALL=(root) NOPASSWD: $SBIN/pipeline-app-ops" > "$SUDOERS_DIR/pipeline-app-ops.new"
chmod 440 "$SUDOERS_DIR/pipeline-app-ops.new"
visudo -cf "$SUDOERS_DIR/pipeline-app-ops.new" >/dev/null
mv "$SUDOERS_DIR/pipeline-app-ops.new" "$SUDOERS_DIR/pipeline-app-ops"
echo "✅ 준비 끝. 앱 채널에서 \`@파피 가입자 몇 명이야?\`, \`@파피 서버 로그 보여줘\` 를 써 보세요."
