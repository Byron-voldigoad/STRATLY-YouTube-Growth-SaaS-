-- Dernière fenêtre Analytics utilisée par l’audit de chaque vidéo.
ALTER TABLE public.video_analytics ADD COLUMN IF NOT EXISTS audit_metrics jsonb;
NOTIFY pgrst, 'reload schema';
