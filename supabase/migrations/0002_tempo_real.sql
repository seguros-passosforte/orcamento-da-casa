-- 0002_tempo_real.sql — avisa o app na hora quando outro aparelho altera um dado
-- Desfazer: alter publication supabase_realtime drop table public.docs;
alter publication supabase_realtime add table public.docs;
