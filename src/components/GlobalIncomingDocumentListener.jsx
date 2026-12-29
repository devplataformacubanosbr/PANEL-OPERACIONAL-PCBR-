import { useEffect } from 'react';
import { supabase } from '../supabaseClient';
import toast from 'react-hot-toast';
import { getCliente } from '../services/clientesService';
import { reassignDocument, downloadDocumentBlob, saveDocumentClassification } from '../services/storageService';
import { analyzeIncomingDocument } from '../services/aiService';
import { resolvePersonAndApplyData, inFlightDocIds } from '../services/clientExtractionService';

/**
 * GlobalIncomingDocumentListener
 * ─────────────────────────────────────────────────────────────────────────────
 * Escucha en tiempo real la llegada de nuevos documentos a `documentos_pendientes`
 * (enviados por clientes desde WhatsApp / Kommo).
 *
 * Flujo totalmente automático:
 * 1. Descarga el archivo de Storage (`whatsapp_media`).
 * 2. Lo analiza con IA de Visión (Groq).
 * 3. REGLA DE NO ALUCINACIÓN: Si la imagen está borrosa, fuera de foco o ilegible,
 *    la IA no inventa datos. Renombra el archivo como `⚠️ BORROSO - ...`, avisa
 *    al equipo y NO contamina la ficha del cliente con datos inventados.
 * 4. Si es legible y pertenece a un familiar: crea o vincula al familiar en
 *    `clientes` y `relaciones_clientes`, le transfiere el documento renombrado
 *    (`${TIPO} - ${NOMBRE}`) y autocompleta sus datos personales.
 * 5. Si pertenece al cliente titular: auto-renombra el documento y autocompleta
 *    los campos que aún falten en su ficha sin pisar datos ya verificados.
 * ─────────────────────────────────────────────────────────────────────────────
 */
