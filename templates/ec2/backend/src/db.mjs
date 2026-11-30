// __APP_NAME__ DB 연결 (shared-postgres 의 이 앱 전용 DB). DATABASE_URL 은 서버 /srv/apps/__APP_SLUG__/.env 에만 있다.
import pg from "pg";

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5, // 여러 앱이 같은 RDS(db.t4g.micro)를 나눠 쓰므로 작게
  // RDS 는 TLS 로 접속한다 (같은 VPC 안이라 인증서 체인 검증은 생략). 로컬 Postgres 면 DATABASE_SSL=off
  ssl: process.env.DATABASE_SSL === "off" ? false : { rejectUnauthorized: false },
});

export const query = (text, params) => pool.query(text, params);
