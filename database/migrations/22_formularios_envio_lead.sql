-- ===========================================================================
-- Migración 22: el atendente envía el formulario con el ID de lead de Kommo.
-- Al responder, se busca el trámite por ese lead y los datos quedan en la
-- ficha y en el trámite.
-- ===========================================================================

ALTER TABLE public.formularios_envios
  ADD COLUMN IF NOT EXISTS id_lead bigint;

CREATE INDEX IF NOT EXISTS formularios_envios_lead_idx
  ON public.formularios_envios (id_lead, creado_en DESC);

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

  IF v_envio.entrada_id IS NOT NULL THEN
    SELECT * INTO v_entrada FROM public.entradas WHERE id = v_envio.entrada_id;
  ELSIF v_envio.id_lead IS NOT NULL THEN
    SELECT * INTO v_entrada
    FROM public.entradas
    WHERE id_lead = v_envio.id_lead
    LIMIT 1;
  END IF;

  IF v_envio.cliente_id IS NOT NULL THEN
    SELECT * INTO v_cliente FROM public.clientes WHERE id = v_envio.cliente_id;
  ELSIF v_entrada.id_cliente IS NOT NULL THEN
    SELECT * INTO v_cliente FROM public.clientes WHERE id = v_entrada.id_cliente;
  ELSIF v_envio.id_kommo IS NOT NULL THEN
    SELECT * INTO v_cliente
    FROM public.clientes
    WHERE id_kommo = v_envio.id_kommo
    ORDER BY id ASC
    LIMIT 1;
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
      ELSIF v_cliente.id IS NOT NULL THEN
        v_valor := public._formulario_valor_cliente(v_cliente, v_destino);
      ELSE
        v_valor := NULL;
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
  v_entrada public.entradas%ROWTYPE;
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
  v_cpf text;
  v_telefono text;
  v_email text;
  v_col text;
  v_kommo text;
  v_lead bigint;
  v_tramite_nombre text;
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

  IF jsonb_typeof(COALESCE(v_def.campos, '[]'::jsonb)) = 'array' THEN
    FOR v_campo IN SELECT value FROM jsonb_array_elements(COALESCE(v_def.campos, '[]'::jsonb))
    LOOP
      v_id := NULLIF(trim(COALESCE(v_campo->>'id', '')), '');
      v_label := COALESCE(NULLIF(trim(COALESCE(v_campo->>'label', '')), ''), v_id);
      v_requerido := COALESCE((v_campo->>'requerido')::boolean, false);
      IF v_id IS NULL THEN
        CONTINUE;
      END IF;
      v_valor := NULLIF(trim(COALESCE(p_respuestas->>v_id, '')), '');
      IF v_requerido AND v_valor IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Completa el campo: ' || v_label);
      END IF;
    END LOOP;
  END IF;

  v_nombres := public._formulario_respuesta_por_destino(v_def.campos, p_respuestas, 'nombres');
  v_apellidos := public._formulario_respuesta_por_destino(v_def.campos, p_respuestas, 'apellidos');
  v_nombre := COALESCE(
    public._formulario_respuesta_por_destino(v_def.campos, p_respuestas, 'nombre'),
    NULLIF(trim(concat_ws(' ', COALESCE(v_nombres, ''), COALESCE(v_apellidos, ''))), '')
  );
  v_cpf := public._formulario_respuesta_por_destino(v_def.campos, p_respuestas, 'cpf');
  v_telefono := public._formulario_respuesta_por_destino(v_def.campos, p_respuestas, 'telefono');
  v_email := public._formulario_respuesta_por_destino(v_def.campos, p_respuestas, 'email');
  v_kommo := public._formulario_kommo_id(v_envio.id_kommo);
  v_lead := v_envio.id_lead;

  IF v_envio.entrada_id IS NOT NULL THEN
    SELECT * INTO v_entrada FROM public.entradas WHERE id = v_envio.entrada_id;
  END IF;

  IF v_entrada.id IS NULL AND v_lead IS NOT NULL THEN
    SELECT * INTO v_entrada
    FROM public.entradas
    WHERE id_lead = v_lead
    LIMIT 1;
  END IF;

  IF v_entrada.id IS NOT NULL THEN
    v_envio.entrada_id := v_entrada.id;
    IF v_entrada.id_cliente IS NOT NULL THEN
      SELECT * INTO v_cliente FROM public.clientes WHERE id = v_entrada.id_cliente;
    END IF;
    IF v_kommo IS NULL THEN
      v_kommo := public._formulario_kommo_id(COALESCE(v_entrada.id_kommo, v_cliente.id_kommo));
    END IF;
  END IF;

  IF v_cliente.id IS NULL AND v_envio.cliente_id IS NOT NULL THEN
    SELECT * INTO v_cliente FROM public.clientes WHERE id = v_envio.cliente_id;
  END IF;

  IF v_cliente.id IS NULL AND v_kommo IS NOT NULL THEN
    SELECT * INTO v_cliente
    FROM public.clientes
    WHERE id_kommo = v_kommo
    ORDER BY id ASC
    LIMIT 1;
  END IF;

  IF v_cliente.id IS NULL AND v_cpf IS NOT NULL THEN
    SELECT * INTO v_cliente
    FROM public.clientes
    WHERE regexp_replace(COALESCE(cpf, ''), '\D', '', 'g') = regexp_replace(v_cpf, '\D', '', 'g')
    ORDER BY id ASC
    LIMIT 1;
  END IF;

  IF v_cliente.id IS NULL THEN
    IF v_nombre IS NULL THEN
      v_nombre := CASE
        WHEN v_lead IS NOT NULL THEN 'Lead Kommo ' || v_lead::text
        WHEN v_kommo IS NOT NULL THEN 'Cliente Kommo ' || v_kommo
        ELSE NULL
      END;
    END IF;
    IF v_nombre IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Completa el nombre para crear la ficha');
    END IF;
    INSERT INTO public.clientes (
      id_kommo, nombre, cpf, telefono, email, estado_cliente, canal_adquisicion
    ) VALUES (
      v_kommo,
      v_nombre,
      v_cpf,
      v_telefono,
      v_email,
      'nuevo',
      'Formulario atendente'
    )
    RETURNING * INTO v_cliente;
  ELSIF v_kommo IS NOT NULL AND (v_cliente.id_kommo IS NULL OR trim(v_cliente.id_kommo) = '') THEN
    UPDATE public.clientes
    SET id_kommo = v_kommo, modificado_en = now()
    WHERE id = v_cliente.id;
    v_cliente.id_kommo := v_kommo;
  END IF;

  IF v_def.tramite_id IS NOT NULL THEN
    SELECT nombre INTO v_tramite_nombre
    FROM public.tramites_catalogo
    WHERE id = v_def.tramite_id;
  END IF;

  IF v_envio.entrada_id IS NULL AND v_lead IS NOT NULL THEN
    INSERT INTO public.entradas (
      id_cliente, id_kommo, id_lead, servicio, cliente, telefono, email, cpf, estado_tramite
    ) VALUES (
      v_cliente.id,
      COALESCE(v_kommo, v_cliente.id_kommo),
      v_lead,
      COALESCE(v_tramite_nombre, 'TRÁMITE DESDE FORMULARIO'),
      COALESCE(v_nombre, v_cliente.nombre),
      COALESCE(v_telefono, v_cliente.telefono),
      COALESCE(v_email, v_cliente.email),
      COALESCE(v_cpf, v_cliente.cpf),
      'pendiente'
    )
    RETURNING id INTO v_envio.entrada_id;
  ELSIF v_envio.entrada_id IS NULL AND v_tramite_nombre IS NOT NULL THEN
    SELECT id INTO v_envio.entrada_id
    FROM public.entradas
    WHERE id_cliente = v_cliente.id
      AND upper(trim(COALESCE(servicio, ''))) = upper(trim(v_tramite_nombre))
    ORDER BY creado_en DESC
    LIMIT 1;

    IF v_envio.entrada_id IS NULL THEN
      INSERT INTO public.entradas (
        id_cliente, id_kommo, servicio, cliente, telefono, email, cpf, estado_tramite
      ) VALUES (
        v_cliente.id,
        COALESCE(v_kommo, v_cliente.id_kommo),
        v_tramite_nombre,
        COALESCE(v_nombre, v_cliente.nombre),
        COALESCE(v_telefono, v_cliente.telefono),
        COALESCE(v_email, v_cliente.email),
        COALESCE(v_cpf, v_cliente.cpf),
        'pendiente'
      )
      RETURNING id INTO v_envio.entrada_id;
    END IF;
  END IF;

  IF v_envio.entrada_id IS NOT NULL AND v_lead IS NOT NULL THEN
    UPDATE public.entradas
    SET
      id_lead = COALESCE(id_lead, v_lead),
      id_cliente = COALESCE(id_cliente, v_cliente.id),
      id_kommo = COALESCE(NULLIF(trim(id_kommo), ''), v_kommo, v_cliente.id_kommo)
    WHERE id = v_envio.entrada_id;
  END IF;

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
      IF v_id IS NULL THEN
        CONTINUE;
      END IF;

      v_valor := NULLIF(trim(COALESCE(p_respuestas->>v_id, '')), '');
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
    id_kommo = COALESCE(NULLIF(trim(id_kommo), ''), v_kommo),
    modificado_en = now()
  WHERE id = v_cliente.id;

  IF v_envio.entrada_id IS NOT NULL THEN
    UPDATE public.entradas
    SET datos_personalizados = v_tramite
    WHERE id = v_envio.entrada_id;
  END IF;

  UPDATE public.formularios_envios
  SET
    cliente_id = v_cliente.id,
    entrada_id = v_envio.entrada_id,
    id_kommo = COALESCE(v_kommo, id_kommo),
    id_lead = COALESCE(v_lead, id_lead),
    respuestas = COALESCE(p_respuestas, '{}'::jsonb),
    estado = 'completado',
    completado_en = timezone('utc'::text, now())
  WHERE id = v_envio.id;

  IF v_envio.formulario_cliente_id IS NOT NULL THEN
    UPDATE public.formularios_clientes
    SET
      cliente_id = v_cliente.id,
      entrada_id = v_envio.entrada_id,
      respuestas = v_respuestas,
      estado = 'Completado',
      actualizado_en = timezone('utc'::text, now())
    WHERE id = v_envio.formulario_cliente_id;
  ELSE
    INSERT INTO public.formularios_clientes (
      cliente_id, entrada_id, tipo_formulario, estado, respuestas
    ) VALUES (
      v_cliente.id, v_envio.entrada_id, v_def.nombre, 'Completado', v_respuestas
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'cliente_id', v_cliente.id,
    'entrada_id', v_envio.entrada_id,
    'id_lead', v_lead
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_formulario_publico(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enviar_formulario_publico(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_formulario_publico(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enviar_formulario_publico(text, jsonb) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