export const GlobalIncomingDocumentListener = () => {
  useEffect(() => {
    console.log('[GlobalIncomingDocumentListener] Escuchando documentos entrantes de WhatsApp/Kommo...');

    const channel = supabase
      .channel('global_incoming_whatsapp_docs')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'documentos_pendientes' },
        async (payload) => {
          const doc = payload.new;
          if (!doc || !doc.id || !doc.url_archivo || !doc.cliente_id) return;

          // Los rescates históricos conservan la fecha original del chat.
          // No volver a pasarlos por OCR: el webhook nuevo ya clasifica lo reciente.
          const receivedAt = Date.parse(doc.fecha_recepcion || '');
          if (Number.isFinite(receivedAt) && Date.now() - receivedAt > 30 * 60 * 1000) return;

          // Ignorar audios y notas de voz
          const tipoContenido = (doc.tipo_contenido || '').toLowerCase();
          if (tipoContenido.startsWith('audio/')) return;

          const rawName = (doc.nombre_archivo || '');
          const upperName = rawName.toUpperCase();

          // Si ya viene marcado como borroso o error, no re-procesar
          if (upperName.includes('BORROSO') || upperName.includes('ERROR')) return;

          // Si kommo-webhook ya lo clasificó y verificó en servidor, evitar doble llamada a Groq:
          // solo refrescar UI, evaluar PDF Único y extraer firma si aplica.
          if (doc.verificado === true) {
            window.dispatchEvent(new CustomEvent('documentProcessed', { detail: { documentId: doc.id, clientId: doc.cliente_id } }));
            window.dispatchEvent(new CustomEvent('generatePdfUnicoCheck', { detail: { clientId: doc.cliente_id } }));
            window.dispatchEvent(new CustomEvent('refreshClientData', { detail: { clientId: doc.cliente_id } }));

            const isSignableName = ['PASAPORTE', 'PASSAPORTE', 'CARNET', 'RNM', 'CRNM', 'CEDULA', 'IDENTIDAD'].some(k => upperName.includes(k));
            if (isSignableName) {
              try {
                const blob = await downloadDocumentBlob(doc);
                const isPdf = tipoContenido === 'application/pdf' || rawName.toLowerCase().endsWith('.pdf');
                let imgSource = blob;
                if (isPdf) {
                  const { convertPdfPageToImageBase64 } = await import('../services/pdfToImage');
                  ({ base64: imgSource } = await convertPdfPageToImageBase64(blob));
                }
                const cli = await getCliente(doc.cliente_id).catch(() => null);
                const { autoExtractClientSignature } = await import('../services/autonomousAgentService');
                await autoExtractClientSignature(doc.cliente_id, imgSource, cli?.nombre || '', () => {}).catch(() => {});
              } catch {}
            }
            return;
          }

          // Evitar procesar dos veces el mismo documento en paralelo con autonomousAgentService
          const lockKey = String(doc.id);
          if (inFlightDocIds.has(lockKey)) return;
          inFlightDocIds.add(lockKey);

          try {
            // Verificar si el documento es analizable (imagen o PDF)
            const nombre = rawName.toLowerCase();
            const isImage = tipoContenido.startsWith('image/') || nombre.endsWith('.jpg') || nombre.endsWith('.jpeg') || nombre.endsWith('.png') || nombre.endsWith('.webp');
            const isPdf = tipoContenido === 'application/pdf' || nombre.endsWith('.pdf');

            if (!isImage && !isPdf) return;

            const blob = await downloadDocumentBlob(doc).catch(() => null);
            if (!blob) {
              console.warn('[GlobalIncomingDocumentListener] No se pudo descargar el archivo para doc #' + doc.id);
              return;
            }

            const fileForAi = new File(
              [blob],
              doc.nombre_archivo || (isPdf ? 'documento.pdf' : 'documento.jpg'),
              { type: tipoContenido || blob.type || (isPdf ? 'application/pdf' : 'image/jpeg') }
            );

            // Analizar con IA de Visión (Groq) con prompts estrictos anti-alucinación
            const aiData = await analyzeIncomingDocument(fileForAi);
            if (!aiData) return;

            // CASO A: Imagen borrosa o ilegible detectada
            if (aiData.DOCUMENTO_BORROSO === true || aiData.ILEGIBLE === true) {
              const motivo = aiData.MOTIVO_ILEGIBLE || 'Imagen borrosa o sin nitidez suficiente';
              const originalName = doc.nombre_archivo || 'Documento WhatsApp';
              const flaggedName = originalName.startsWith('⚠️ BORROSO - ') ? originalName : `⚠️ BORROSO - ${originalName}`;

              await supabase.from('documentos_pendientes').update({
                nombre_archivo: flaggedName
              }).eq('id', doc.id);

              toast.error(
                `⚠️ Documento de WhatsApp borroso o ilegible detectado (${motivo}). La IA no inventó datos. Solicita una nueva foto al cliente.`,
                { duration: 10000, icon: '🔍' }
              );

              try {
                await supabase.from('notificaciones_equipo').insert({
                  cliente_id: doc.cliente_id,
                  mensaje: `⚠️ Documento borroso recibido por WhatsApp para cliente #${doc.cliente_id}: ${motivo}. Solicitar reenvío nítido.`
                });
              } catch  {}

              window.dispatchEvent(new CustomEvent('documentProcessed', { detail: { documentId: doc.id, blurry: true } }));
              return;
            }

            // CASO B: Documento nítido con datos legibles
            const tieneDatos = Object.keys(aiData).filter(
              k => aiData[k] && !['DOCUMENTO_BORROSO', 'ILEGIBLE', 'MOTIVO_ILEGIBLE', 'TIPO_DOCUMENTO'].includes(k)
            ).length > 0;

            if (!tieneDatos) {
              if (aiData.TIPO_DOCUMENTO && aiData.TIPO_DOCUMENTO !== 'OTRO') {
                await saveDocumentClassification(doc, aiData).catch(() => {});
                window.dispatchEvent(new CustomEvent('documentProcessed', { detail: { documentId: doc.id, payment: true } }));
              }
              return;
            }

            const currentCliente = await getCliente(doc.cliente_id);
            if (!currentCliente) return;

            const tipoDoc = aiData.TIPO_DOCUMENTO || 'DOCUMENTO';

            const { moved, targetClient, isNewClient, isBlurry } = await resolvePersonAndApplyData({
              currentCliente,
              extractedData: aiData,
              moveDocument: (targetId, newName) => reassignDocument(doc.id, targetId, newName),
            });

            if (isBlurry) {
              return;
            }

            const finalClientId = targetClient?.id || currentCliente.id;

            if (moved) {
              toast.success(
                `🔀 Documento de WhatsApp "${tipoDoc}" de ${aiData.NOMBRE_COMPLETO || 'familiar'} detectado — ` +
                `${isNewClient ? 'se creó la ficha de' : 'se vinculó a'} ` +
                `"${targetClient.nombre}", se le pasó el documento y se completaron sus datos personales ✨`,
                { duration: 10000, icon: '🔀' }
              );
            } else {
              // Auto-renombrar el documento del titular para mantener orden
              await saveDocumentClassification(doc, aiData, { verificado: true });

              toast.success(
                `✨ Documento de WhatsApp "${tipoDoc}" procesado automáticamente para ${currentCliente.nombre}`,
                { duration: 9000, icon: '📄' }
              );
            }

            // Si el documento clasificado fue un Pasaporte, Carnet o RNM, extraer firma de inmediato
            const isSignable = tipoDoc.includes('PASAPORTE') || tipoDoc.includes('CARNET') || tipoDoc.includes('RNM') || Boolean(aiData.FIRMA_BBOX?.found);
            if (isSignable) {
              const { autoExtractClientSignature } = await import('../services/autonomousAgentService');
              await autoExtractClientSignature(finalClientId, fileForAi, targetClient?.nombre || currentCliente.nombre, () => {}, aiData.FIRMA_BBOX).catch(() => {});
            }

            // Notificar a componentes en pantalla para refrescar y evaluar PDF Único
            window.dispatchEvent(new CustomEvent('documentProcessed', { detail: { documentId: doc.id, moved, targetClient, clientId: finalClientId } }));
            window.dispatchEvent(new CustomEvent('generatePdfUnicoCheck', { detail: { clientId: finalClientId } }));
            window.dispatchEvent(new CustomEvent('refreshClientData', { detail: { clientId: finalClientId } }));

          } catch (err) {
            console.error('[GlobalIncomingDocumentListener] Error procesando documento automático:', err);
          } finally {
            inFlightDocIds.delete(lockKey);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  return null;
};
