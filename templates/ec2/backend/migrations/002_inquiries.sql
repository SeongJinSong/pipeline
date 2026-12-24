-- 개발자에게 문의하기 (2026-12-25). 표 추가만 하므로 예전 코드와도 맞는다. 쓰는 곳은 src/inquiry.mjs.
-- 되돌릴 때: 코드만 되돌리면 새로 받지 않는다. 표는 남겨 둔다.
-- owner_id: users.id. 탈퇴할 때 코드가 지운다 (슬랙 글도 지워야 해서 CASCADE 로 두지 않는다).
CREATE TABLE IF NOT EXISTS inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  no integer GENERATED ALWAYS AS IDENTITY,       -- 슬랙에 보이는 문의 번호
  owner_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('bug', 'idea', 'etc')),
  app_version text,
  platform text,
  last_reply_ts text,                            -- 여기까지 읽은 슬랙 스레드 글
  read_at timestamptz,                           -- 앱에서 마지막으로 연 시각
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()  -- 마지막 글이 오간 시각. 1년이 지나면 지운다
);
CREATE INDEX IF NOT EXISTS inquiries_owner_idx ON inquiries (owner_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS inquiry_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  inquiry_id uuid NOT NULL REFERENCES inquiries (id) ON DELETE CASCADE,
  who text NOT NULL CHECK (who IN ('user', 'dev')),
  body text NOT NULL,
  slack_ts text UNIQUE,                          -- 슬랙 글 번호. user 인데 비어 있으면 아직 못 올린 글
  created_at timestamptz NOT NULL DEFAULT now(),
  imported_at timestamptz NOT NULL DEFAULT now() -- 서버에 들어온 시각 (안 읽은 답을 셀 때 쓴다)
);
CREATE INDEX IF NOT EXISTS inquiry_messages_inquiry_idx ON inquiry_messages (inquiry_id, created_at);

-- 탈퇴·1년 경과로 슬랙에서 지워야 할 글. 지운 뒤에 줄을 없앤다
CREATE TABLE IF NOT EXISTS inquiry_slack_deletions (
  slack_ts text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 문의에 붙인 사진 (2026-12-25). 표 추가만 하므로 예전 코드와도 맞는다. 쓰는 곳은 src/inquiry.mjs.
-- 되돌릴 때: 코드만 되돌리면 사진을 받지 않는다. 표는 남겨 둔다.
CREATE TABLE IF NOT EXISTS inquiry_photos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id bigint NOT NULL REFERENCES inquiry_messages (id) ON DELETE CASCADE,
  bytes bytea,                                   -- 보낼 사진(JPEG). 슬랙에 올리면 바로, 못 올려도 사흘 뒤 비운다
  thumb bytea NOT NULL,                          -- 앱의 문의 화면에 보일 작은 사진
  slack_file_id text,                            -- 슬랙 파일 번호 (탈퇴·1년 경과 때 지운다)
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inquiry_photos_message_idx ON inquiry_photos (message_id);
CREATE INDEX IF NOT EXISTS inquiry_photos_waiting_idx ON inquiry_photos (created_at) WHERE bytes IS NOT NULL;

-- 탈퇴·1년 경과로 슬랙에서 지워야 할 사진 파일. 지운 뒤에 줄을 없앤다
CREATE TABLE IF NOT EXISTS inquiry_slack_file_deletions (
  file_id text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
