import { supabase } from '../supabaseClient';

// Campos que ya no son columnas reales de `clientes` (se movieron a
// campos_personalizados JSONB, ver clientView.constants.js FIXED_FIELDS_CATALOG
// vs. config_campos_clientes) — si vinieran en `mergedData` como columnas
// sueltas, un .update() plano los escribiría en columnas que ya nadie lee.
const DYNAMIC_MERGE_FIELDS = new Set([
    'rnm', 'numero_refugio', 'fecha_vencimiento_refugio', 'numero_pasaporte',
    'fecha_emision_pasaporte', 'fecha_vencimiento_pasaporte', 'carnet_identidad',
    'policia_federal', 'fecha_entrada_brasil', 'lugar_entrada_brasil',
    'nombre_madre', 'nombre_padre', 'tramite',
]);

// Tablas con ON DELETE CASCADE hacia `clientes` (ver database/standalone/001_schema.sql).
// Si no se reasignan antes de borrar el duplicado, Postgres las borra en
// cascada junto con él — se perdían silenciosamente chats, documentos
// pendientes, notificaciones, formularios e historial en cada fusión.
const CASCADE_CHILD_TABLES = [
    { table: 'documentos_operacionales', column: 'id_cliente' },
    { table: 'historial_clientes', column: 'cliente_id' },
    { table: 'mensajes', column: 'cliente_id' },
    { table: 'ai_chats', column: 'cliente_id' },
    { table: 'documentos_pendientes', column: 'cliente_id' },
    { table: 'notificaciones_equipo', column: 'cliente_id' },
    { table: 'entradas', column: 'id_cliente' },
    { table: 'formularios_clientes', column: 'cliente_id' },
    { table: 'historial_cambios', column: 'id_cliente' },
];

async function reassignVinculados(keepContactId, contactToDelete) {
    const { data: links, error } = await supabase
        .from('entrada_clientes_vinculados')
        .select('id, entrada_id')
        .eq('cliente_id', contactToDelete);
    if (error) throw error;

    for (const link of links || []) {
        const { data: existing } = await supabase
            .from('entrada_clientes_vinculados')
            .select('id')
            .eq('entrada_id', link.entrada_id)
            .eq('cliente_id', keepContactId)
            .limit(1);
        if (existing && existing.length > 0) {
            const { error: delErr } = await supabase.from('entrada_clientes_vinculados').delete().eq('id', link.id);
            if (delErr) throw delErr;
        } else {
            const { error: upErr } = await supabase
                .from('entrada_clientes_vinculados')
                .update({ cliente_id: keepContactId })
                .eq('id', link.id);
            if (upErr) throw upErr;
        }
    }
}

async function rewireRelations(keepContactId, contactToDelete) {
    const { data: rels, error } = await supabase
        .from('relaciones_clientes')
        .select('id, cliente_id, cliente_relacionado_id')
        .or(`cliente_id.eq.${contactToDelete},cliente_relacionado_id.eq.${contactToDelete}`);
    if (error) throw error;

    for (const rel of rels || []) {
        const nextA = String(rel.cliente_id) === String(contactToDelete) ? keepContactId : rel.cliente_id;
        const nextB = String(rel.cliente_relacionado_id) === String(contactToDelete) ? keepContactId : rel.cliente_relacionado_id;

        if (String(nextA) === String(nextB)) {
            const { error: delErr } = await supabase.from('relaciones_clientes').delete().eq('id', rel.id);
            if (delErr) throw delErr;
            continue;
        }

        const { data: existing } = await supabase
            .from('relaciones_clientes')
            .select('id')
            .or(`and(cliente_id.eq.${nextA},cliente_relacionado_id.eq.${nextB}),and(cliente_id.eq.${nextB},cliente_relacionado_id.eq.${nextA})`)
            .neq('id', rel.id)
            .limit(1);

        if (existing && existing.length > 0) {
            const { error: delErr } = await supabase.from('relaciones_clientes').delete().eq('id', rel.id);
            if (delErr) throw delErr;
        } else {
            const { error: upErr } = await supabase
                .from('relaciones_clientes')
                .update({ cliente_id: nextA, cliente_relacionado_id: nextB })
                .eq('id', rel.id);
            if (upErr) throw upErr;
        }
    }
}

async function buildKeepUpdate(keepContactId, mergedData) {
    const flatData = {};
    const dynamicData = {};
    for (const [key, value] of Object.entries(mergedData)) {
        if (DYNAMIC_MERGE_FIELDS.has(key)) {
            dynamicData[key] = value;
        } else {
            flatData[key] = value;
        }
    }

    if (Object.keys(dynamicData).length > 0 || flatData.campos_personalizados) {
        const { data: currentClient } = await supabase
            .from('clientes')
            .select('campos_personalizados')
            .eq('id', keepContactId)
            .single();
        flatData.campos_personalizados = {
            ...(currentClient?.campos_personalizados || {}),
            ...(flatData.campos_personalizados || {}),
            ...dynamicData
        };
    }
    return flatData;
}

// Función para fusionar múltiples contactos (2 o más)
export const mergeContacts = async (keepContactId, contactIdsToDelete, mergedData) => {
    try {
        if (!Array.isArray(contactIdsToDelete)) {
            contactIdsToDelete = [contactIdsToDelete];
        }

        if (contactIdsToDelete.length === 0) {
            throw new Error('Debe proporcionar al menos un contacto para eliminar');
        }

        const keepUpdate = await buildKeepUpdate(keepContactId, mergedData);

        for (const contactToDelete of contactIdsToDelete) {
            for (const { table, column } of CASCADE_CHILD_TABLES) {
                const { error: childErr } = await supabase
                    .from(table)
                    .update({ [column]: keepContactId })
                    .eq(column, contactToDelete);
                if (childErr) throw new Error(`Error reasignando ${table}: ${childErr.message}`);
            }

            await reassignVinculados(keepContactId, contactToDelete);
            await rewireRelations(keepContactId, contactToDelete);

            const { error: deleteError } = await supabase
                .from('clientes')
                .delete()
                .eq('id', contactToDelete);

            if (deleteError) {
                throw new Error(`Error al eliminar contacto ${contactToDelete}: ${deleteError.message}`);
            }
        }

        if (Object.keys(keepUpdate).length > 0) {
            const { error: updateError } = await supabase
                .from('clientes')
                .update(keepUpdate)
                .eq('id', keepContactId);

            if (updateError) {
                console.error('Detalles del error de actualización (Supabase):', updateError);
                throw new Error(`Error al actualizar el contacto fusionado: ${updateError.message || JSON.stringify(updateError)}`);
            }
        }

        return { success: true, keptContactId: keepContactId, mergedCount: contactIdsToDelete.length };
    } catch (error) {
        console.error('Error en la fusión de contactos:', error);
        return { success: false, error: error.message };
    }
};
