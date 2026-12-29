-- ===========================================================================
-- Migración 20: constructor de formularios para clientes
-- El staff arma formularios ligados a un trámite/plantillas.
-- El cliente los completa por un link público con token.
-- Al enviar, las respuestas se escriben en la ficha para rellenar plantillas.
-- El acceso público es solo por RPC SECURITY DEFINER; anon no lee las tablas.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.formularios_definiciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre text NOT NULL,
  descripcion text,
  tramite_id bigint REFERENCES public.tramites_catalogo(id) ON DELETE SET NULL,
  plantilla_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  campos jsonb NOT NULL DEFAULT '[]'::jsonb,
  activo boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  actualizado_en timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.formularios_envios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  definicion_id uuid NOT NULL REFERENCES public.formularios_definiciones(id) ON DELETE CASCADE,
  cliente_id bigint NOT NULL REFERENCES public.clientes(id) ON DELETE CASCADE,
  entrada_id bigint REFERENCES public.entradas(id) ON DELETE SET NULL,
  formulario_cliente_id uuid REFERENCES public.formularios_clientes(id) ON DELETE SET NULL,
  token text NOT NULL UNIQUE,
  estado text NOT NULL DEFAULT 'pendiente',
  respuestas jsonb NOT NULL DEFAULT '{}'::jsonb,
  creado_en timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  completado_en timestamptz
);

CREATE INDEX IF NOT EXISTS formularios_envios_cliente_idx
  ON public.formularios_envios (cliente_id, creado_en DESC);
CREATE INDEX IF NOT EXISTS formularios_envios_token_idx
  ON public.formularios_envios (token);
CREATE INDEX IF NOT EXISTS formularios_definiciones_activo_idx
  ON public.formularios_definiciones (activo, nombre);

ALTER TABLE public.formularios_definiciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.formularios_envios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS formularios_definiciones_allow_authenticated ON public.formularios_definiciones;
CREATE POLICY formularios_definiciones_allow_authenticated
  ON public.formularios_definiciones
  FOR ALL
  TO authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS formularios_envios_allow_authenticated ON public.formularios_envios;
CREATE POLICY formularios_envios_allow_authenticated
  ON public.formularios_envios
  FOR ALL
  TO authenticated
  USING (true)
  WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.formularios_definiciones TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.formularios_envios TO authenticated;
REVOKE ALL ON public.formularios_definiciones FROM anon;
REVOKE ALL ON public.formularios_envios FROM anon;

CREATE OR REPLACE FUNCTION public._formulario_token_nuevo()
RETURNS text
LANGUAGE sql
AS $$
  SELECT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
$$;

ALTER FUNCTION public._formulario_token_nuevo() SET search_path = public;
REVOKE ALL ON FUNCTION public._formulario_token_nuevo() FROM PUBLIC;
REVOKE ALL ON FUNCTION public._formulario_token_nuevo() FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public._formulario_valor_cliente(
  p_cliente public.clientes,
  p_destino text
)
RETURNS text
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_custom jsonb;
BEGIN
  IF p_destino IS NULL OR trim(p_destino) = '' THEN
    RETURN NULL;
  END IF;

  IF p_destino LIKE 'custom:%' THEN
    RETURN NULL;
  END IF;

  CASE p_destino
    WHEN 'nombre' THEN RETURN NULLIF(trim(COALESCE(p_cliente.nombre, '')), '');
    WHEN 'cpf' THEN RETURN NULLIF(trim(COALESCE(p_cliente.cpf, '')), '');
    WHEN 'email' THEN RETURN NULLIF(trim(COALESCE(p_cliente.email, '')), '');
    WHEN 'telefono' THEN RETURN NULLIF(trim(COALESCE(p_cliente.telefono, '')), '');
    WHEN 'fecha_nacimiento' THEN RETURN NULLIF(trim(COALESCE(p_cliente.fecha_nacimiento, '')), '');
    WHEN 'estado_civil' THEN RETURN NULLIF(trim(COALESCE(p_cliente.estado_civil, '')), '');
    WHEN 'sexo' THEN RETURN NULLIF(trim(COALESCE(p_cliente.sexo, '')), '');
    WHEN 'nacionalidad' THEN RETURN NULLIF(trim(COALESCE(p_cliente.nacionalidad, '')), '');
    WHEN 'pais' THEN RETURN NULLIF(trim(COALESCE(p_cliente.pais, '')), '');
    WHEN 'lugar_nacimiento' THEN RETURN NULLIF(trim(COALESCE(p_cliente.lugar_nacimiento, '')), '');
    WHEN 'estado_federal' THEN RETURN NULLIF(trim(COALESCE(p_cliente.estado_federal, '')), '');
    WHEN 'ciudad' THEN RETURN NULLIF(trim(COALESCE(p_cliente.ciudad, '')), '');
    WHEN 'direccion' THEN RETURN NULLIF(trim(COALESCE(p_cliente.direccion, '')), '');
    ELSE
      v_custom := COALESCE(p_cliente.campos_personalizados, '{}'::jsonb);
      RETURN NULLIF(trim(COALESCE(v_custom->>p_destino, '')), '');
  END CASE;
