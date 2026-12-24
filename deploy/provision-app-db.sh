#!/usr/bin/env bash
# shared-postgres 에 앱 전용 DB·사용자를 만들고 /srv/apps/<slug>/.env 를 쓴다 (docs/plans/0008). 앱마다 한 번, 사람이 실행한다.
# 관리자(dbadmin) 비밀번호는 봇이 모르게 Mac 의 AWS 권한으로 꺼내 표준입력으로만 넘긴다:
#
#   aws secretsmanager get-secret-value --secret-id <shared-postgres 관리자 시크릿> --query SecretString --output text \
#     | ssh pipeline-bot 'sudo bash /home/pipeline/pipeline/deploy/provision-app-db.sh <slug> [프런트 주소]'
#
# 다시 실행하면 앱 사용자 비밀번호만 새로 바꾸고 .env 를 다시 쓴다 (데이터는 그대로).
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "sudo 로 실행해주세요"; exit 1; }
SLUG=${1:?slug 를 주세요}
# shellcheck source=deploy/db-names.sh
source "$(dirname "$0")/db-names.sh"
NAME=$(app_db_name "$SLUG")
APP=/srv/apps/$SLUG
ORIGINS=${2:-https://$SLUG.vercel.app}
DB_HOST=${DB_HOST:-shared-postgres.ct8iikso4s6y.ap-northeast-2.rds.amazonaws.com}

SECRET=$(cat)
ADMIN_USER=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["username"])' "$SECRET")
export PGPASSWORD
PGPASSWORD=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["password"])' "$SECRET")
unset SECRET
PW=$(openssl rand -hex 24)
psqla() { psql "host=$DB_HOST port=5432 dbname=postgres user=$ADMIN_USER sslmode=require" -v ON_ERROR_STOP=1 -qAt "$@"; }

# 이름이 이미 있는데 이 앱의 .env 가 그 이름을 쓰지 않으면 남의 DB·계정일 수 있으니 바꾸지 않는다
TAKEN=$(psqla -c "SELECT 1 FROM pg_roles WHERE rolname='$NAME' UNION SELECT 1 FROM pg_database WHERE datname='$NAME'")
if [[ $TAKEN == 1 && ${REUSE_EXISTING:-} != 1 ]] && ! grep -qs "^DATABASE_URL=postgres://$NAME:.*/$NAME\$" "$APP/.env"; then
  echo "❌ DB·계정 $NAME 이(가) 이미 있는데 $APP/.env 가 쓰는 것이 아니라서 아무것도 바꾸지 않았어요." >&2
  echo "   이 앱 것이 맞으면 REUSE_EXISTING=1 을 붙여 다시 실행해 주세요 (sudo REUSE_EXISTING=1 bash …)." >&2
  exit 1
fi
# 숫자로 시작하거나 SQL 예약어인 앱 이름도 되게 이름은 늘 큰따옴표로 감싼다
if [[ $(psqla -c "SELECT 1 FROM pg_roles WHERE rolname='$NAME'") == 1 ]]; then
  psqla -c "ALTER ROLE \"$NAME\" WITH LOGIN PASSWORD '$PW'"
else
  psqla -c "CREATE ROLE \"$NAME\" WITH LOGIN PASSWORD '$PW'"
fi
psqla -c "GRANT \"$NAME\" TO CURRENT_USER" >/dev/null 2>&1 || true # RDS 관리자가 소유자를 지정할 수 있게
if [[ $(psqla -c "SELECT 1 FROM pg_database WHERE datname='$NAME'") != 1 ]]; then
  psqla -c "CREATE DATABASE \"$NAME\" OWNER \"$NAME\""
fi
psqla -c "REVOKE ALL ON DATABASE \"$NAME\" FROM PUBLIC"
psqla -c "GRANT CONNECT ON DATABASE \"$NAME\" TO \"$NAME\""
unset PGPASSWORD

install -d -o apps -g apps -m 750 "$APP"
umask 077
cat > "$APP/.env.new" <<ENV
DATABASE_URL=postgres://$NAME:$PW@$DB_HOST:5432/$NAME
CORS_ORIGINS=$ORIGINS
ENV
chown apps:apps "$APP/.env.new"
mv "$APP/.env.new" "$APP/.env"
systemctl is-active --quiet "app-$SLUG" && systemctl restart "app-$SLUG" || true
echo "✅ DB $NAME 준비 끝. 비밀번호는 $APP/.env 에만 있어요."
