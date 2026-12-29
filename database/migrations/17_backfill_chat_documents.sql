-- Recupera adjuntos de WhatsApp/Kommo que quedaron solo en `mensajes`
-- desde el 22/10/2026, cuando el webhook dejó de insertar en documentos_pendientes.

WITH candidatos AS (
  SELECT DISTINCT ON (m.cliente_id, split_part(m.media_url, '?', 1))
    m.cliente_id,
    m.telefono,
    m.media_url,
    coalesce(nullif(m.media_name, ''), 'Documento de WhatsApp') AS nombre_archivo,
    coalesce(nullif(m.media_type, ''), 'application/octet-stream') AS tipo_contenido,
    m.fecha_recepcion
  FROM public.mensajes m
  WHERE m.cliente_id IS NOT NULL
    AND m.media_url IS NOT NULL
    AND m.media_url <> ''
    AND m.fecha_recepcion > '2026-10-22 20:41:09+00'
    AND coalesce(m.media_type, '') NOT LIKE 'audio/%'
    AND coalesce(m.media_type, '') NOT LIKE 'video/%'
    AND (
      coalesce(m.media_type, '') LIKE 'image/%'
      OR coalesce(m.media_type, '') = 'application/pdf'
      OR coalesce(m.media_name, '') ~* '\.(pdf|jpe?g|png|webp|gif)$'
    )
  ORDER BY m.cliente_id, split_part(m.media_url, '?', 1), m.fecha_recepcion ASC
)
INSERT INTO public.documentos_pendientes (
  cliente_id,
  telefono,
  url_archivo,
  nombre_archivo,
  tipo_contenido,
  origen,
  verificado,
  fecha_recepcion
)
SELECT
  c.cliente_id,
  c.telefono,
  c.media_url,
  c.nombre_archivo,
  c.tipo_contenido,
  'kommo',
  false,
  c.fecha_recepcion
FROM candidatos c
WHERE NOT EXISTS (
  SELECT 1
  FROM public.documentos_pendientes p
  WHERE p.cliente_id = c.cliente_id
    AND (
      p.url_archivo = c.media_url
      OR split_part(p.url_archivo, '?', 1) = split_part(c.media_url, '?', 1)
      OR (
        position('/whatsapp_media/' in c.media_url) > 0
        AND position('/whatsapp_media/' in coalesce(p.url_archivo, '')) > 0
        AND split_part(split_part(p.url_archivo, '/whatsapp_media/', 2), '?', 1)
          = split_part(split_part(c.media_url, '/whatsapp_media/', 2), '?', 1)
      )
    )
)
AND NOT EXISTS (
  SELECT 1
  FROM public.documentos_operacionales d
  WHERE d.id_cliente = c.cliente_id
    AND (
      d.url_archivo = c.media_url
      OR split_part(d.url_archivo, '?', 1) = split_part(c.media_url, '?', 1)
    )
);

-- Si un familiar se creó por el documento y el titular recibió un solo
-- adjunto cerca de esa alta, el archivo pasa a la ficha nueva.
WITH familiares AS (
  SELECT c.id, c.creado_en
  FROM public.clientes c
  WHERE c.canal_adquisicion = 'Familiar Vinculado'
    AND c.creado_en > '2026-10-22 20:41:09+00'
    AND NOT EXISTS (SELECT 1 FROM public.documentos_pendientes p WHERE p.cliente_id = c.id)
    AND NOT EXISTS (SELECT 1 FROM public.documentos_operacionales d WHERE d.id_cliente = c.id)
),
vinculos AS (
  SELECT
    f.id AS familiar_id,
    f.creado_en,
    CASE
      WHEN r.cliente_id = f.id THEN r.cliente_relacionado_id
      ELSE r.cliente_id
    END AS titular_id
  FROM familiares f
  JOIN public.relaciones_clientes r
    ON r.cliente_id = f.id OR r.cliente_relacionado_id = f.id
),
cercanos AS (
  SELECT
    v.familiar_id,
    v.titular_id,
    m.media_url,
    count(*) OVER (PARTITION BY v.familiar_id) AS adjuntos
  FROM vinculos v
  JOIN public.mensajes m
    ON m.cliente_id = v.titular_id
   AND m.media_url IS NOT NULL
   AND coalesce(m.media_type, '') NOT LIKE 'audio/%'
   AND coalesce(m.media_type, '') NOT LIKE 'video/%'
   AND m.fecha_recepcion BETWEEN v.creado_en - interval '20 minutes' AND v.creado_en + interval '5 minutes'
)
UPDATE public.documentos_pendientes p
SET cliente_id = c.familiar_id
FROM cercanos c
WHERE c.adjuntos = 1
  AND p.cliente_id = c.titular_id
  AND (
    p.url_archivo = c.media_url
    OR split_part(p.url_archivo, '?', 1) = split_part(c.media_url, '?', 1)
  );
