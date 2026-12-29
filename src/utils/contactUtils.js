import { supabase } from '../supabaseClient';
import { arePhonesEquivalent, cleanCpfDigits } from './personMatcher';
import { buildCpfOrFilter, buildPhoneIlikeFilter } from './postgrestFilters';
import { isDuplicateClientPair, isSharedPhoneFamilyPair } from './duplicateClientRules';

export { isDuplicateClientPair, isSharedPhoneFamilyPair };

const canonicalPhoneKey = (telefono) => {
    const digits = String(telefono || '').replace(/\D/g, '');
    if (!digits) return '';
    return digits.length > 11 && digits.startsWith('55') ? digits.slice(2) : digits;
};

const loadRelatedIds = async (currentClientId) => {
    if (!currentClientId) return new Set();
    const { data: relaciones, error } = await supabase
        .from('relaciones_clientes')
        .select('cliente_id, cliente_relacionado_id')
        .or(`cliente_id.eq.${currentClientId},cliente_relacionado_id.eq.${currentClientId}`);
    if (error) {
        console.error('Error fetching relations in findDuplicateContacts:', error);
        return new Set();
    }
    const relatedIds = new Set();
    (relaciones || []).forEach((rel) => {
        relatedIds.add(String(rel.cliente_id));
        relatedIds.add(String(rel.cliente_relacionado_id));
    });
    relatedIds.delete(String(currentClientId));
    return relatedIds;
};

const loadPhoneAndCpfCandidates = async (telefono, cpf) => {
    const seen = new Map();
    const addRows = (rows) => {
        for (const row of rows || []) {
            if (row?.id != null) seen.set(String(row.id), row);
        }
    };

    const phoneFilter = buildPhoneIlikeFilter(telefono);
    if (phoneFilter) {
        const { data, error } = await supabase
            .from('clientes')
            .select('*')
            .or(phoneFilter)
            .neq('telefono', '');
        if (error) {
            console.error('Error buscando contactos por teléfono:', error);
        } else {
            addRows((data || []).filter((contact) => arePhonesEquivalent(contact.telefono, telefono)));
        }
    }

    const cpfFilter = buildCpfOrFilter(cpf);
    const cleanCpf = cleanCpfDigits(cpf);
    if (cpfFilter && cleanCpf) {
        const { data, error } = await supabase
            .from('clientes')
            .select('*')
            .or(cpfFilter);
        if (error) {
            console.error('Error buscando contactos por CPF:', error);
        } else {
            addRows((data || []).filter((contact) => cleanCpfDigits(contact.cpf) === cleanCpf));
        }
    }

    return Array.from(seen.values());
};

const resolveCurrentClient = async (telefono, currentClientId, cpf, nombre) => {
    if (currentClientId) {
        const { data } = await supabase
            .from('clientes')
            .select('id, nombre, telefono, email, cpf')
            .eq('id', currentClientId)
            .maybeSingle();
        if (data) return data;
    }
    return {
        id: currentClientId,
        nombre: nombre || '',
        telefono: telefono || '',
        cpf: cpf || '',
    };
};

export const findDuplicateContacts = async (telefono, currentClientId = null, cpf = null, nombre = null) => {
    const current = await resolveCurrentClient(telefono, currentClientId, cpf, nombre);
    const candidates = await loadPhoneAndCpfCandidates(telefono || current.telefono, cpf || current.cpf);
    const relatedIds = await loadRelatedIds(currentClientId);

    const duplicates = candidates.filter((contact) => {
        if (currentClientId && String(contact.id) === String(currentClientId)) return false;
        if (relatedIds.has(String(contact.id))) return false;
        return isDuplicateClientPair(current, contact);
    });

    if (duplicates.length === 0) return [];
    const currentRow = candidates.find((contact) => String(contact.id) === String(currentClientId)) || current;
    return [currentRow, ...duplicates];
};

export const findSharedPhoneFamilyContacts = async (telefono, currentClientId = null, cpf = null, nombre = null) => {
    const current = await resolveCurrentClient(telefono, currentClientId, cpf, nombre);
    const phone = telefono || current.telefono;
    if (!phone) return [];

    const candidates = await loadPhoneAndCpfCandidates(phone, null);
    const relatedIds = await loadRelatedIds(currentClientId);

    return candidates.filter((contact) => {
        if (currentClientId && String(contact.id) === String(currentClientId)) return false;
        if (relatedIds.has(String(contact.id))) return false;
        return isSharedPhoneFamilyPair(current, contact);
    });
};

export const findClientsByPhone = async (telefono) => {
    if (!telefono) return [];
    return loadPhoneAndCpfCandidates(telefono, null);
};

// Función para obtener todos los contactos duplicados en el sistema
export const findAllDuplicateContacts = async () => {
    const { data, error } = await supabase
        .from('clientes')
        .select('id, nombre, telefono, email, cpf')
        .neq('telefono', '')
        .not('telefono', 'is', null);

    if (error) {
        console.error('Error obteniendo todos los contactos:', error);
        return [];
    }

    const phoneGroups = {};
    (data || []).forEach((contact) => {
        if (!contact.telefono) return;
        const normalizedPhone = canonicalPhoneKey(contact.telefono);
        if (!normalizedPhone) return;
        if (!phoneGroups[normalizedPhone]) phoneGroups[normalizedPhone] = [];
        phoneGroups[normalizedPhone].push(contact);
    });

    const duplicateGroups = [];
    Object.values(phoneGroups).forEach((group) => {
        if (group.length < 2) return;
        const used = new Set();
        for (let i = 0; i < group.length; i++) {
            if (used.has(group[i].id)) continue;
            const cluster = [group[i]];
            for (let j = i + 1; j < group.length; j++) {
                if (used.has(group[j].id)) continue;
                if (isDuplicateClientPair(group[i], group[j])) cluster.push(group[j]);
            }
            if (cluster.length > 1) {
                cluster.forEach((contact) => used.add(contact.id));
                duplicateGroups.push(cluster);
            }
        }
    });

    return duplicateGroups.flat();
};
