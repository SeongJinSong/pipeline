#!/usr/bin/env bash
# shared-postgres 에 공용 DB common 과 계정 두 개를 만든다. 한 번, 사람이 실행한다.
#   common_data   : 소유자(쓰기). 비밀번호는 /srv/common-data/.env 에만
#   common_reader : 앱용 읽기 전용. 주소는 /srv/common-data/reader.env (root 600) 에 두고, 앱 .env 에 옮겨 쓴다
# 관리자 비밀번호는 provision-app-db.sh 처럼 Mac 의 AWS 권한으로 꺼내 표준입력으로만 넘긴다:
#
#   aws secretsmanager get-secret-value --secret-id <shared-postgres 관리자 시크릿> --query SecretString --output text \
#     | ssh pipeline-bot 'sudo bash /home/pipeline/pipeline/deploy/common-data/provision.sh'
#
# 다시 실행하면 두 계정 비밀번호를 새로 바꾸고 파일을 다시 쓴다(데이터는 그대로). 그 뒤 앱 .env 의 COMMON_DATABASE_URL 도 바꿔야 한다.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "sudo 로 실행해주세요"; exit 1; }
DB_HOST=${DB_HOST:-shared-postgres.ct8iikso4s6y.ap-northeast-2.rds.amazonaws.com}
DB=common OWNER=common_data READER=common_reader

SECRET=$(cat)
ADMIN_USER=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["username"])' "$SECRET")
export PGPASSWORD
PGPASSWORD=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["password"])' "$SECRET")
unset SECRET
OWNER_PW=$(openssl rand -hex 24)
READER_PW=$(openssl rand -hex 24)
psqla() { psql "host=$DB_HOST port=5432 dbname=${PGDB:-postgres} user=$ADMIN_USER sslmode=require" -v ON_ERROR_STOP=1 -qAt "$@"; }

# 같은 이름의 다른 DB 면 비밀번호를 바꾸기 전에 멈춘다
CUR_OWNER=$(psqla -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='$DB'")
[[ -z $CUR_OWNER || $CUR_OWNER == "$OWNER" ]] || { echo "❌ DB $DB 의 주인이 $OWNER 가 아니라 $CUR_OWNER 예요. 아무것도 바꾸지 않았어요" >&2; exit 1; }

for pair in "$OWNER:$OWNER_PW" "$READER:$READER_PW"; do
  role=${pair%%:*} pw=${pair#*:}
  if [[ $(psqla -c "SELECT 1 FROM pg_roles WHERE rolname='$role'") == 1 ]]; then
    psqla -c "ALTER ROLE $role WITH LOGIN PASSWORD '$pw'"
  else
    psqla -c "CREATE ROLE $role WITH LOGIN PASSWORD '$pw'"
  fi
done
psqla -c "GRANT $OWNER TO CURRENT_USER" >/dev/null 2>&1 || true
if [[ $(psqla -c "SELECT 1 FROM pg_database WHERE datname='$DB'") != 1 ]]; then
  psqla -c "CREATE DATABASE $DB OWNER $OWNER"
fi
psqla -c "REVOKE ALL ON DATABASE $DB FROM PUBLIC"
psqla -c "GRANT CONNECT ON DATABASE $DB TO $OWNER, $READER"
# 읽기 전용: public 스키마의 지금 표와, 앞으로 common_data 가 만들 표 모두 SELECT 만
PGDB=$DB psqla -c "REVOKE CREATE ON SCHEMA public FROM PUBLIC" \
  -c "GRANT USAGE, CREATE ON SCHEMA public TO $OWNER" \
  -c "GRANT USAGE ON SCHEMA public TO $READER" \
  -c "GRANT SELECT ON ALL TABLES IN SCHEMA public TO $READER" \
  -c "ALTER DEFAULT PRIVILEGES FOR ROLE $OWNER IN SCHEMA public GRANT SELECT ON TABLES TO $READER"
unset PGPASSWORD

DIR=/srv/common-data
install -d -o root -g commondata -m 0750 "$DIR"
umask 077
KEEP=$(grep -E '^HOLIDAY_API_KEY=' "$DIR/.env" 2>/dev/null || true)  # 넣어 둔 인증키는 남긴다
{ echo "COMMON_DATABASE_URL=postgres://$OWNER:$OWNER_PW@$DB_HOST:5432/$DB"; [[ -n $KEEP ]] && echo "$KEEP"; } > "$DIR/.env.new"
chown root:commondata "$DIR/.env.new" && chmod 0640 "$DIR/.env.new" && mv "$DIR/.env.new" "$DIR/.env"
echo "COMMON_DATABASE_URL=postgres://$READER:$READER_PW@$DB_HOST:5432/$DB" > "$DIR/reader.env"
chown root:root "$DIR/reader.env" && chmod 0600 "$DIR/reader.env"
echo "✅ $DB 준비 끝. 쓰기 주소는 $DIR/.env, 앱용 읽기 주소는 $DIR/reader.env 에만 있어요."
