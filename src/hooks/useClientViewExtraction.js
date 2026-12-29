/**
 * useClientViewExtraction.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Encapsula la lógica de extracción IA de documentos: estado del modal,
 * datos extraídos, guardado en tabla `clientes`, y la copia de documentos
 * a clientes relacionados (que dispara análisis IA sobre el documento copiado).
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { useState, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import toast from 'react-hot-toast';
import { analyzeIncomingDocument } from '../services/aiService';
import { applyExtractedDataToClient, AI_FIELD_MAP } from '../services/clientExtractionService';
import { downloadDocumentBlob, reassignDocument, saveDocumentClassification } from '../services/storageService';
import { buildClassifiedDocumentName } from '../utils/documentExtractionPolicy';
import { FIXED_FIELDS_CATALOG } from '../components/clientView.constants';
import { isOcrDumpField } from '../utils/documentExtractionPolicy';

/**
 * Columnas reales de `clientes`. Los 13 campos migratorios (rnm, numero_pasaporte,
 * nombre_madre, etc.) ya NO están en FIXED_FIELDS_CATALOG — este Set los excluye
 * automáticamente, así que el mapeo de abajo los enruta solo a campos_personalizados.
 */
const FIXED_COLUMN_IDS = new Set(FIXED_FIELDS_CATALOG.map(f => f.id));

/**
 * Campos personalizados dinámicos (config_campos_clientes) que la IA debería
 * conocer para reutilizar su clave exacta en vez de crear un duplicado del
 * mismo dato con otro nombre. Excluye los 13 migratorios y los fijos base,
 * que ya tienen mapeo determinístico vía AI_FIELD_MAP/FIXED_COLUMN_IDS.
 */
export function getExtraCustomFieldsForAiPrompt(customFieldsConfig) {
  const known = new Set([...FIXED_COLUMN_IDS, ...Object.values(AI_FIELD_MAP)]);
  return (customFieldsConfig || [])
    .filter(cf => !known.has(cf.identificador) && !isOcrDumpField(cf))
    .map(cf => ({ identificador: cf.identificador, nombre_campo: cf.nombre_campo }));
}

