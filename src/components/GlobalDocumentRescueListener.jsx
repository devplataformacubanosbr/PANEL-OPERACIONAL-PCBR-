import { useEffect } from 'react';
import toast from 'react-hot-toast';
import { rescueMissingChatDocuments } from '../services/storageService';

const RESCUE_SESSION_KEY = 'chat_document_rescue_done';
let rescuePromise = null;

async function runRescueWithRetry() {
  let lastResult = { inserted: 0, failed: 0 };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      lastResult = await rescueMissingChatDocuments({ familyOcr: 'recent' });
      if ((lastResult.failed || 0) === 0) return lastResult;
    } catch (err) {
      if (attempt === 3) throw err;
      console.warn('[GlobalDocumentRescueListener] Reintentando recuperación de documentos:', err);
    }
    await new Promise((resolve) => window.setTimeout(resolve, 4000));
  }
  return lastResult;
}

/**
 * Al abrir el panel, registra en Documentos los adjuntos del chat que el
 * webhook anterior dejó solo en la conversación.
 */
export const GlobalDocumentRescueListener = () => {
  useEffect(() => {
    if (sessionStorage.getItem(RESCUE_SESSION_KEY) === '1') return undefined;

    if (!rescuePromise) {
      rescuePromise = runRescueWithRetry()
        .then((result) => {
          sessionStorage.setItem(RESCUE_SESSION_KEY, '1');
          if ((result?.inserted || 0) > 0) {
            toast.success(`Se recuperaron ${result.inserted} documentos del chat.`);
            window.dispatchEvent(new CustomEvent('refreshClientData', { detail: {} }));
          }
          return result;
        })
        .catch((err) => {
          console.warn('[GlobalDocumentRescueListener] No se pudieron recuperar documentos del chat:', err);
        })
        .finally(() => {
          rescuePromise = null;
        });
    }

    return undefined;
  }, []);

  return null;
};
