import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { supabase } from '../supabaseClient';
import { chatWithClientContext } from '../services/aiService';
import { getDocuments } from '../services/storageService';
import { describeDocumentForAssistant } from '../utils/documentExtractionPolicy';
import { getChatHistoryFromN8n } from '../services/crmBridgeService';

export default function useClientAiChat(client, documentos = [], entradas = []) {
  const [isAiChatOpen, setIsAiChatOpen] = useState(false);
  const [aiChatMessages, setAiChatMessages] = useState([]);
  const [aiChatInput, setAiChatInput] = useState('');
  const [isAiChatLoading, setIsAiChatLoading] = useState(false);
  const [crmContext, setCrmContext] = useState('⏳ Cargando CRM...');

  const loadChatHistory = useCallback(async () => {
    if (!client) return;

    try {
      const { data } = await supabase
        .from('ai_chats')
        .select('*')
        .eq('cliente_id', client.id)
        .order('creado_en', { ascending: true });

      if (data && data.length > 0) {
        setAiChatMessages(data.map(d => ({ role: d.role, content: d.content })));
      } else {
        setAiChatMessages([
          {
            role: 'assistant',
            content: `¡Hola! Soy tu asistente IA. Tengo acceso a la base de datos y al CRM para ${client.nombre}. ¿En qué te ayudo?`,
          },
        ]);
      }

      // Fetch notas from Supabase
      const { data: notasData } = await supabase
        .from('mensajes')
        .select('texto, remitente, fecha_recepcion, media_name, media_type, media_url')
        .eq('cliente_id', client.id)
        .order('fecha_recepcion', { ascending: false })
        .limit(40);

      const notasOrdenadas = (notasData || []).slice().reverse();
      const notasText = notasOrdenadas.length > 0
        ? "Historial de Chat de WhatsApp (Kommo):\n" + notasOrdenadas.map(n => {
            const remitente = (!n.remitente || n.remitente === 'incoming') ? 'Cliente' : 'Agente';
            const adjunto = n.media_url
              ? ` [adjunto: ${n.media_name || n.media_type || 'archivo'}]`
              : '';
            return `- [${new Date(n.fecha_recepcion).toLocaleString()}] ${remitente}: ${n.texto || ''}${adjunto}`;
          }).join('\n')
        : "";

      const n8nData = await getChatHistoryFromN8n(client.id_kommo || client.id_crm);
      setCrmContext(`${notasText}\n\nHistorial CRM Externo:\n${n8nData || 'CRM sin historial'}`);
    } catch (err) {
      console.error('[useClientAiChat] loadChatHistory:', err);
      toast.error('No se pudo cargar el historial de chat.');
    }
  }, [client]);

  useEffect(() => {
    if (isAiChatOpen) {
      loadChatHistory();
    }
  }, [isAiChatOpen, loadChatHistory]);

  const handleSendAiMessage = useCallback(async (overrideText) => {
    const userMessage = (typeof overrideText === 'string' ? overrideText : aiChatInput).trim();
    if (!userMessage || !client) return;

    setAiChatInput('');
    setIsAiChatLoading(true);

    const newMessages = [...aiChatMessages, { role: 'user', content: userMessage }];
    setAiChatMessages(newMessages);

    supabase.from('ai_chats').insert({ cliente_id: client.id, role: 'user', content: userMessage }).then();

    try {
      let currentCrmContext = crmContext;
      const lowerMsg = userMessage.toLowerCase();
      if (lowerMsg.includes('mensaje') || lowerMsg.includes('historial') || lowerMsg.includes('kommo') || lowerMsg.includes('actualiza') || lowerMsg.includes('nuevo')) {
        currentCrmContext = await getChatHistoryFromN8n(client.id_kommo || client.id_crm);
        setCrmContext(currentCrmContext);
      }

      let currentDocs = documentos || [];
      try {
        currentDocs = await getDocuments(client.id);
      } catch (docErr) {
        console.warn('[useClientAiChat] No se pudieron refrescar los documentos:', docErr);
      }

      const supabaseCtx = {
        cliente: client,
        documentos: (currentDocs || []).map((doc) => describeDocumentForAssistant(doc)),
        tramites: entradas,
      };
      // chatWithClientContext sanitiza credenciales del portal antes de armar el prompt.

      const response = await chatWithClientContext(userMessage, newMessages, supabaseCtx, currentCrmContext);
      setAiChatMessages(prev => [...prev, { role: 'assistant', content: response }]);
      supabase.from('ai_chats').insert({ cliente_id: client.id, role: 'assistant', content: response }).then();
    } catch (err) {
      console.error('[useClientAiChat] sendAiMessage:', err);
      setAiChatMessages(prev => [...prev, { role: 'assistant', content: 'Lo siento, ocurrió un error contactando a la IA.' }]);
      toast.error('Error al procesar el mensaje. Intenta de nuevo.');
    } finally {
      setIsAiChatLoading(false);
    }
  }, [
	aiChatInput,
	aiChatMessages,
	client,
	documentos,
	entradas,
	crmContext
]);

  return {
    isAiChatOpen,
    setIsAiChatOpen,
    aiChatMessages,
    aiChatInput,
    setAiChatInput,
    isAiChatLoading,
    crmContext,
    handleSendAiMessage,
    setCrmContext,
  };
}