export default function useClientViewExtraction({ clientId, fetchClientData, client, customFieldsConfig }) {
  // Extraction modal state
  const [extractedData, setExtractedData] = useState(null);
  const [isExtractionModalOpen, setIsExtractionModalOpen] = useState(false);
  const [extractionTargetClientId, setExtractionTargetClientId] = useState(null);
  const [extractionTargetClientData, setExtractionTargetClientData] = useState(null);
  const [uploadedDocRecord, setUploadedDocRecord] = useState(null);
  const [isSaving, setIsSaving] = useState(false);

  // ── Save extracted data to `clientes` table ────────────────────────────────
  // Modo manual (vía modal): siempre pisa con lo último revisado/editado por
  // el staff -- skipIfAlreadyFilled queda en false a propósito acá, ver
  // clientExtractionService.applyExtractedDataToClient.
  const handleSaveExtractedData = async () => {
    setIsSaving(true);
    try {
      const targetId = extractionTargetClientId || clientId;
      const targetClientData = extractionTargetClientData || client;

      await applyExtractedDataToClient({
        targetClientId: targetId,
        extractedData,
        targetClientData,
        customFieldsConfig,
        skipIfAlreadyFilled: false,
      });

      if (uploadedDocRecord && extractedData.NOMBRE_ARCHIVO) {
        const newFileName = extractedData.NOMBRE_ARCHIVO.trim().toUpperCase();
        
        const isUuid = typeof uploadedDocRecord.id === 'string' && uploadedDocRecord.id.includes('-');
        const table = isUuid ? 'documentos_pendientes' : 'documentos_operacionales';
        await supabase.from(table).update({ nombre_archivo: newFileName }).eq('id', uploadedDocRecord.id);
      }

      await fetchClientData();
      setIsExtractionModalOpen(false);
      setExtractionTargetClientId(null);
      setExtractionTargetClientData(null);
    } catch (err) {
      console.error('[useClientViewExtraction] Error saving extracted data:', err);
      alert('Error guardando los datos extraídos.');
    } finally {
      setIsSaving(false);
    }
  };

  // ── Copy document to a related client + run AI analysis ────────────────────
  const handleCopyDocumentToClient = useCallback(async (doc, targetClientId, setDraggedDocument) => {
    if (!doc || !targetClientId || targetClientId === clientId) return;

    try {
      const isPendiente = typeof doc.id === 'string' && doc.id.includes('-');
      const table = isPendiente ? 'documentos_pendientes' : 'documentos_operacionales';

      const { data: sourceDoc } = await supabase
        .from(table)
        .select('*')
        .eq('id', doc.id)
        .single();

      if (!sourceDoc) {
        alert('Error: Documento no encontrado en la base de datos.');
        return;
      }

      const { success, error } = await reassignDocument(doc.id, targetClientId, null, { markVerified: false });
      if (!success) {
        alert(`Error al mover el documento: ${error}`);
        return;
      }
      const newDoc = { ...sourceDoc, [isPendiente ? 'cliente_id' : 'id_cliente']: targetClientId };

      alert('Documento movido al cliente relacionado exitosamente.');
      if (setDraggedDocument) setDraggedDocument(null);

      const mimeType = sourceDoc.tipo_contenido || '';
      const isImgOrPdf = mimeType.startsWith('image/') || mimeType === 'application/pdf' || /\.(pdf|jpe?g|png|webp)$/i.test(sourceDoc.nombre_archivo || '');
      if (isImgOrPdf) {
        const toastId = toast.loading('Analizando documento para el cliente relacionado...');
        try {
          const { data: targetClient } = await supabase.from('clientes').select('*').eq('id', targetClientId).single();
          const blob = await downloadDocumentBlob(sourceDoc);
          const isPdf = mimeType === 'application/pdf' || (sourceDoc.nombre_archivo || '').toLowerCase().endsWith('.pdf');
          const file = new File([blob], sourceDoc.nombre_archivo || (isPdf ? 'documento.pdf' : 'imagen.jpg'), { type: mimeType || (isPdf ? 'application/pdf' : 'image/jpeg') });

          const aiData = await analyzeIncomingDocument(file, getExtraCustomFieldsForAiPrompt(customFieldsConfig));
          if (aiData && Object.keys(aiData).filter(k => aiData[k]).length > 0) {
            toast.dismiss(toastId);

            // Auto-renombrar inmediatamente y añadir al estado
            const newFileName = buildClassifiedDocumentName(aiData, sourceDoc.nombre_archivo);
            
            aiData.NOMBRE_ARCHIVO = newFileName;

            if (newDoc) {
              saveDocumentClassification(newDoc, aiData).then(() => {
                if (typeof fetchClientData === 'function') fetchClientData(true);
              }).catch(() => {});
            }

            setExtractedData(aiData);
            setExtractionTargetClientId(targetClientId);
            setExtractionTargetClientData(targetClient);
            setUploadedDocRecord(newDoc);
            setIsExtractionModalOpen(true);
          } else {
            toast.error('La IA no encontró datos extraíbles.', { id: toastId });
          }
        } catch (aiErr) {
          console.warn('[useClientViewExtraction] AI copy analysis error:', aiErr.message);
          toast.error('Error durante el análisis de IA.', { id: toastId });
        }
      }

    } catch (err) {
      console.error('[useClientViewExtraction] Error copying document:', err);
      alert('Error al copiar el documento. Verifica la consola.');
    }
  }, [clientId, customFieldsConfig, fetchClientData]);

  // ── Close / reset extraction modal ─────────────────────────────────────────
  const closeExtractionModal = useCallback((shouldRefresh = false) => {
    setIsExtractionModalOpen(false);
    setExtractionTargetClientId(null);
    setExtractionTargetClientData(null);
    if (shouldRefresh === true && typeof fetchClientData === 'function') {
      fetchClientData(true);
    }
  }, [fetchClientData]);

  return {
    // State
    extractedData,
    setExtractedData,
    isExtractionModalOpen,
    setIsExtractionModalOpen,
    extractionTargetClientId,
    extractionTargetClientData,
    uploadedDocRecord,
    setUploadedDocRecord,
    isSaving,
    // Handlers
    handleSaveExtractedData,
    handleCopyDocumentToClient,
    closeExtractionModal,
  };
}
