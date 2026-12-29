import React, { useMemo, useState, useEffect } from 'react';
import { AlertTriangle, Users, X } from 'lucide-react';
import MergeContactsModal from './MergeContactsModal';
import { useQueryClient } from '@tanstack/react-query';
import { insertRelacion } from '../services/clientesService';
import toast from 'react-hot-toast';

export default function DuplicateContactsWarning({
  clientId,
  duplicateContacts,
  sharedPhoneFamilyContacts = [],
  onMergeCompleteCallback,
  externalShowModal,
  setExternalShowModal,
  onNavigateToClient,
}) {
  const [showWarning, setShowWarning] = useState(true);
  const [showFamilyWarning, setShowFamilyWarning] = useState(true);
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [otherContactId, setOtherContactId] = useState(null);
  const [familyContactId, setFamilyContactId] = useState(null);
  const [linkingFamily, setLinkingFamily] = useState(false);
  const queryClient = useQueryClient();

  const currentContact = useMemo(
    () => (duplicateContacts || []).find(c => String(c.id) === String(clientId)) || (duplicateContacts || [])[0],
    [duplicateContacts, clientId]
  );
  const otherContacts = useMemo(
    () => (duplicateContacts || []).filter(c => String(c.id) !== String(currentContact?.id)),
    [duplicateContacts, currentContact]
  );
  const familyContacts = useMemo(
    () => sharedPhoneFamilyContacts || [],
    [sharedPhoneFamilyContacts]
  );

  useEffect(() => {
    if (externalShowModal !== undefined) {
      setShowMergeModal(externalShowModal);
    }
  }, [externalShowModal]);

  useEffect(() => {
    if (otherContacts.length > 0 && !otherContacts.some(c => String(c.id) === String(otherContactId))) {
      setOtherContactId(otherContacts[0].id);
    }
  }, [otherContacts, otherContactId]);

  useEffect(() => {
    if (familyContacts.length > 0 && !familyContacts.some(c => String(c.id) === String(familyContactId))) {
      setFamilyContactId(familyContacts[0].id);
    }
  }, [familyContacts, familyContactId]);

  const hasDuplicates = duplicateContacts && duplicateContacts.length > 1;
  const hasFamilyCandidates = familyContacts.length > 0;
  const otherContact = otherContacts.find(c => String(c.id) === String(otherContactId)) || otherContacts[0];
  const familyContact = familyContacts.find(c => String(c.id) === String(familyContactId)) || familyContacts[0];

  if (!hasDuplicates && !hasFamilyCandidates && !showMergeModal) {
    return null;
  }

  const handleMergeComplete = async (mergedData, keepContactId) => {
    setShowMergeModal(false);
    if (setExternalShowModal) setExternalShowModal(false);
    setShowWarning(false);

    if (keepContactId !== clientId && onNavigateToClient) {
      onNavigateToClient(keepContactId);
    } else {
      queryClient.invalidateQueries({ queryKey: ['duplicateContacts'] });
      queryClient.invalidateQueries({ queryKey: ['sharedPhoneFamily'] });
      queryClient.invalidateQueries({ queryKey: ['client', clientId] });
      queryClient.invalidateQueries({ queryKey: ['clientData', clientId] });
      queryClient.invalidateQueries({ queryKey: ['entradas', clientId] });
      queryClient.invalidateQueries({ queryKey: ['documents', clientId] });
      queryClient.invalidateQueries({ queryKey: ['relations', clientId] });

      if (onMergeCompleteCallback) {
        await onMergeCompleteCallback();
      }
    }
  };

  const handleCloseModal = () => {
    setShowMergeModal(false);
    if (setExternalShowModal) setExternalShowModal(false);
  };

  const openMerge = () => {
    setShowMergeModal(true);
    if (setExternalShowModal) setExternalShowModal(true);
  };

  const handleLinkFamily = async () => {
    if (!familyContact?.id || linkingFamily) return;
    setLinkingFamily(true);
    const toastId = toast.loading('Vinculando como familiar...');
    try {
      await insertRelacion({
        cliente_id: clientId,
        cliente_relacionado_id: Number(familyContact.id),
        tipo_relacion: 'familiar',
        descripcion: 'Vinculado porque comparte teléfono y tiene otro nombre',
      });
      queryClient.invalidateQueries({ queryKey: ['relations', clientId] });
      queryClient.invalidateQueries({ queryKey: ['sharedPhoneFamily'] });
      queryClient.invalidateQueries({ queryKey: ['duplicateContacts'] });
      toast.success('Quedó vinculado como familiar', { id: toastId });
    } catch (err) {
      toast.error(
        err?.code === '23505' || /ya están vinculados/i.test(err?.message || '')
          ? 'Estos clientes ya están vinculados'
          : 'No se pudo vincular como familiar',
        { id: toastId }
      );
    } finally {
      setLinkingFamily(false);
    }
  };

  return (
    <>
      {hasDuplicates && showWarning && (
        <div
          className="glass-panel"
          style={{
            margin: '0 0 1rem 0',
            padding: '16px',
            background: 'var(--color-warning-bg)',
            borderColor: 'var(--color-warning-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
            <AlertTriangle style={{ width: '20px', height: '20px', color: 'var(--color-warning)', flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' }}>
                <div>
                  <p style={{ margin: 0, fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-warning)' }}>
                    Se detectaron {duplicateContacts.length} fichas duplicadas por teléfono y nombre, o por teléfono y CPF
                  </p>
                  <p style={{ margin: '4px 0 0 0', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {duplicateContacts.map(c => c.nombre || c.email || c.telefono || c.cpf).join(', ')}
                  </p>
                </div>
                <button
                  onClick={() => setShowWarning(false)}
                  className="btn btn-ghost"
                  style={{ padding: '4px', minHeight: 'auto', color: 'var(--color-warning)' }}
                  aria-label="Cerrar notificación de duplicados"
                >
                  <X style={{ width: '16px', height: '16px' }} />
                </button>
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', alignItems: 'center' }}>
            {otherContacts.length > 1 && (
              <select
                className="form-input"
                value={otherContactId || ''}
                onChange={(e) => setOtherContactId(Number(e.target.value))}
                style={{ fontSize: '0.75rem', padding: '4px 8px' }}
              >
                {otherContacts.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.nombre || 'Sin nombre'} · #{c.id}{c.cpf ? ` · ${c.cpf}` : ''}{c.telefono ? ` · ${c.telefono}` : ''}
                  </option>
                ))}
              </select>
            )}
            <button
              onClick={openMerge}
              className="btn"
              style={{
                background: 'var(--color-warning)',
                color: '#fff',
                padding: '6px 12px',
                fontSize: '0.75rem',
                border: 'none'
              }}
            >
              Fusionar
            </button>
          </div>
        </div>
      )}

      {hasFamilyCandidates && showFamilyWarning && (
        <div
          className="glass-panel"
          style={{
            margin: '0 0 1rem 0',
            padding: '16px',
            background: 'var(--color-info-bg, rgba(59, 130, 246, 0.08))',
            borderColor: 'var(--color-info-border, rgba(59, 130, 246, 0.25))',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
            <Users style={{ width: '20px', height: '20px', color: 'var(--color-info, #3b82f6)', flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' }}>
                <div>
                  <p style={{ margin: 0, fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-info, #3b82f6)' }}>
                    Hay {familyContacts.length} ficha{familyContacts.length === 1 ? '' : 's'} con el mismo teléfono y otro nombre
                  </p>
                  <p style={{ margin: '4px 0 0 0', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    No se fusionan. Se pueden añadir como familiar o relacionamiento.
                  </p>
                </div>
                <button
                  onClick={() => setShowFamilyWarning(false)}
                  className="btn btn-ghost"
                  style={{ padding: '4px', minHeight: 'auto' }}
                  aria-label="Cerrar aviso de posible familiar"
                >
                  <X style={{ width: '16px', height: '16px' }} />
                </button>
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', alignItems: 'center' }}>
            {familyContacts.length > 1 && (
              <select
                className="form-input"
                value={familyContactId || ''}
                onChange={(e) => setFamilyContactId(Number(e.target.value))}
                style={{ fontSize: '0.75rem', padding: '4px 8px' }}
              >
                {familyContacts.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.nombre || 'Sin nombre'} · #{c.id}
                  </option>
                ))}
              </select>
            )}
            {familyContact && onNavigateToClient && (
              <button
                onClick={() => onNavigateToClient(familyContact.id)}
                className="btn btn-ghost"
                style={{ padding: '6px 12px', fontSize: '0.75rem' }}
              >
                Abrir ficha
              </button>
            )}
            <button
              onClick={handleLinkFamily}
              disabled={linkingFamily}
              className="btn"
              style={{
                background: 'var(--color-info, #3b82f6)',
                color: '#fff',
                padding: '6px 12px',
                fontSize: '0.75rem',
                border: 'none'
              }}
            >
              Añadir como familiar
            </button>
          </div>
        </div>
      )}

      {showMergeModal && currentContact && otherContact && (
        <MergeContactsModal
          isOpen={showMergeModal}
          onClose={handleCloseModal}
          onMergeComplete={handleMergeComplete}
          contact1={currentContact}
          contact2={otherContact}
          defaultKeepId={clientId}
        />
      )}
    </>
  );
}
