# 앱 DB·계정 이름 규칙 (provision-app-db.sh, ops-setup.sh 가 source 한다. src/util/template.ts 의 appDbName 과 같은 규칙).
# 이름 앞에 접두사가 없어서, 같은 RDS 의 다른 DB·계정과 겹치면 남의 비밀번호를 바꾸게 된다. 겹치는 이름은 여기서 거절한다.

# 앱이 쓰면 안 되는 이름: 같은 RDS 의 앱이 아닌 DB·계정, Postgres 가 따로 쓰는 이름
RESERVED_DB_NAMES="postgres template0 template1 rdsadmin dbadmin public none
common common_data common_reader silverclub mujuhoney earnandrich upbit_cc upbit_cdx"

# app_db_name <slug> → DB·계정 이름 (- 는 _). 쓸 수 없으면 이유를 stderr 로 내고 1
app_db_name() {
  local slug=$1 name=${1//-/_} r
  [[ $slug =~ ^[a-z0-9][a-z0-9-]{0,40}$ ]] || { echo "slug 형식이 아니에요: $slug" >&2; return 1; }
  # <앱>_ro 는 읽기 전용 계정 이름이라 앱 이름으로 못 쓴다
  [[ $name != pg_* && $name != rds* && $name != *_ro ]] || { echo "❌ DB 이름으로 쓸 수 없는 앱 이름이에요: $slug" >&2; return 1; }
  for r in $RESERVED_DB_NAMES; do
    [[ $name != "$r" ]] || { echo "❌ $name 은(는) 앱이 아닌 DB·계정이 쓰는 이름이라 아무것도 바꾸지 않았어요" >&2; return 1; }
  done
  echo "$name"
}
