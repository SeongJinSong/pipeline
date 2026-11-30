-- __APP_NAME__ 첫 스키마 (예시). 바꿀 때는 이 파일을 고치지 말고 002_*.sql 처럼 새 파일을 추가한다.
CREATE TABLE IF NOT EXISTS items (
  id bigserial PRIMARY KEY,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
