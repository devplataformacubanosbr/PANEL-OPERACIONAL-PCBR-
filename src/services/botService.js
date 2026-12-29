import { supabase } from '../supabaseClient';

/**
 * Configuración del bot de WhatsApp (horarios, plantillas, umbrales de spam,
 * prompt de IA). Fila única en `configuracion_bot` (empresa única, sin
 * multi-tenant). Se edita desde Configuración > WhatsApp & Bot.
 */
export const getConfiguracionBot = async () => {
  const { data, error } = await supabase
    .from('configuracion_bot')
    .select('*')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
};

export const saveConfiguracionBot = async (updates) => {
  const current = await getConfiguracionBot();
  const payload = {
    ...updates,
    actualizado_en: new Date().toISOString(),
  };

  if (current?.id) {
    const { data, error } = await supabase
      .from('configuracion_bot')
      .update(payload)
      .eq('id', current.id)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  const { data, error } = await supabase
    .from('configuracion_bot')
    .insert(payload)
    .select()
    .single();
  if (error) throw error;
  return data;
};
