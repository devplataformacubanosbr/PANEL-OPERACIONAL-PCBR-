-- ===========================================================================
-- Migración 19: cuestionario completo del portal y formulario en el perfil
-- ===========================================================================
-- El cliente responde cada dato. Las respuestas quedan en
-- formularios_clientes.respuestas y, si el perfil estaba vacío, también
-- en clientes / campos_personalizados.
-- ===========================================================================

CREATE OR REPLACE FUNCTION public._portal_texto(p_obj jsonb, p_key text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT NULLIF(trim(COALESCE(p_obj->>p_key, '')), '');
$$;

CREATE OR REPLACE FUNCTION public._portal_valor_perfil(p_valor text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_valor IS NULL THEN NULL
    WHEN lower(trim(p_valor)) IN ('no tiene', 'no tengo', 'no aplica', 'no sé', 'no se', 'n/a', '-') THEN NULL
    ELSE NULLIF(trim(p_valor), '')
  END;
$$;

CREATE OR REPLACE FUNCTION public._portal_custom_obj(p_raw jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_raw IS NULL THEN '{}'::jsonb
    WHEN jsonb_typeof(p_raw) = 'object' THEN p_raw
    ELSE '{}'::jsonb
  END;
$$;

REVOKE ALL ON FUNCTION public._portal_texto(jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._portal_valor_perfil(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._portal_custom_obj(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_formulario_pendiente_portal(
  p_identificador text,
  p_clave text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cliente_id bigint;
  v_cliente public.clientes%ROWTYPE;
  v_form public.formularios_clientes%ROWTYPE;
  v_entrada public.entradas%ROWTYPE;
  v_campos jsonb;
  v_custom jsonb;
BEGIN
  v_cliente_id := public._portal_cliente_autenticado(p_identificador, p_clave);
  IF v_cliente_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Credenciales inválidas');
  END IF;

  SELECT * INTO v_cliente FROM public.clientes WHERE id = v_cliente_id;
  v_custom := public._portal_custom_obj(v_cliente.campos_personalizados);

  SELECT f.*
  INTO v_form
  FROM public.formularios_clientes f
  WHERE f.cliente_id = v_cliente_id
    AND lower(COALESCE(f.estado, '')) = 'pendiente'
  ORDER BY f.creado_en ASC
  LIMIT 1;

  IF v_form.id IS NULL THEN
    RETURN jsonb_build_object('success', true, 'formulario', NULL);
  END IF;

  IF v_form.entrada_id IS NOT NULL THEN
    SELECT * INTO v_entrada FROM public.entradas WHERE id = v_form.entrada_id;
  END IF;

  SELECT COALESCE(tc.campos_config, '[]'::jsonb)
  INTO v_campos
  FROM public.tramites_catalogo tc
  WHERE tc.activo = true
    AND upper(trim(tc.nombre)) = upper(trim(COALESCE(v_entrada.servicio, v_form.tipo_formulario)))
  LIMIT 1;

  RETURN jsonb_build_object(
    'success', true,
    'formulario', jsonb_build_object(
      'id', v_form.id,
      'entrada_id', v_form.entrada_id,
      'tipo_formulario', v_form.tipo_formulario,
      'servicio', COALESCE(v_entrada.servicio, v_form.tipo_formulario),
      'estado', v_form.estado,
      'campos_tramite', COALESCE(v_campos, '[]'::jsonb),
      'perfil', jsonb_build_object(
        'nombre', v_cliente.nombre,
        'cpf', v_cliente.cpf,
        'telefono', v_cliente.telefono,
        'email', v_cliente.email,
        'nacionalidad', v_cliente.nacionalidad,
        'fecha_nacimiento', v_cliente.fecha_nacimiento,
        'sexo', v_cliente.sexo,
        'estado_civil', v_cliente.estado_civil,
        'direccion', v_cliente.direccion,
        'lugar_nacimiento', v_cliente.lugar_nacimiento,
        'pais', v_cliente.pais,
        'estado_federal', v_cliente.estado_federal,
        'ciudad', v_cliente.ciudad,
        'nombre_padre', v_custom->>'nombre_padre',
        'nombre_madre', v_custom->>'nombre_madre',
        'carnet_identidad', v_custom->>'carnet_identidad',
        'numero_pasaporte', v_custom->>'numero_pasaporte',
        'fecha_emision_pasaporte', v_custom->>'fecha_emision_pasaporte',
        'fecha_vencimiento_pasaporte', v_custom->>'fecha_vencimiento_pasaporte',
        'rnm', v_custom->>'rnm',
        'numero_refugio', v_custom->>'numero_refugio',
        'fecha_vencimiento_refugio', v_custom->>'fecha_vencimiento_refugio',
        'fecha_entrada_brasil', v_custom->>'fecha_entrada_brasil',
        'lugar_entrada_brasil', v_custom->>'lugar_entrada_brasil',
        'policia_federal', v_custom->>'policia_federal'
      ),
      'datos_tramite', COALESCE(v_entrada.datos_personalizados, '{}'::jsonb)
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.enviar_formulario_portal(
  p_identificador text,
  p_clave text,
  p_formulario_id uuid,
  p_perfil jsonb,
  p_tramite jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cliente_id bigint;
  v_form public.formularios_clientes%ROWTYPE;
  v_cliente public.clientes%ROWTYPE;
  v_entrada public.entradas%ROWTYPE;
  v_campos jsonb := '[]'::jsonb;
  v_campo jsonb;
  v_ord bigint;
  v_respuestas jsonb := '{}'::jsonb;
  v_datos jsonb;
  v_custom jsonb;
  v_nombre text;
  v_valor text;
  v_perfil_valor text;
  v_id text;
  v_label text;
  v_key text;
BEGIN
  v_cliente_id := public._portal_cliente_autenticado(p_identificador, p_clave);
  IF v_cliente_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Credenciales inválidas');
  END IF;

  SELECT * INTO v_form
  FROM public.formularios_clientes
  WHERE id = p_formulario_id
    AND cliente_id = v_cliente_id;

  IF v_form.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Formulario no encontrado');
  END IF;

  IF lower(COALESCE(v_form.estado, '')) <> 'pendiente' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Este formulario ya fue enviado');
  END IF;

  SELECT * INTO v_cliente FROM public.clientes WHERE id = v_cliente_id;
  v_custom := public._portal_custom_obj(v_cliente.campos_personalizados);

  v_nombre := public._portal_texto(p_perfil, 'nombre');
  IF v_nombre IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'El nombre es obligatorio');
  END IF;

  IF public._portal_texto(p_perfil, 'nacionalidad') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'La nacionalidad es obligatoria');
  END IF;

  IF public._portal_texto(p_perfil, 'fecha_nacimiento') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'La fecha de nacimiento es obligatoria');
  END IF;

  v_respuestas := jsonb_build_object(
    'Nombre', v_nombre,
    'CPF', COALESCE(public._portal_texto(p_perfil, 'cpf'), 'No tiene'),
    'Teléfono', COALESCE(public._portal_texto(p_perfil, 'telefono'), 'No tiene'),
    'Email', COALESCE(public._portal_texto(p_perfil, 'email'), 'No tiene'),
    'Nacionalidad', public._portal_texto(p_perfil, 'nacionalidad'),
    'Fecha de nacimiento', public._portal_texto(p_perfil, 'fecha_nacimiento'),
    'Sexo', COALESCE(public._portal_texto(p_perfil, 'sexo'), 'No tiene'),
    'Estado civil', COALESCE(public._portal_texto(p_perfil, 'estado_civil'), 'No tiene'),
    'Lugar de nacimiento', COALESCE(public._portal_texto(p_perfil, 'lugar_nacimiento'), 'No tiene'),
    'País de origen', COALESCE(public._portal_texto(p_perfil, 'pais'), 'No tiene'),
    'Estado de origen', COALESCE(public._portal_texto(p_perfil, 'estado_federal'), 'No tiene'),
    'Ciudad de origen', COALESCE(public._portal_texto(p_perfil, 'ciudad'), 'No tiene'),
    'Dirección', COALESCE(public._portal_texto(p_perfil, 'direccion'), 'No tiene'),
    'Nombre del padre', COALESCE(public._portal_texto(p_perfil, 'nombre_padre'), 'No tiene'),
    'Nombre de la madre', COALESCE(public._portal_texto(p_perfil, 'nombre_madre'), 'No tiene'),
    'Carnet de identidad', COALESCE(public._portal_texto(p_perfil, 'carnet_identidad'), 'No tiene'),
    'Pasaporte', COALESCE(public._portal_texto(p_perfil, 'numero_pasaporte'), 'No tiene'),
    'Fecha emisión pasaporte', COALESCE(public._portal_texto(p_perfil, 'fecha_emision_pasaporte'), 'No tiene'),
    'Fecha vencimiento pasaporte', COALESCE(public._portal_texto(p_perfil, 'fecha_vencimiento_pasaporte'), 'No tiene'),
    'RNM', COALESCE(public._portal_texto(p_perfil, 'rnm'), 'No tiene'),
    'Protocolo de refugio', COALESCE(public._portal_texto(p_perfil, 'numero_refugio'), 'No tiene'),
    'Fecha vencimiento refugio', COALESCE(public._portal_texto(p_perfil, 'fecha_vencimiento_refugio'), 'No tiene'),
    'Entrada a Brasil', COALESCE(public._portal_texto(p_perfil, 'fecha_entrada_brasil'), 'No tiene'),
    'Lugar de entrada', COALESCE(public._portal_texto(p_perfil, 'lugar_entrada_brasil'), 'No tiene'),
    'Policía Federal', COALESCE(public._portal_texto(p_perfil, 'policia_federal'), 'No tiene')
  );

  IF v_form.entrada_id IS NOT NULL THEN
    SELECT * INTO v_entrada FROM public.entradas WHERE id = v_form.entrada_id;
    SELECT COALESCE(tc.campos_config, '[]'::jsonb)
    INTO v_campos
    FROM public.tramites_catalogo tc
    WHERE tc.activo = true
      AND upper(trim(tc.nombre)) = upper(trim(COALESCE(v_entrada.servicio, v_form.tipo_formulario)))
    LIMIT 1;
  END IF;

  v_datos := COALESCE(v_entrada.datos_personalizados, '{}'::jsonb);

  IF jsonb_typeof(COALESCE(v_campos, '[]'::jsonb)) = 'array' THEN
    FOR v_campo, v_ord IN
      SELECT t.value, t.ordinality
      FROM jsonb_array_elements(COALESCE(v_campos, '[]'::jsonb)) WITH ORDINALITY AS t(value, ordinality)
    LOOP
      v_id := NULLIF(trim(COALESCE(v_campo->>'id', '')), '');
      v_label := COALESCE(NULLIF(trim(COALESCE(v_campo->>'label', '')), ''), v_id);
      IF v_id IS NULL OR lower(COALESCE(v_label, '')) = 'nuevo campo' THEN
        CONTINUE;
      END IF;
      v_key := v_id || '_' || v_ord::text;
      v_valor := COALESCE(
        public._portal_texto(p_tramite, v_key),
        public._portal_texto(p_tramite, v_id)
      );
      IF v_valor IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Completa el campo: ' || v_label);
      END IF;
      v_respuestas := v_respuestas || jsonb_build_object(v_label, v_valor);
      v_datos := v_datos || jsonb_build_object(v_id, v_valor);
    END LOOP;
  END IF;

  UPDATE public.formularios_clientes
  SET
    respuestas = v_respuestas,
    estado = 'Completado',
    actualizado_en = timezone('utc'::text, now())
  WHERE id = v_form.id;

  UPDATE public.clientes
  SET
    nombre = CASE
      WHEN nombre IS NULL OR trim(nombre) = '' OR nombre ILIKE 'Cliente Kommo %' THEN v_nombre
      ELSE nombre
    END,
    cpf = COALESCE(NULLIF(trim(cpf), ''), public._portal_valor_perfil(p_perfil->>'cpf')),
    telefono = COALESCE(NULLIF(trim(telefono), ''), public._portal_valor_perfil(p_perfil->>'telefono')),
    email = COALESCE(NULLIF(trim(email), ''), public._portal_valor_perfil(p_perfil->>'email')),
    nacionalidad = COALESCE(NULLIF(trim(nacionalidad), ''), public._portal_valor_perfil(p_perfil->>'nacionalidad')),
    fecha_nacimiento = COALESCE(NULLIF(trim(fecha_nacimiento), ''), public._portal_valor_perfil(p_perfil->>'fecha_nacimiento')),
    sexo = COALESCE(NULLIF(trim(sexo), ''), public._portal_valor_perfil(p_perfil->>'sexo')),
    estado_civil = COALESCE(NULLIF(trim(estado_civil), ''), public._portal_valor_perfil(p_perfil->>'estado_civil')),
    direccion = COALESCE(NULLIF(trim(direccion), ''), public._portal_valor_perfil(p_perfil->>'direccion')),
    lugar_nacimiento = COALESCE(NULLIF(trim(lugar_nacimiento), ''), public._portal_valor_perfil(p_perfil->>'lugar_nacimiento')),
    pais = COALESCE(NULLIF(trim(pais), ''), public._portal_valor_perfil(p_perfil->>'pais')),
    estado_federal = COALESCE(NULLIF(trim(estado_federal), ''), public._portal_valor_perfil(p_perfil->>'estado_federal')),
    ciudad = COALESCE(NULLIF(trim(ciudad), ''), public._portal_valor_perfil(p_perfil->>'ciudad')),
    modificado_en = now()
  WHERE id = v_cliente_id;

  -- Completa solo las claves migratorias que todavía están vacías.
  FOREACH v_id IN ARRAY ARRAY[
    'nombre_padre', 'nombre_madre', 'carnet_identidad', 'numero_pasaporte',
    'fecha_emision_pasaporte', 'fecha_vencimiento_pasaporte', 'rnm',
    'numero_refugio', 'fecha_vencimiento_refugio', 'fecha_entrada_brasil',
    'lugar_entrada_brasil', 'policia_federal'
  ]
  LOOP
    v_perfil_valor := public._portal_valor_perfil(p_perfil->>v_id);
    IF v_perfil_valor IS NOT NULL AND NULLIF(trim(COALESCE(v_custom->>v_id, '')), '') IS NULL THEN
      v_custom := v_custom || jsonb_build_object(v_id, v_perfil_valor);
    END IF;
  END LOOP;

  UPDATE public.clientes
  SET campos_personalizados = v_custom
  WHERE id = v_cliente_id;

  IF v_form.entrada_id IS NOT NULL THEN
    UPDATE public.entradas
    SET datos_personalizados = v_datos
    WHERE id = v_form.entrada_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'formulario_id', v_form.id);
END;
$$;

REVOKE ALL ON FUNCTION public.get_formulario_pendiente_portal(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enviar_formulario_portal(text, text, uuid, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_formulario_pendiente_portal(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enviar_formulario_portal(text, text, uuid, jsonb, jsonb) TO anon, authenticated;
