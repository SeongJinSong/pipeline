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
[[ $SLUG =~ ^[a-z0-9][a-z0-9-]{0,40}$ ]] || { echo "slug 형식이 아니에요"; exit 1; }
ORIGINS=${2:-https://$SLUG.vercel.app}
DB_HOST=${DB_HOST:-shared-postgres.ct8iikso4s6y.ap-northeast-2.rds.amazonaws.com}
NAME=app_${SLUG//-/_}

SECRET=$(cat)
ADMIN_USER=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["username"])' "$SECRET")
export PGPASSWORD
PGPASSWORD=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["password"])' "$SECRET")
unset SECRET
PW=$(openssl rand -hex 24)
psqla() { psql "host=$DB_HOST port=5432 dbname=postgres user=$ADMIN_USER sslmode=require" -v ON_ERROR_STOP=1 -qAt "$@"; }

if [[ $(psqla -c "SELECT 1 FROM pg_roles WHERE rolname='$NAME'") == 1 ]]; then
  psqla -c "ALTER ROLE $NAME WITH LOGIN PASSWORD '$PW'"
else
  psqla -c "CREATE ROLE $NAME WITH LOGIN PASSWORD '$PW'"
fi
psqla -c "GRANT $NAME TO CURRENT_USER" >/dev/null 2>&1 || true # RDS 관리자가 소유자를 지정할 수 있게
if [[ $(psqla -c "SELECT 1 FROM pg_database WHERE datname='$NAME'") != 1 ]]; then
  psqla -c "CREATE DATABASE $NAME OWNER $NAME"
fi
psqla -c "REVOKE ALL ON DATABASE $NAME FROM PUBLIC"
psqla -c "GRANT CONNECT ON DATABASE $NAME TO $NAME"
unset PGPASSWORD

APP=/srv/apps/$SLUG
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
