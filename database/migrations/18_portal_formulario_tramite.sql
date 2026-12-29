-- ===========================================================================
-- Migración 18: formulario del trámite en el portal de clientes
-- ===========================================================================
-- El portal corre como `anon` (login propio por numero_cliente/clave).
-- Estas funciones revalidan credenciales en cada llamada y nunca confían
-- en un cliente_id enviado por el navegador.
-- ===========================================================================

CREATE INDEX IF NOT EXISTS formularios_clientes_cliente_estado_idx
  ON public.formularios_clientes (cliente_id, estado);

CREATE OR REPLACE FUNCTION public._portal_cliente_autenticado(
  p_identificador text,
  p_clave text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_login jsonb;
BEGIN
  v_login := public.login_cliente_portal(p_identificador, p_clave);
  IF v_login IS NULL OR COALESCE((v_login->>'success')::boolean, false) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  RETURN (v_login->'cliente'->>'id')::bigint;
END;
$$;

REVOKE ALL ON FUNCTION public._portal_cliente_autenticado(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._portal_cliente_autenticado(text, text) FROM anon, authenticated;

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
BEGIN
  v_cliente_id := public._portal_cliente_autenticado(p_identificador, p_clave);
  IF v_cliente_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Credenciales inválidas');
  END IF;

  SELECT * INTO v_cliente FROM public.clientes WHERE id = v_cliente_id;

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
        'lugar_nacimiento', v_cliente.lugar_nacimiento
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
  v_respuestas jsonb := '{}'::jsonb;
  v_datos jsonb;
  v_nombre text;
  v_valor text;
  v_id text;
  v_label text;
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

  v_nombre := NULLIF(trim(COALESCE(p_perfil->>'nombre', '')), '');
  IF v_nombre IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'El nombre es obligatorio');
  END IF;

  v_respuestas := jsonb_build_object(
    'Nombre', v_nombre,
    'CPF', NULLIF(trim(COALESCE(p_perfil->>'cpf', '')), ''),
    'Teléfono', NULLIF(trim(COALESCE(p_perfil->>'telefono', '')), ''),
    'Email', NULLIF(trim(COALESCE(p_perfil->>'email', '')), ''),
    'Nacionalidad', NULLIF(trim(COALESCE(p_perfil->>'nacionalidad', '')), ''),
    'Fecha de nacimiento', NULLIF(trim(COALESCE(p_perfil->>'fecha_nacimiento', '')), ''),
    'Sexo', NULLIF(trim(COALESCE(p_perfil->>'sexo', '')), ''),
    'Estado civil', NULLIF(trim(COALESCE(p_perfil->>'estado_civil', '')), ''),
    'Dirección', NULLIF(trim(COALESCE(p_perfil->>'direccion', '')), ''),
    'Lugar de nacimiento', NULLIF(trim(COALESCE(p_perfil->>'lugar_nacimiento', '')), '')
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
    FOR v_campo IN SELECT value FROM jsonb_array_elements(COALESCE(v_campos, '[]'::jsonb))
    LOOP
      v_id := NULLIF(trim(COALESCE(v_campo->>'id', '')), '');
      v_label := COALESCE(NULLIF(trim(COALESCE(v_campo->>'label', '')), ''), v_id);
      IF v_id IS NULL THEN
        CONTINUE;
      END IF;
      v_valor := NULLIF(trim(COALESCE(p_tramite->>v_id, '')), '');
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
    cpf = COALESCE(NULLIF(trim(cpf), ''), NULLIF(trim(COALESCE(p_perfil->>'cpf', '')), '')),
    telefono = COALESCE(NULLIF(trim(telefono), ''), NULLIF(trim(COALESCE(p_perfil->>'telefono', '')), '')),
    email = COALESCE(NULLIF(trim(email), ''), NULLIF(trim(COALESCE(p_perfil->>'email', '')), '')),
    nacionalidad = COALESCE(NULLIF(trim(nacionalidad), ''), NULLIF(trim(COALESCE(p_perfil->>'nacionalidad', '')), '')),
    fecha_nacimiento = COALESCE(NULLIF(trim(fecha_nacimiento), ''), NULLIF(trim(COALESCE(p_perfil->>'fecha_nacimiento', '')), '')),
    sexo = COALESCE(NULLIF(trim(sexo), ''), NULLIF(trim(COALESCE(p_perfil->>'sexo', '')), '')),
    estado_civil = COALESCE(NULLIF(trim(estado_civil), ''), NULLIF(trim(COALESCE(p_perfil->>'estado_civil', '')), '')),
    direccion = COALESCE(NULLIF(trim(direccion), ''), NULLIF(trim(COALESCE(p_perfil->>'direccion', '')), '')),
    lugar_nacimiento = COALESCE(NULLIF(trim(lugar_nacimiento), ''), NULLIF(trim(COALESCE(p_perfil->>'lugar_nacimiento', '')), '')),
    modificado_en = now()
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
