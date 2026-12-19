-- app_common: 여러 앱이 같이 읽는 공용 데이터. 쓰기는 common_data(이 timer)만, 앱은 common_reader 로 읽기만.
CREATE TABLE IF NOT EXISTS holidays (
  date date NOT NULL,
  name text NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (date, name)
);