END;
$$;

ALTER FUNCTION public._formulario_valor_cliente(public.clientes, text) SET search_path = public;
REVOKE ALL ON FUNCTION public._formulario_valor_cliente(public.clientes, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._formulario_valor_cliente(public.clientes, text) FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_formulario_publico(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_envio public.formularios_envios%ROWTYPE;
  v_def public.formularios_definiciones%ROWTYPE;
  v_cliente public.clientes%ROWTYPE;
  v_entrada public.entradas%ROWTYPE;
  v_campo jsonb;
  v_valores jsonb := '{}'::jsonb;
  v_destino text;
  v_id text;
  v_valor text;
BEGIN
  IF p_token IS NULL OR length(trim(p_token)) < 16 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Enlace inválido');
  END IF;

  SELECT * INTO v_envio
  FROM public.formularios_envios
  WHERE token = trim(p_token);

  IF v_envio.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Este enlace no existe o ya no está disponible');
  END IF;

  SELECT * INTO v_def FROM public.formularios_definiciones WHERE id = v_envio.definicion_id;
  IF v_def.id IS NULL OR v_def.activo IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'Este formulario ya no está activo');
  END IF;

  SELECT * INTO v_cliente FROM public.clientes WHERE id = v_envio.cliente_id;
  IF v_envio.entrada_id IS NOT NULL THEN
    SELECT * INTO v_entrada FROM public.entradas WHERE id = v_envio.entrada_id;
  END IF;

  IF jsonb_typeof(COALESCE(v_def.campos, '[]'::jsonb)) = 'array' THEN
    FOR v_campo IN SELECT value FROM jsonb_array_elements(COALESCE(v_def.campos, '[]'::jsonb))
    LOOP
      v_id := NULLIF(trim(COALESCE(v_campo->>'id', '')), '');
      v_destino := NULLIF(trim(COALESCE(v_campo->>'destino', '')), '');
      IF v_id IS NULL THEN
        CONTINUE;
      END IF;

      IF v_envio.respuestas ? v_id THEN
        v_valor := NULLIF(trim(COALESCE(v_envio.respuestas->>v_id, '')), '');
      ELSIF v_destino LIKE 'custom:%' THEN
        v_valor := NULLIF(trim(COALESCE(v_entrada.datos_personalizados->>(replace(v_destino, 'custom:', '')), '')), '');
      ELSE
        v_valor := public._formulario_valor_cliente(v_cliente, v_destino);
      END IF;

      IF v_valor IS NOT NULL THEN
        v_valores := v_valores || jsonb_build_object(v_id, v_valor);
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'estado', v_envio.estado,
    'titulo', v_def.nombre,
    'descripcion', v_def.descripcion,
    'campos', COALESCE(v_def.campos, '[]'::jsonb),
    'valores', v_valores,
    'cliente_nombre', v_cliente.nombre
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.enviar_formulario_publico(
  p_token text,
  p_respuestas jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_envio public.formularios_envios%ROWTYPE;
  v_def public.formularios_definiciones%ROWTYPE;
  v_cliente public.clientes%ROWTYPE;
  v_campo jsonb;
  v_id text;
  v_label text;
  v_destino text;
  v_valor text;
  v_requerido boolean;
  v_respuestas jsonb := '{}'::jsonb;
  v_custom jsonb;
  v_tramite jsonb;
  v_nombres text;
  v_apellidos text;
  v_nombre text;
  v_col text;
BEGIN
  IF p_token IS NULL OR length(trim(p_token)) < 16 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Enlace inválido');
  END IF;

  SELECT * INTO v_envio
  FROM public.formularios_envios
  WHERE token = trim(p_token)
  FOR UPDATE;

  IF v_envio.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Este enlace no existe o ya no está disponible');
  END IF;

  IF lower(COALESCE(v_envio.estado, '')) <> 'pendiente' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Este formulario ya fue enviado');
  END IF;

  SELECT * INTO v_def FROM public.formularios_definiciones WHERE id = v_envio.definicion_id;
  IF v_def.id IS NULL OR v_def.activo IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'Este formulario ya no está activo');
  END IF;

  SELECT * INTO v_cliente FROM public.clientes WHERE id = v_envio.cliente_id;
  v_custom := COALESCE(v_cliente.campos_personalizados, '{}'::jsonb);

  IF v_envio.entrada_id IS NOT NULL THEN
    SELECT COALESCE(datos_personalizados, '{}'::jsonb) INTO v_tramite
    FROM public.entradas WHERE id = v_envio.entrada_id;
  END IF;
  v_tramite := COALESCE(v_tramite, '{}'::jsonb);

  IF jsonb_typeof(COALESCE(v_def.campos, '[]'::jsonb)) = 'array' THEN
    FOR v_campo IN SELECT value FROM jsonb_array_elements(COALESCE(v_def.campos, '[]'::jsonb))
    LOOP
      v_id := NULLIF(trim(COALESCE(v_campo->>'id', '')), '');
      v_label := COALESCE(NULLIF(trim(COALESCE(v_campo->>'label', '')), ''), v_id);
      v_destino := NULLIF(trim(COALESCE(v_campo->>'destino', '')), '');
      v_requerido := COALESCE((v_campo->>'requerido')::boolean, false);
      IF v_id IS NULL THEN
        CONTINUE;
      END IF;

      v_valor := NULLIF(trim(COALESCE(p_respuestas->>v_id, '')), '');
      IF v_requerido AND v_valor IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Completa el campo: ' || v_label);
      END IF;
      IF v_valor IS NULL THEN
        CONTINUE;
      END IF;

      v_respuestas := v_respuestas || jsonb_build_object(v_label, v_valor);

      IF v_destino IS NULL THEN
        CONTINUE;
      END IF;

      IF v_destino LIKE 'custom:%' THEN
        v_tramite := v_tramite || jsonb_build_object(replace(v_destino, 'custom:', ''), v_valor);
        CONTINUE;
      END IF;

      v_col := v_destino;
      IF v_col IN (
        'nombre','cpf','email','telefono','fecha_nacimiento','estado_civil','sexo',
        'nacionalidad','pais','lugar_nacimiento','estado_federal','ciudad','direccion'
      ) THEN
        IF v_col = 'nombre' THEN
          v_nombre := v_valor;
        END IF;
        UPDATE public.clientes SET
          nombre = CASE WHEN v_col = 'nombre' THEN v_valor ELSE nombre END,
          cpf = CASE WHEN v_col = 'cpf' THEN v_valor ELSE cpf END,
          email = CASE WHEN v_col = 'email' THEN v_valor ELSE email END,
          telefono = CASE WHEN v_col = 'telefono' THEN v_valor ELSE telefono END,
          fecha_nacimiento = CASE WHEN v_col = 'fecha_nacimiento' THEN v_valor ELSE fecha_nacimiento END,
          estado_civil = CASE WHEN v_col = 'estado_civil' THEN v_valor ELSE estado_civil END,
          sexo = CASE WHEN v_col = 'sexo' THEN v_valor ELSE sexo END,
          nacionalidad = CASE WHEN v_col = 'nacionalidad' THEN v_valor ELSE nacionalidad END,
          pais = CASE WHEN v_col = 'pais' THEN v_valor ELSE pais END,
          lugar_nacimiento = CASE WHEN v_col = 'lugar_nacimiento' THEN v_valor ELSE lugar_nacimiento END,
          estado_federal = CASE WHEN v_col = 'estado_federal' THEN v_valor ELSE estado_federal END,
          ciudad = CASE WHEN v_col = 'ciudad' THEN v_valor ELSE ciudad END,
          direccion = CASE WHEN v_col = 'direccion' THEN v_valor ELSE direccion END,
          modificado_en = now()
        WHERE id = v_cliente.id;
      ELSE
        IF v_col = 'nombres' THEN
          v_nombres := v_valor;
        ELSIF v_col = 'apellidos' THEN
          v_apellidos := v_valor;
        END IF;
        v_custom := v_custom || jsonb_build_object(v_col, v_valor);
      END IF;
    END LOOP;
  END IF;

  IF v_nombres IS NOT NULL OR v_apellidos IS NOT NULL THEN
    v_nombre := trim(concat_ws(' ', COALESCE(v_nombres, ''), COALESCE(v_apellidos, '')));
  END IF;

  UPDATE public.clientes
  SET
    campos_personalizados = v_custom,
    nombre = CASE
      WHEN v_nombre IS NOT NULL AND v_nombre <> '' THEN v_nombre
      ELSE nombre
    END,
    modificado_en = now()
  WHERE id = v_cliente.id;

  IF v_envio.entrada_id IS NOT NULL THEN
    UPDATE public.entradas
    SET datos_personalizados = v_tramite
    WHERE id = v_envio.entrada_id;
  END IF;

  UPDATE public.formularios_envios
  SET
    respuestas = COALESCE(p_respuestas, '{}'::jsonb),
    estado = 'completado',
    completado_en = timezone('utc'::text, now())
  WHERE id = v_envio.id;

  IF v_envio.formulario_cliente_id IS NOT NULL THEN
    UPDATE public.formularios_clientes
    SET
      respuestas = v_respuestas,
      estado = 'Completado',
      actualizado_en = timezone('utc'::text, now())
    WHERE id = v_envio.formulario_cliente_id;
  ELSE
    INSERT INTO public.formularios_clientes (
      cliente_id, entrada_id, tipo_formulario, estado, respuestas
    ) VALUES (
      v_envio.cliente_id, v_envio.entrada_id, v_def.nombre, 'Completado', v_respuestas
    );
  END IF;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.get_formulario_publico(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enviar_formulario_publico(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_formulario_publico(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enviar_formulario_publico(text, jsonb) TO anon, authenticated;

INSERT INTO public.formularios_definiciones (
  nombre, descripcion, tramite_id, plantilla_ids, campos, activo
)
SELECT
  'Renovación de pasaporte',
  'Completa tus datos para preparar las plantillas de renovación de pasaporte.',
  12,
  ARRAY['1af04de6-446d-4437-801c-76e1b4e96128']::uuid[],
  '[
    {"id":"nombres","label":"Nombres","tipo":"text","requerido":true,"destino":"nombres"},
    {"id":"apellidos","label":"Apellidos","tipo":"text","requerido":true,"destino":"apellidos"},
    {"id":"seconde_nom","label":"Segundo nombre","tipo":"text","requerido":false,"destino":"seconde_nom"},
    {"id":"fecha_nacimiento","label":"Fecha de nacimiento","tipo":"date","requerido":true,"destino":"fecha_nacimiento"},
    {"id":"lugar_nacimiento","label":"Lugar de nacimiento","tipo":"text","requerido":true,"destino":"lugar_nacimiento"},
    {"id":"sexo","label":"Sexo","tipo":"select","requerido":true,"destino":"sexo","opciones":["Masculino","Feminino"]},
    {"id":"estado_civil","label":"Estado civil","tipo":"select","requerido":false,"destino":"estado_civil","opciones":["Casado(a)","Divorciado(a)","Outro","Separado(a) Judicialmente","Solteiro(a)","União Estável","Viúvo(a)"]},
    {"id":"color_de_ojos","label":"Color de ojos","tipo":"select","requerido":true,"destino":"color_de_ojos","opciones":["CLAROS","NEGROS","PARDOS"]},
    {"id":"color_de_pelo","label":"Color de pelo","tipo":"select","requerido":true,"destino":"color_de_pelo","opciones":["CANOSO","NEGRO","RUBIO","CASTANO","ROJO","OTROS"]},
    {"id":"color_de_piel","label":"Color de piel","tipo":"select","requerido":true,"destino":"color_de_piel","opciones":["BLANCA","NEGRA","AMARILLA","MESTIZA","ALBINA"]},
    {"id":"estatura","label":"Estatura","tipo":"text","requerido":false,"destino":"estatura"},
    {"id":"nombre_padre","label":"Nombre del padre","tipo":"text","requerido":true,"destino":"nombre_padre"},
    {"id":"nombre_madre","label":"Nombre de la madre","tipo":"text","requerido":true,"destino":"nombre_madre"},
    {"id":"carnet_identidad","label":"Carnet de identidad","tipo":"text","requerido":false,"destino":"carnet_identidad"},
    {"id":"numero_pasaporte","label":"Número de pasaporte","tipo":"text","requerido":false,"destino":"numero_pasaporte"},
    {"id":"fecha_emision_pasaporte","label":"Fecha de emisión del pasaporte","tipo":"date","requerido":false,"destino":"fecha_emision_pasaporte"},
    {"id":"rnm","label":"RNM","tipo":"text","requerido":false,"destino":"rnm"},
    {"id":"telefono","label":"Teléfono","tipo":"tel","requerido":false,"destino":"telefono"},
    {"id":"email","label":"Email","tipo":"email","requerido":false,"destino":"email"},
    {"id":"direccion","label":"Dirección en Brasil","tipo":"textarea","requerido":false,"destino":"direccion"},
    {"id":"direccion_en_cuba","label":"Dirección en Cuba","tipo":"textarea","requerido":false,"destino":"direccion_en_cuba"},
    {"id":"salida_de_cuba","label":"Fecha de salida de Cuba","tipo":"date","requerido":false,"destino":"salida_de_cuba"},
    {"id":"ocupacion","label":"Ocupación","tipo":"text","requerido":false,"destino":"ocupacion"},
    {"id":"profesion","label":"Profesión","tipo":"text","requerido":false,"destino":"profesion"},
    {"id":"nivel_academico","label":"Nivel académico","tipo":"text","requerido":false,"destino":"nivel_academico"},
    {"id":"nombre_del_trabajo","label":"Nombre del trabajo","tipo":"text","requerido":false,"destino":"nombre_del_trabajo"},
    {"id":"direccion_del_trabajo","label":"Dirección del trabajo","tipo":"textarea","requerido":false,"destino":"direccion_del_trabajo"},
    {"id":"nombre_anterior","label":"Nombre anterior","tipo":"text","requerido":false,"destino":"nombre_anterior"},
    {"id":"lugar_emision","label":"Lugar de emisión","tipo":"text","requerido":false,"destino":"lugar_emision"},
    {"id":"registro_civil","label":"Registro civil","tipo":"text","requerido":false,"destino":"registro_civil"},
    {"id":"tomo","label":"Tomo","tipo":"text","requerido":false,"destino":"tomo"},
    {"id":"folio","label":"Folio","tipo":"text","requerido":false,"destino":"folio"}
  ]'::jsonb,
  true
WHERE NOT EXISTS (
  SELECT 1 FROM public.formularios_definiciones WHERE nombre = 'Renovación de pasaporte'
);

NOTIFY pgrst, 'reload schema';
