-- Permitir automatizaciones de pipeline que ejecutan un bot IA.
ALTER TABLE public.pipeline_automatizaciones
  DROP CONSTRAINT IF EXISTS pipeline_automatizaciones_tipo_accion_check;

ALTER TABLE public.pipeline_automatizaciones
  ADD CONSTRAINT pipeline_automatizaciones_tipo_accion_check
  CHECK (tipo_accion IN ('mensaje', 'mover_etapa', 'webhook', 'operario', 'etiqueta', 'ia'));
