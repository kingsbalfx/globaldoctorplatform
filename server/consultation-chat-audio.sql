-- GlobalDoc Connect: authenticated consultation chat, audio-note storage and durable signaling.
-- Apply after the core platform schema. Safe to run more than once.

BEGIN;

ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS attachment_path TEXT;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS attachment_mime_type TEXT;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS attachment_size_bytes INTEGER;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS duration_seconds INTEGER;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS message_type TEXT DEFAULT 'text';
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS message_content TEXT;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS consultation_id TEXT;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS recipient_id TEXT;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS recipient_type TEXT;

CREATE SEQUENCE IF NOT EXISTS public.video_signals_seq;
LOCK TABLE public.video_signals IN ACCESS EXCLUSIVE MODE;
SELECT setval(
  'public.video_signals_seq',
  COALESCE((SELECT MAX(seq) FROM public.video_signals), 0) + 1,
  FALSE
);
ALTER TABLE public.video_signals
  ALTER COLUMN seq SET DEFAULT nextval('public.video_signals_seq');
GRANT USAGE, SELECT ON SEQUENCE public.video_signals_seq TO service_role;

CREATE INDEX IF NOT EXISTS idx_chat_messages_audio_attachment
  ON public.chat_messages (consultation_id, created_at DESC)
  WHERE message_type = 'audio';
CREATE INDEX IF NOT EXISTS idx_video_signals_room_seq
  ON public.video_signals (room_id, seq);

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.video_signals ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.chat_messages FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.video_signals FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.chat_messages TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.video_signals TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'consultation-audio',
  'consultation-audio',
  FALSE,
  4194304,
  ARRAY['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav']::TEXT[]
)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;
CREATE TABLE IF NOT EXISTS public.gd_schema_migrations (
  migration_id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_sha256 TEXT,
  applied_by TEXT NOT NULL DEFAULT current_user
);
ALTER TABLE public.gd_schema_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.gd_schema_migrations FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.gd_schema_migrations TO service_role;


INSERT INTO public.gd_schema_migrations (migration_id)
VALUES ('consultation-chat-audio') ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
