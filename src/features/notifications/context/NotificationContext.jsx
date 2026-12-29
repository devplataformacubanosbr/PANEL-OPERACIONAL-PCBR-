import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../../../shared/config/supabaseClient';
import { useAuth } from '../../auth/context/AuthContext';

const NotificationContext = createContext(null);

export const NotificationProvider = ({ children }) => {
  const { isAuthenticated } = useAuth();
  const [notificaciones, setNotificaciones] = useState([]);
  const [showNotifMenu, setShowNotifMenu] = useState(false);

  // Fetch initial notifications
  useEffect(() => {
    if (!isAuthenticated) {
      setNotificaciones([]);
      return undefined;
    }

    let cancelled = false;

    const fetchNotifs = async () => {
      try {
        const { data, error } = await supabase
          .from('notificaciones_equipo')
          .select('*')
          .eq('leida', false)
          .order('creado_en', { ascending: false })
          .limit(25);
        if (error) {
          console.error('[NotificationContext] Error cargando notificaciones:', error);
          return;
        }
        if (!cancelled && data) {
          setNotificaciones(data);
        }
      } catch (err) {
        console.error('[NotificationContext] Error de red cargando notificaciones:', err);
      }
    };
    fetchNotifs();

    // Subscribe to new notifications in real-time (deduplicated)
    const channel = supabase
      .channel('global_notifs')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notificaciones_equipo' }, (payload) => {
        const incoming = payload?.new;
        if (!incoming || incoming.leida) return;
        setNotificaciones(prev => {
          if (prev.some(n => n.id === incoming.id)) return prev;
          return [incoming, ...prev].slice(0, 50);
        });
      })
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [isAuthenticated]);

  const markNotifAsRead = useCallback(async (id) => {
    let removedItem = null;
    setNotificaciones(prev => {
      removedItem = prev.find(n => n.id === id) || null;
      return prev.filter(n => n.id !== id);
    });
    setShowNotifMenu(false);

    try {
      const { error } = await supabase.from('notificaciones_equipo').update({ leida: true }).eq('id', id);
      if (error) throw error;
    } catch (err) {
      console.error('[NotificationContext] Error marcando notificación como leída:', err);
      if (removedItem) {
        setNotificaciones(prev => (prev.some(n => n.id === removedItem.id) ? prev : [removedItem, ...prev]));
      }
    }
  }, []);

  const toggleNotifMenu = useCallback(() => {
    setShowNotifMenu(prev => !prev);
  }, []);

  const closeNotifMenu = useCallback(() => {
    setShowNotifMenu(false);
  }, []);

  const value = useMemo(() => ({
    notificaciones,
    showNotifMenu,
    markNotifAsRead,
    toggleNotifMenu,
    closeNotifMenu,
  }), [notificaciones, showNotifMenu, markNotifAsRead, toggleNotifMenu, closeNotifMenu]);

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
};

export const useNotifications = () => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotifications must be used within a NotificationProvider');
  }
  return context;
};

export default NotificationContext;
