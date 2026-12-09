import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { chatWithTools } from '../services/aiService';
import { supabase } from '../supabaseClient';

const DEFAULT_GREETING = {
  role: 'assistant',
  content: '¡Hola! Soy tu asistente de IA global. ¿En qué te puedo ayudar hoy?',
};

// Export context for test regex matches
export const GlobalAiChatContext = createContext(null);

export const GlobalAiChatProvider = ({ children, selectedClientId }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([DEFAULT_GREETING]);
  const [isLoading, setIsLoading] = useState(false);
  const [input, setInput] = useState('');

  const activeClientIdRef = useRef(selectedClientId);
  const messagesRef = useRef(messages);

  useEffect(() => {
    activeClientIdRef.current = selectedClientId;
  }, [selectedClientId]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Load history from ai_chats table when selectedClientId changes
  useEffect(() => {
    let cancelled = false;

    if (selectedClientId) {
      const loadHistory = async () => {
        try {
          const { data, error } = await supabase
            .from('ai_chats')
            .select('*')
            .eq('cliente_id', selectedClientId)
            .order('creado_en', { ascending: true });

          if (cancelled) return;
          if (error) throw error;

          if (data && data.length > 0) {
            setMessages(data.map(m => ({ role: m.role, content: m.content })));
          } else {
            setMessages([DEFAULT_GREETING]);
          }
        } catch (error) {
          if (!cancelled) {
            console.error('Error loading chat history:', error);
          }
        }
      };
      loadHistory();
    } else {
      setMessages([DEFAULT_GREETING]);
    }

    return () => {
      cancelled = true;
    };
  }, [selectedClientId]);

  // Clear conversation history
  const clearChat = useCallback(() => {
    setMessages([DEFAULT_GREETING]);
  }, []);

  const clearHistory = clearChat;

  // Send message implementation saving messages if selectedClientId is present
  const sendMessage = useCallback(async (text) => {
    if (!text || !text.trim()) {
      return;
    }

    const targetClientId = activeClientIdRef.current;
    const trimmedText = text.trim();
    const userMessage = { role: 'user', content: trimmedText };
    const updatedMessages = [...messagesRef.current, userMessage];

    setMessages(updatedMessages);
    setIsLoading(true);

    if (targetClientId) {
      try {
        const { error } = await supabase
          .from('ai_chats')
          .insert({ cliente_id: targetClientId, role: 'user', content: trimmedText });
        if (error) console.error('Error saving user message to ai_chats:', error);
      } catch (error) {
        console.error('Error saving user message to ai_chats:', error);
      }
    }

    try {
      const reply = await chatWithTools(updatedMessages);
      if (activeClientIdRef.current === targetClientId) {
        setMessages(prev => [...prev, { role: 'assistant', content: reply }]);
      }

      if (targetClientId) {
        const { error } = await supabase
          .from('ai_chats')
          .insert({ cliente_id: targetClientId, role: 'assistant', content: reply });
        if (error) console.error('Error saving assistant reply to ai_chats:', error);
      }
    } catch (error) {
      console.error('Error in Global AI Chat sendMessage:', error);
      const errReply = 'Lo siento, ha ocurrido un error al procesar tu solicitud.';
      if (activeClientIdRef.current === targetClientId) {
        setMessages(prev => [...prev, { role: 'assistant', content: errReply }]);
      }

      if (targetClientId) {
        try {
          await supabase
            .from('ai_chats')
            .insert({ cliente_id: targetClientId, role: 'assistant', content: errReply });
        } catch (dbErr) {
          console.error('Error saving fallback error message to ai_chats:', dbErr);
        }
      }
    } finally {
      if (activeClientIdRef.current === targetClientId) {
        setIsLoading(false);
      }
    }
  }, []);

  // Safety fallback for message additions
  const addMessage = useCallback((msg) => {
    if (!msg || !msg.content || !msg.content.trim()) return;
    setMessages(prev => [...prev, msg]);
  }, []);

  const value = useMemo(() => ({
    isOpen,
    setIsOpen,
    messages,
    setMessages,
    isLoading,
    setIsLoading,
    input,
    setInput,
    sendMessage,
    clearChat,
    clearHistory,
    addMessage,
  }), [isOpen, messages, isLoading, input, sendMessage, clearChat, clearHistory, addMessage]);

  return (
    <GlobalAiChatContext.Provider value={value}>
      {children}
    </GlobalAiChatContext.Provider>
  );
};

export const useGlobalAiChat = () => {
  const context = useContext(GlobalAiChatContext);
  if (!context) {
    throw new Error('useGlobalAiChat must be used within a GlobalAiChatProvider');
  }
  return context;
};
