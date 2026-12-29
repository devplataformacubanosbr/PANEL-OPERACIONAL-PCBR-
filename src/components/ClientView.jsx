/**
 * ClientView.jsx
 * ─────────────────────────────────────────────────────────────────────────────
 * Vista principal de un cliente. Actúa como orquestador puro: conecta hooks
 * de lógica de negocio con componentes de presentación. Toda la lógica pesada
 * se delegó a custom hooks en /hooks/.
 *
 * Hooks extraídos:
 *   - useClientViewEdit         → edición de datos del cliente
 *   - useClientViewDocuments    → subida/eliminación/drag de documentos
 *   - useClientViewRelations    → vínculos familiares
 *   - useClientViewTramites     → gestión de trámites
 *   - useClientViewExtraction   → extracción IA y copia a relacionamientos
 *   - useHorizontalDragScroll   → scroll horizontal con arrastre de mouse
 *
 * Constantes extraídas:
 *   - clientView.constants.js   → FIXED_FIELDS_CATALOG, TRAMITE_COLORS, etc.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import React, { useState, useCallback, useMemo, lazy, Suspense } from 'react';
import { supabase } from '../supabaseClient';
import toast from 'react-hot-toast';
import { analyzeIncomingDocument, extractClientDataFromChatText } from '../services/aiService';
import { applyExtractedDataToClient, createAndLinkRelative, resolvePersonAndApplyData } from '../services/clientExtractionService';
import { getCliente, updateCliente, insertRelacion } from '../services/clientesService';
import { reassignDocument, saveDocumentClassification } from '../services/storageService';
import { buildClassifiedDocumentName, isOcrDumpField } from '../utils/documentExtractionPolicy';
import useClientAiChat from '../hooks/useClientAiChat';
import { useOrganization } from '../context/OrganizationContext';

// ── Extracted hooks ──────────────────────────────────────────────────────────
import useClientViewEdit from '../hooks/useClientViewEdit';
import useClientViewDocuments from '../hooks/useClientViewDocuments';
import useClientViewRelations from '../hooks/useClientViewRelations';
import useClientViewTramites from '../hooks/useClientViewTramites';
import useClientViewExtraction, { getExtraCustomFieldsForAiPrompt } from '../hooks/useClientViewExtraction';
import useHorizontalDragScroll from '../hooks/useHorizontalDragScroll';

// ── Constants ────────────────────────────────────────────────────────────────
import { FIXED_FIELDS_CATALOG, toIsoDate, toSlashDate } from './clientView.constants';

// ── Child components ─────────────────────────────────────────────────────────
import NewClientWizard from './newClientWizard/NewClientWizard';
import ClientPersonalData from './ClientPersonalData';
import ClientDocuments from './ClientDocuments';
import ClientRelations from './ClientRelations';
import ClientViewHeader from './ClientViewHeader';
import ClientViewTramites from './ClientViewTramites';
import ClientViewAiChat from './ClientViewAiChat';
import DuplicateContactsWarning from './DuplicateContactsWarning';
import ClientHistory from './ClientHistory';

const TemplateManager = lazy(() => import('./TemplateManager'));
const DocumentViewerModal = lazy(() => import('./DocumentViewerModal'));
const ClientForms = lazy(() => import('./ClientForms'));
const ClientViewRelateModal = lazy(() => import('./ClientViewRelateModal'));
const ClientViewNewTramiteModal = lazy(() => import('./ClientViewNewTramiteModal'));
const ClientViewEditModal = lazy(() => import('./ClientViewEditModal'));
const ClientViewExtractionModal = lazy(() => import('./ClientViewExtractionModal'));
const ClientChatExtractionModal = lazy(() => import('./ClientChatExtractionModal'));
const SignatureExtractorModal = lazy(() => import('./SignatureExtractorModal'));
const SyncDataModal = lazy(() => import('./SyncDataModal'));
import useClientData from '../hooks/useClientData';
import { useQueryClient, useQuery } from '@tanstack/react-query';

export default function ClientView({ clientId, onBack, onNavigateToClient }) {
  const queryClient = useQueryClient();
  const { organization } = useOrganization();
  const {
    client,
    relations: relaciones,
    documents: documentos,
    entradas,
    formularios,
    duplicateContacts,
    sharedPhoneFamilyContacts,
    customFieldsConfig,
    isLoading,
    isError,
    error: clientDataError,
  } = useClientData(clientId);

  if (isError) {
    console.error('[ClientView] Error cargando datos del cliente:', clientDataError);
  }

  const { data: allClientes = [] } = useQuery({
    queryKey: ['allClientesBase'],
    queryFn: async () => {
      const { data } = await supabase.from('clientes').select('id, nombre, cpf');
      return data || [];
    }
  });

  // Reaccionar inmediatamente a eventos de documentos procesados en segundo plano
  React.useEffect(() => {
    const handleRefresh = (e) => {
      const targetId = e.detail?.clientId || e.detail?.targetClient?.id;
      if (!targetId || String(targetId) === String(clientId)) {
        queryClient.invalidateQueries({ queryKey: ['client', clientId] });
        queryClient.invalidateQueries({ queryKey: ['documents', clientId] });
        queryClient.invalidateQueries({ queryKey: ['relations', clientId] });
      }
    };
    window.addEventListener('refreshClientData', handleRefresh);
    window.addEventListener('documentProcessed', handleRefresh);
    return () => {
      window.removeEventListener('refreshClientData', handleRefresh);
      window.removeEventListener('documentProcessed', handleRefresh);
    };
  }, [clientId, queryClient]);

  // ── Local UI state ─────────────────────────────────────────────────────────
  const [copiedId, setCopiedId] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [localSearchQuery, setLocalSearchQuery] = useState('');
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [isSignatureModalOpen, setIsSignatureModalOpen] = useState(false);
  const [signatureInitialDoc, setSignatureInitialDoc] = useState(null);

  // ── Portal de Clientes — Credenciales ──────────────────────────────────────
  const [portalCredentials, setPortalCredentials] = useState(undefined);
  const [portalLoading, setPortalLoading] = useState(false);

  // ── Extracción Inteligente desde el Chat (Flujo B & C) ───────────────────────
  const [isScanningChat, setIsScanningChat] = useState(false);
  const [chatExtractionData, setChatExtractionData] = useState(null);
  const [isChatExtractionModalOpen, setIsChatExtractionModalOpen] = useState(false);
  const [isApplyingChatData, setIsApplyingChatData] = useState(false);

  // Cargar credenciales al montar
  React.useEffect(() => {
    if (!clientId) return;
    import('../services/clientesService').then(({ getCredencialesPortal }) => {
      getCredencialesPortal(clientId)
        .then(data => setPortalCredentials(data || {}))
        .catch(() => setPortalCredentials({}));
    });
  }, [clientId]);

  const handleGenerateNumero = useCallback(async () => {
    setPortalLoading(true);
    try {
      const { generarNumeroCliente, getCredencialesPortal } = await import('../services/clientesService');
      await generarNumeroCliente(clientId);
      const updated = await getCredencialesPortal(clientId);
      setPortalCredentials(updated);
      toast.success('Número de cliente generado: ' + updated.numero_cliente);
    } catch (err) {
      toast.error('Error generando número: ' + (err.message || ''));
    } finally {
      setPortalLoading(false);
    }
  }, [clientId]);

  const handleGeneratePassword = useCallback(async () => {
    setPortalLoading(true);
    try {
      const { generateSecurePassword, updateCredencialesPortal, generarNumeroCliente, getCredencialesPortal } = await import('../services/clientesService');
      // Asegurar que tenga número de cliente primero
      if (!portalCredentials?.numero_cliente) {
        await generarNumeroCliente(clientId);
      }
      const newPass = generateSecurePassword();
      await updateCredencialesPortal(clientId, { clave_acceso: newPass });
      const updated = await getCredencialesPortal(clientId);
      setPortalCredentials(updated);
      toast.success('Contraseña generada: ' + newPass);
    } catch (err) {
      toast.error('Error generando contraseña: ' + (err.message || ''));
    } finally {
      setPortalLoading(false);
    }
  }, [clientId, portalCredentials]);

  const fetchClientData = async (_fullReload = false) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['client', clientId] }),
      queryClient.invalidateQueries({ queryKey: ['relations', clientId] }),
      queryClient.invalidateQueries({ queryKey: ['documents', clientId] }),
      queryClient.invalidateQueries({ queryKey: ['entradas', clientId] }),
      queryClient.invalidateQueries({ queryKey: ['formularios', clientId] }),
      queryClient.invalidateQueries({ queryKey: ['duplicateContacts'] }),
      queryClient.invalidateQueries({ queryKey: ['customFieldsConfig'] }),
    ]);
  };

  const handleEstadoClienteChange = useCallback(async (estado) => {
    try {
      await updateCliente(clientId, { estado_cliente: estado });
      queryClient.invalidateQueries({ queryKey: ['client', clientId] });
      queryClient.invalidateQueries({ queryKey: ['clientesList'] });
      toast.success('Estado del cliente actualizado');
    } catch (err) {
      toast.error('No se pudo actualizar el estado: ' + (err.message || ''));
    }
  }, [clientId, queryClient]);

  const handleToggleBot = useCallback(async () => {
    try {
      await updateCliente(clientId, { bot_activo: !client?.bot_activo });
      queryClient.invalidateQueries({ queryKey: ['client', clientId] });
      toast.success(client?.bot_activo ? 'Bot de WhatsApp desactivado' : 'Bot de WhatsApp activado');
    } catch (err) {
      toast.error('No se pudo cambiar el bot: ' + (err.message || ''));
    }
  }, [clientId, client?.bot_activo, queryClient]);

  // ── Compose hooks ──────────────────────────────────────────────────────────
  // Campos personalizados ya existentes, para que la IA los reutilice en vez
  // de crear duplicados al extraer datos de un documento nuevo.
  const extraCustomFieldsForAi = useMemo(
    () => getExtraCustomFieldsForAiPrompt(customFieldsConfig),
    [customFieldsConfig]
  );

  const extraction = useClientViewExtraction({ clientId, fetchClientData, client, customFieldsConfig });

  const edit = useClientViewEdit({
    clientId,
    client,
    customFieldsConfig,
    fetchClientData,
  });

  const docs = useClientViewDocuments({
    clientId,
    queryClient,
    fetchClientData,
    setExtractedData: extraction.setExtractedData,
    setIsExtractionModalOpen: extraction.setIsExtractionModalOpen,
    setUploadedDocRecord: extraction.setUploadedDocRecord,
    extraCustomFieldsForAi,
  });

  const relations = useClientViewRelations({ clientId, queryClient });
  const tramites = useClientViewTramites({ clientId, queryClient });
  const { scrollContainerRef, scrollHandlers } = useHorizontalDragScroll();

  const {
    isAiChatOpen,
    setIsAiChatOpen,
    aiChatMessages,
    aiChatInput,
    setAiChatInput,
    isAiChatLoading,
    crmContext,
    handleSendAiMessage,
  } = useClientAiChat(client, documentos, entradas);

  // ── Merge custom fields with fixed fields ──────────────────────────────────
  // Los 13 campos migratorios de FIXED_FIELDS_CATALOG siguen siendo columnas
  // fijas de `clientes`. Los campos dinámicos nuevos (creados desde
  // Configuración > Campos Base, tabla config_campos_clientes) se guardan en
  // clientes.campos_personalizados y se marcan con is_custom_json para que el
  // resto de los componentes sepan leer/escribir ahí en vez de en una columna.
  const mergedFields = [
    ...FIXED_FIELDS_CATALOG,
    ...(customFieldsConfig || []).filter(cf => !isOcrDumpField(cf)).map(cf => ({
      id: cf.identificador,
      nombre_campo: cf.nombre_campo,
      requerido: cf.requerido,
      es_fijo: true,
      category_name: cf.categoria,
      is_custom_json: true,
      tipo: cf.tipo,
    }))
  ];

  // ── Simple handlers ────────────────────────────────────────────────────────
  const handleCopy = (text, id) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleDeleteClient = useCallback(async () => {
    if (!window.confirm('Eliminar este cliente y TODOS sus datos? Esta acción no puede deshacerse.')) return;
    setIsDeleting(true);
    const toastId = toast.loading('Eliminando cliente...');
    try {
      await supabase.from('relaciones_clientes').delete().or(`cliente_id.eq.${clientId},cliente_relacionado_id.eq.${clientId}`);
      await supabase.from('documentos_operacionales').delete().eq('id_cliente', clientId);
      const { error } = await supabase.from('clientes').delete().eq('id', clientId);
      if (error) throw error;
      toast.success('Cliente eliminado', { id: toastId });
      onBack();
    } catch (err) {
      console.error('[ClientView] deleteClient:', err);
      toast.error('Error al eliminar. Puede tener operaciones vinculadas.', { id: toastId });
    } finally {
      setIsDeleting(false);
    }
  }, [clientId, onBack]);

  const handleSendToExtension = () => {
    // client.campos_personalizados es el JSONB donde viven los 13 campos
    // migratorios (rnm, numero_pasaporte, nombre_madre, nombre_padre,
    // fecha_entrada_brasil, lugar_entrada_brasil, etc. — ver clientView.constants.js).
    // Sin este spread, `fullData.rnm` / `fullData.nombre_madre` / etc. no
    // existían nunca y la extensión no podía autocompletarlos en SERPRO/PF/MJ.
    const fullData = { ...(client.campos_personalizados || {}), ...client };

    const nameField = edit.editFormData.find(f => f.id === 'nombre');
    if (nameField) {
      if (nameField._nombres) fullData.nombres = nameField._nombres.trim();
      if (nameField._apellidos) fullData.apellidos = nameField._apellidos.trim();
    }

    // Inject datos_personalizados de cada trámite (ej. campos específicos del
    // servicio) — solo si el dato no vino ya del cliente o de campos_personalizados.
    if (entradas && entradas.length > 0) {
      entradas.forEach(ent => {
        if (ent.datos_personalizados) {
          Object.keys(ent.datos_personalizados).forEach(key => {
            const val = ent.datos_personalizados[key];
            if (val && !fullData[key]) {
              fullData[key] = val;
            }
          });
        }
      });
    }

    // Inject formularios data
    if (formularios && formularios.length > 0) {
      const mappingFijos = {
        'nombres': 'nombres',
        'apellidos': 'apellidos',
        'cpf': 'cpf',
        'rnm / protocolo anterior': 'rnm',
        'rnm': 'rnm',
        'género': 'sexo',
        'sexo': 'sexo',
        'fecha de nacimiento': 'fecha_nacimiento',
        'estado civil': 'estado_civil',
        'nacionalidad': 'nacionalidad',
        'profesión / ocupación': 'profesion',
        'profesión': 'profesion',
        'correo': 'email',
        'email': 'email',
        'teléfono': 'telefono',
        'celular': 'telefono'
      };

      formularios.forEach(form => {
        if (form.respuestas) {
          Object.keys(form.respuestas).forEach(key => {
            const cleanKey = key.toLowerCase().trim();
            const mappedKey = mappingFijos[cleanKey] || cleanKey;
            fullData[mappedKey] = form.respuestas[key];
          });
        }
      });
    }

    // Inject relatives data
    const relatives = relaciones.map(r => {
      if (String(r.cliente_id) === String(clientId)) {
         return { ...r.cliente_secundario, tipo_relacion: r.tipo_relacion };
      } else {
         return { ...r.cliente_principal, tipo_relacion: r.tipo_relacion };
      }
    }).filter(r => r && r.id);

    relatives.forEach(rel => {
      if (!rel.tipo_relacion) return;
      const prefix = rel.tipo_relacion.toLowerCase()
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "") 
        .replace(/[^a-z0-9]/g, '_'); 
        
      Object.keys(rel).forEach(key => {
        if (key !== 'tipo_relacion' && key !== 'id') {
          fullData[`${prefix}_${key}`] = rel[key];
        }
      });
    });

    // El toast ya no asume éxito: el postMessage sale siempre, aunque no haya
    // extensión instalada o el content script rechace el origen (ver
    // chrome-extension/src/content/index.js). Sin esta confirmación, un
    // mismatch de "Dashboard URL" fallaba en silencio y el usuario creía que
    // los datos se habían mandado cuando en realidad la extensión seguía
    // con el cliente anterior.
    let acked = false;
    const onAck = (event) => {
      if (event.source !== window || !event.data || event.data.type !== 'DASHBOARD_SYNC_ACK') return;
      acked = true;
      window.removeEventListener('message', onAck);
      if (event.data.ok) {
        toast.success(`Datos de ${client.nombre} enviados a la extensión.`);
      } else if (event.data.reason === 'origin_mismatch') {
        toast.error(`La extensión rechazó el envío: "Dashboard URL" está configurado como "${event.data.configuredUrl}" pero esta página es "${event.data.actualOrigin}". Corregilo en el popup de la extensión.`, { duration: 8000 });
      } else {
        toast.error('La extensión rechazó los datos del cliente.');
      }
    };
    window.addEventListener('message', onAck);
    window.postMessage({ type: 'DASHBOARD_SYNC', clientData: fullData, activeClientRelatives: relatives }, '*');

    setTimeout(() => {
      if (acked) return;
      window.removeEventListener('message', onAck);
      toast.error('La extensión no respondió. ¿Está instalada y habilitada?', { duration: 6000 });
    }, 1500);
  };



  // ── Loading / Error / Empty guards ─────────────────────────────────────────
  if (isLoading) {
    return (
      <div style={{ padding: '2.5rem', display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        {/* Header skeleton */}
        <div className="glass-panel" style={{ padding: '2rem', display: 'flex', gap: '1.5rem', alignItems: 'center' }}>
          <div style={{ width: 64, height: 64, borderRadius: '50%', background: 'var(--color-bg-elevated)', animation: 'pulse 1.5s ease-in-out infinite' }} />
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div style={{ height: 24, width: '40%', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-elevated)', animation: 'pulse 1.5s ease-in-out infinite' }} />
            <div style={{ height: 16, width: '60%', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-elevated)', animation: 'pulse 1.5s ease-in-out infinite' }} />
          </div>
        </div>
        {/* Content skeletons */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '1.5rem' }}>
          <div className="glass-panel" style={{ padding: '2rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {[1, 2, 3, 4, 5, 6].map(i => (
              <div key={i} style={{ height: 64, borderRadius: 'var(--radius-md)', background: 'var(--color-bg-elevated)', animation: `pulse 1.5s ease-in-out ${i * 0.1}s infinite` }} />
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            {[1, 2].map(i => (
              <div key={i} className="glass-panel" style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {[1, 2, 3].map(j => (
                  <div key={j} style={{ height: 44, borderRadius: 'var(--radius-md)', background: 'var(--color-bg-elevated)', animation: `pulse 1.5s ease-in-out ${j * 0.1}s infinite` }} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div style={{ padding: 'var(--section-gap, 16px)', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="glass-panel" style={{ maxWidth: '480px', padding: '1.5rem', textAlign: 'center' }}>
          <h2 style={{ margin: '0 0 0.5rem', color: 'var(--color-text-primary)' }}>No se pudieron cargar los datos del cliente</h2>
          <p style={{ margin: 0, color: 'var(--color-text-secondary)' }}>Intenta volver a cargar la vista o seleccionar otro cliente.</p>
          {clientDataError && (
            <p style={{ margin: '0.75rem 0 0', color: 'var(--color-danger, #ef4444)', fontSize: '0.75rem', fontFamily: 'monospace' }}>
              {clientDataError.message || String(clientDataError)}
            </p>
          )}
        </div>
      </div>
    );
  }

  if (!client) {
    return (
      <div style={{ padding: 'var(--section-gap, 16px)', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="glass-panel" style={{ maxWidth: '480px', padding: '1.5rem', textAlign: 'center' }}>
          <h2 style={{ margin: '0 0 0.5rem', color: 'var(--color-text-primary)' }}>No hay datos disponibles</h2>
          <p style={{ margin: 0, color: 'var(--color-text-secondary)' }}>Selecciona otro cliente para ver su información.</p>
        </div>
      </div>
    );
  }

  const handleAnalyzeViewedDocument = async (doc) => {
    if (!doc?.url_archivo) return;
    const toastId = toast.loading('Analizando documento con IA...');
    try {
      const { downloadDocumentBlob } = await import('../services/storageService');
      const blob = await downloadDocumentBlob(doc);

      const isPdf = doc.tipo_contenido === 'application/pdf' || (doc.nombre_archivo || '').toLowerCase().endsWith('.pdf');
      const file = new File([blob], doc.nombre_archivo || (isPdf ? 'documento.pdf' : 'imagen.jpg'), { type: doc.tipo_contenido || (isPdf ? 'application/pdf' : 'image/jpeg') });

      const aiData = await analyzeIncomingDocument(file, extraCustomFieldsForAi);
      if (aiData && Object.keys(aiData).filter(k => aiData[k]).length > 0) {
        toast.dismiss(toastId);
        docs.setViewingDocument(null);

        if (aiData.DOCUMENTO_BORROSO || aiData.ILEGIBLE) {
          toast.dismiss(toastId);
          docs.setViewingDocument(null);
          const motivo = aiData.MOTIVO_ILEGIBLE || 'La imagen está borrosa o desenfocada';
          const currentName = doc?.nombre_archivo || 'DOCUMENTO';
          const flaggedName = currentName.startsWith('⚠️ BORROSO - ') ? currentName : `⚠️ BORROSO - ${currentName}`;
          if (doc) {
            const isUuid = typeof doc.id === 'string' && doc.id.includes('-');
            const table = isUuid ? 'documentos_pendientes' : 'documentos_operacionales';
            await supabase.from(table).update({ nombre_archivo: flaggedName }).eq('id', doc.id);
            await fetchClientData(true);
          }
          toast.error(`⚠️ Imagen borrosa o ilegible detectada (${motivo}). La IA no inventó datos. Solicita una nueva foto al cliente.`, { duration: 9000, icon: '🔍' });
          return;
        }

        // Auto-renombrar inmediatamente
        const newFileName = buildClassifiedDocumentName(aiData, doc.nombre_archivo);
        
        aiData.NOMBRE_ARCHIVO = newFileName;

        if (doc) {
          saveDocumentClassification(doc, aiData).catch(() => {});
        }

        // Si el documento pertenece a otra persona (familiar), se transfiere y se autocompletan sus datos
        let mismatchHandled = false;
        try {
          const currentCliente = await getCliente(clientId);
          const { moved, targetClient, isNewClient, isBlurry, motivoIlegible } = await resolvePersonAndApplyData({
            currentCliente,
            extractedData: aiData,
            customFieldsConfig: extraCustomFieldsForAi,
            moveDocument: doc ? (targetId) => reassignDocument(doc.id, targetId, newFileName) : null,
          });

          if (isBlurry) {
            mismatchHandled = true;
            toast.error(`⚠️ Documento borroso (${motivoIlegible}). No se alteraron los datos del cliente.`);
          } else if (moved) {
            mismatchHandled = true;
            await fetchClientData(true);
            toast.success(
              `Documento de ${aiData.NOMBRE_COMPLETO || 'familiar'} detectado — ` +
              `${isNewClient ? 'se creó la ficha de' : 'se vinculó a'} ` +
              `"${targetClient.nombre}", se le transfirió el archivo y se completaron sus datos personales ✨`,
              { duration: 9000, icon: '🔀' }
            );
          } else {
            mismatchHandled = true;
            if (doc) {
              const isUuid = typeof doc.id === 'string' && doc.id.includes('-');
              const table = isUuid ? 'documentos_pendientes' : 'documentos_operacionales';
              await supabase.from(table).update({
                nombre_archivo: newFileName,
                ...(isUuid ? { verificado: true } : { estado: 'verificado' })
              }).eq('id', doc.id);
            }
            await fetchClientData(true);

            // Auto-extraer firma si es pasaporte / carnet
            const isSignable = (aiData.TIPO_DOCUMENTO || '').includes('PASAPORTE') ||
                               (aiData.TIPO_DOCUMENTO || '').includes('CARNET') ||
                               (aiData.TIPO_DOCUMENTO || '').includes('RNM') ||
                               Boolean(aiData.FIRMA_BBOX?.found);
            if (isSignable) {
              try {
                const { autoExtractClientSignature } = await import('../services/autonomousAgentService');
                await autoExtractClientSignature(clientId, fileOrBase64, currentCliente?.nombre, () => {}, aiData.FIRMA_BBOX);
              } catch  {}
            }

            toast.success(
              `✨ Documento clasificado y ficha de ${currentCliente?.nombre || 'cliente'} actualizada automáticamente.`,
              { duration: 6000, icon: '📄' }
            );
          }
        } catch (autoErr) {
          console.warn('[ClientView] Error en resolvePersonAndApplyData:', autoErr);
        }

        if (!mismatchHandled) {
          extraction.setExtractedData(aiData);
          extraction.setUploadedDocRecord(doc);
          extraction.setIsExtractionModalOpen(true);
        }
      } else {
        toast.error('La IA no encontró datos extraíbles.', { id: toastId });
      }
    } catch (err) {
      console.error(err);
      toast.error('Error durante el análisis de IA.', { id: toastId });
    }
  };

  // ── Extracción Inteligente desde el Chat (Flujo B & C) ───────────────────────
  const handleScanChat = async () => {
    if (!client?.id) return;
    setIsScanningChat(true);
    const toastId = toast.loading('Consultando historial de chat de WhatsApp...');

    try {
      // 1. Consultar mensajes de la tabla mensajes
      const { data: mensajes, error: msgError } = await supabase
        .from('mensajes')
        .select('id, cliente_id, texto, remitente, tipo, fecha_recepcion, created_at')
        .eq('cliente_id', client.id)
        .order('fecha_recepcion', { ascending: true })
        .limit(100);

      if (msgError) throw msgError;

      let chatInput = mensajes;
      if (!mensajes || mensajes.length === 0) {
        toast.dismiss(toastId);
        // Si no hay mensajes registrados automáticamente, dar opción de pegar
        const pasted = window.prompt(
          'No se encontraron mensajes automáticos de WhatsApp en la base de datos para este cliente.\n\n¿Deseas pegar una conversación de chat o texto para analizarlo ahora?'
        );
        if (!pasted || !pasted.trim()) {
          setIsScanningChat(false);
          return;
        }
        chatInput = pasted.trim();
        toast.loading('Analizando texto con IA...', { id: toastId });
      } else {
        toast.loading(`Analizando ${mensajes.length} mensajes con IA...`, { id: toastId });
      }

      // 2. Extraer datos con Groq / aiService
      const extracted = await extractClientDataFromChatText(
        chatInput,
        getExtraCustomFieldsForAiPrompt(customFieldsConfig)
      );

      toast.dismiss(toastId);

      // Verificar si la IA encontró algún dato relevante
      const hasTitularData = Object.keys(extracted).some(
        k => !['FAMILIARES_MENCIONADOS', 'CAMPOS_ADICIONALES', 'DIRECCION'].includes(k) && extracted[k]
      ) || (extracted.DIRECCION && Object.values(extracted.DIRECCION).some(Boolean));
      const hasFamiliares = Array.isArray(extracted.FAMILIARES_MENCIONADOS) && extracted.FAMILIARES_MENCIONADOS.length > 0;

      if (!hasTitularData && !hasFamiliares) {
        toast('No se encontraron nuevos datos personales ni familiares en los mensajes analizados.', { icon: 'ℹ️' });
        setIsScanningChat(false);
        return;
      }

      setChatExtractionData(extracted);
      setIsChatExtractionModalOpen(true);
    } catch (err) {
      console.error('[ClientView] handleScanChat error:', err);
      toast.dismiss(toastId);
      toast.error('Error al analizar la conversación: ' + (err.message || 'Error desconocido'));
    } finally {
      setIsScanningChat(false);
    }
  };

  const handleApplyChatData = async ({ clientUpdates, relativesToCreate = [] }) => {
    setIsApplyingChatData(true);
    const toastId = toast.loading('Guardando datos en la ficha...');
    try {
      // 1. Aplicar datos del cliente titular
      if (clientUpdates && Object.keys(clientUpdates).length > 0) {
        await applyExtractedDataToClient({
          targetClientId: client.id,
          extractedData: clientUpdates,
          customFieldsConfig,
          skipIfAlreadyFilled: false
        });
      }

      // 2. Crear y vincular familiares detectados en el chat
      let createdRelativesCount = 0;
      for (const rel of relativesToCreate) {
        try {
          const res = await createAndLinkRelative({
            currentCliente: client,
            relativeData: rel
          });
          if (res) createdRelativesCount++;
        } catch (relErr) {
          console.warn('[ClientView] Error vinculando familiar:', relErr);
        }
      }

      toast.dismiss(toastId);
      toast.success(
        `Ficha actualizada con éxito ✨` +
        (createdRelativesCount > 0 ? ` (${createdRelativesCount} familiar(es) vinculado(s))` : '')
      );

      setIsChatExtractionModalOpen(false);
      setChatExtractionData(null);
      await fetchClientData(true);
    } catch (err) {
      console.error('[ClientView] handleApplyChatData error:', err);
      toast.dismiss(toastId);
      toast.error('Error guardando los datos: ' + (err.message || 'Error desconocido'));
    } finally {
      setIsApplyingChatData(false);
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div style={{ padding: 'var(--section-gap, 16px)', height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} className="animate-fade-in">
      <ClientViewHeader
        client={client}
        duplicateContacts={duplicateContacts}
        setShowMergeModal={setShowMergeModal}
        handleDeleteClient={handleDeleteClient}
        isDeleting={isDeleting}
        isAiChatOpen={isAiChatOpen}
        setIsAiChatOpen={setIsAiChatOpen}
        handleSendToExtension={handleSendToExtension}
        openEditModal={edit.openEditModal}
        openSignatureModal={(doc = null) => {
          setSignatureInitialDoc(doc);
          setIsSignatureModalOpen(true);
        }}
        configCabecera={organization?.config_cabecera_cliente}
        campos={customFieldsConfig}
        handleCopy={handleCopy}
        copiedId={copiedId}
        portalCredentials={portalCredentials}
        onGeneratePassword={handleGeneratePassword}
        onGenerateNumero={handleGenerateNumero}
        portalLoading={portalLoading}
        onScanChat={handleScanChat}
        isScanningChat={isScanningChat}
        onEstadoChange={handleEstadoClienteChange}
        onToggleBot={handleToggleBot}
        pendingDocsCount={documentos.filter(d => d.estado && d.estado !== 'verificado').length}
        relationsCount={relaciones.length}
        openTramitesCount={entradas.filter(e => e.estado_tramite !== 'completada' && e.estado_tramite !== 'cancelada').length}
      />

      <DuplicateContactsWarning
        clientId={clientId}
        duplicateContacts={duplicateContacts}
        sharedPhoneFamilyContacts={sharedPhoneFamilyContacts}
        onMergeCompleteCallback={() => fetchClientData(true)}
        externalShowModal={showMergeModal}
        setExternalShowModal={setShowMergeModal}
        onNavigateToClient={onNavigateToClient}
      />

      <div
        ref={scrollContainerRef}
        {...scrollHandlers}
        style={{ display: 'flex', gap: '1.5rem', flex: 1, overflowX: 'auto', overflowY: 'hidden', minHeight: 0, position: 'relative', paddingBottom: '0.5rem', cursor: 'grab' }}
      >
        {/* Columna 1: Datos del Cliente */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', overflowY: 'auto', paddingRight: '0.5rem', height: '100%', minWidth: '380px', flex: 1.2, flexShrink: 0 }}>
          <ClientPersonalData
            client={client}
            onRelateClick={() => relations.setIsRelateModalOpen(true)}
            fixedFields={mergedFields}
            localSearchQuery={localSearchQuery}
            setLocalSearchQuery={setLocalSearchQuery}
            openEditModal={edit.openEditModal}
            handleCopy={handleCopy}
            copiedId={copiedId}
            onCreateField={edit.handleCreateFieldDefinition}
            onSaveFieldValue={edit.handleSaveFieldValue}
            onDeleteCategory={edit.handleDeleteCategory}
            onDeleteField={edit.handleDeleteField}
            onReorderFields={edit.handleReorderFields}
            onScanChat={handleScanChat}
            isScanningChat={isScanningChat}
          />
          <ClientHistory clientId={clientId} />
        </div>

        {/* Columna 2: Trámites, Documentos, Relacionamientos, Kommo, Plantillas y Biblioteca */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', overflowY: 'auto', paddingRight: '0.5rem', height: '100%', minWidth: '360px', flex: 1.5, flexShrink: 0 }}>
          <ClientViewTramites
            clientId={clientId}
            entradas={entradas}
            catalogoTramites={tramites.catalogoTramites}
            operariosList={tramites.operariosList}
            onCreateTramite={() => tramites.setIsNewTramiteModalOpen(true)}
            onUpdateEstado={tramites.handleChangeTramiteState}
            onUpdateServicio={tramites.handleChangeTramiteServicio}
            onUpdateOperario={tramites.handleChangeTramiteOperario}
            onUpdateDatos={tramites.handleChangeTramiteDatos}
            onDeleteTramite={tramites.handleDeleteTramite}
          />
          <ClientDocuments
            client={client}
            defaultExpanded={false}
            documentos={documentos}
            uploading={docs.uploading}
            isDragging={docs.isDragging}
            draggedDocument={docs.draggedDocument}
            handleDragOver={docs.handleDragOver}
            handleDragLeave={docs.handleDragLeave}
            handleDrop={docs.handleDrop}
            handleFileUpload={docs.handleFileUpload}
            setDraggedDocument={docs.setDraggedDocument}
            setDragOverRelId={docs.setDragOverRelId}
            setViewingDocument={docs.setViewingDocument}
            handleDeleteDocument={docs.handleDeleteDocument}
            stagedFile={docs.stagedFile}
            setStagedFile={docs.setStagedFile}
            handleConfirmUpload={docs.handleConfirmUpload}
            handleOrganizeDocuments={docs.handleOrganizeDocuments}
            organizing={docs.organizing}
            onOpenSignatureModal={(doc) => {
              setSignatureInitialDoc(doc);
              setIsSignatureModalOpen(true);
            }}
            onRefresh={() => fetchClientData(true)}
          />
          <ClientRelations
            defaultExpanded={false}
            relaciones={relaciones}
            clientId={clientId}
            sourceClient={client}
            draggedDocument={docs.draggedDocument}
            dragOverRelId={docs.dragOverRelId}
            setDragOverRelId={docs.setDragOverRelId}
            handleCopyDocumentToClient={(doc, targetId) => extraction.handleCopyDocumentToClient(doc, targetId, docs.setDraggedDocument)}
            onNavigateToClient={onNavigateToClient}
            editingRelId={relations.editingRelId}
            setEditingRelId={relations.setEditingRelId}
            handleUpdateRelationType={relations.handleUpdateRelationType}
            handleDeleteRelation={relations.handleDeleteRelation}
            setSearchQuery={relations.setSearchQuery}
            setSelectedRelateId={relations.setSelectedRelateId}
            setIsRelateModalOpen={relations.setIsRelateModalOpen}
            handleOpenSyncModal={relations.handleOpenSyncModal}
          />
          
          <ClientForms
            clientId={clientId}
            client={client}
            formularios={formularios}
            onRefresh={() => fetchClientData(true)}
            onSendToExtension={handleSendToExtension}
            customFieldsConfig={customFieldsConfig}
          />
          <TemplateManager
            defaultExpanded={false}
            client={client}
            entradas={entradas}
            documentos={documentos}
            onGenerate={() => fetchClientData(true)}
          />
        </div>

      </div>

      {/* ── Modales ─────────────────────────────────────────────────────────── */}

      <ClientViewAiChat
        isOpen={isAiChatOpen}
        onClose={() => setIsAiChatOpen(false)}
        messages={aiChatMessages}
        input={aiChatInput}
        onInputChange={setAiChatInput}
        onSend={handleSendAiMessage}
        onQuickPrompt={handleSendAiMessage}
        isLoading={isAiChatLoading}
        crmContext={crmContext}
      />

      <Suspense fallback={null}>
        <ClientViewRelateModal
          isOpen={relations.isRelateModalOpen}
          onClose={() => {
            relations.setIsRelateModalOpen(false);
            relations.setSearchQuery('');
          }}
          searchQuery={relations.searchQuery}
          onSearchChange={relations.setSearchQuery}
          searchResults={relations.searchResults}
          allClientes={allClientes}
          selectedId={relations.selectedRelateId}
          onSelectId={relations.setSelectedRelateId}
          selectedType={relations.selectedRelateType}
          onSelectType={relations.setSelectedRelateType}
          onOpenNewClient={() => relations.setIsNewRelateClientModalOpen(true)}
          clientId={clientId}
          onRelate={relations.handleRelateClient}
        />

        <SyncDataModal
          isOpen={relations.isSyncModalOpen}
          onClose={() => relations.setIsSyncModalOpen(false)}
          sourceClient={client}
          targetClient={relations.syncTargetClient}
          onSync={relations.handleSyncData}
          isSyncing={relations.isSyncing}
        />

        {relations.isNewRelateClientModalOpen && (
          <NewClientWizard
            mode="quick"
            onClose={() => relations.setIsNewRelateClientModalOpen(false)}
            onClientCreated={async (newClient) => {
              queryClient.setQueryData(['allClientesBase'], [newClient, ...allClientes]);
              relations.setIsNewRelateClientModalOpen(false);
              try {
                await insertRelacion({
                  cliente_id: clientId,
                  cliente_relacionado_id: newClient.id,
                  tipo_relacion: relations.selectedRelateType || 'familiar',
                });
                queryClient.invalidateQueries({ queryKey: ['relations', clientId] });
                toast.success('Cliente creado y vinculado');
              } catch (err) {
                console.error('[ClientView] Error vinculando cliente nuevo:', err);
                relations.setSearchQuery('');
                relations.setSelectedRelateId(newClient.id);
                toast.error('El cliente se creó, pero no se pudo vincular automáticamente.');
              }
            }}
          />
        )}

        <ClientViewEditModal
          isOpen={edit.isEditModalOpen}
          onClose={() => edit.setIsEditModalOpen(false)}
          client={client}
          relaciones={relaciones}
          editFormData={edit.editFormData}
          onEditFormDataChange={edit.setEditFormData}
          newFields={edit.newFields}
          onNewFieldsChange={edit.setNewFields}
          onSaveEdits={edit.handleSaveEdits}
          isSaving={edit.isSaving}
          searchQuery={edit.editModalSearchQuery}
          onSearchChange={edit.setEditModalSearchQuery}
          fixedFieldsCatalog={mergedFields}
          handleCepSearch={edit.handleCepSearch}
          toIsoDate={toIsoDate}
          toSlashDate={toSlashDate}
          onCreateField={edit.handleCreateFieldDefinition}
        />

        <ClientViewExtractionModal
          isOpen={extraction.isExtractionModalOpen}
          extractedData={extraction.extractedData}
          cliente={extraction.extractionTargetClientData || client}
          uploadedDocRecord={extraction.uploadedDocRecord}
          onClose={extraction.closeExtractionModal}
          onExtractedDataChange={extraction.setExtractedData}
          onSave={extraction.handleSaveExtractedData}
          isSaving={extraction.isSaving}
          onNavigateToClient={onNavigateToClient}
        />

        {isChatExtractionModalOpen && (
          <ClientChatExtractionModal
            isOpen={isChatExtractionModalOpen}
            onClose={() => setIsChatExtractionModalOpen(false)}
            client={client}
            extractedData={chatExtractionData}
            onApply={handleApplyChatData}
            isApplying={isApplyingChatData}
          />
        )}

        <ClientViewNewTramiteModal
          isOpen={tramites.isNewTramiteModalOpen}
          onClose={() => tramites.setIsNewTramiteModalOpen(false)}
          catalogoTramites={tramites.catalogoTramites}
          operariosList={tramites.operariosList}
          servicio={tramites.newTramiteData.servicio}
          onServicioChange={(val) => tramites.setNewTramiteData(prev => ({ ...prev, servicio: val }))}
          operario={tramites.newTramiteData.operario}
          onOperarioChange={(val) => tramites.setNewTramiteData(prev => ({ ...prev, operario: val }))}
          onCreate={tramites.handleCreateTramite}
          isCreating={tramites.isCreatingTramite}
        />

        {isSignatureModalOpen && (
          <SignatureExtractorModal
            client={client}
            documents={documentos || docs.documents || []}
            initialDocument={signatureInitialDoc}
            onClose={() => {
              setIsSignatureModalOpen(false);
              setSignatureInitialDoc(null);
            }}
            onSaved={(_doc) => {
              toast.success('Firma guardada en documentos');
              fetchClientData(true);
            }}
          />
        )}

        {docs.viewingDocument && (
          <DocumentViewerModal
            document={docs.viewingDocument}
            onClose={() => docs.setViewingDocument(null)}
            onAnalyze={handleAnalyzeViewedDocument}
          />
        )}
      </Suspense>

    </div>
  );
}
