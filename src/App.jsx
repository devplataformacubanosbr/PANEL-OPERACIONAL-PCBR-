/**
 * App.jsx — Punto de entrada principal de la aplicación.
 * 
 * Responsabilidad ÚNICA: componer AppProviders + AppLayout.
 * Toda la lógica fue delegada a:
 *   - AuthContext       → sesión y perfil de usuario
 *   - NotificationContext → notificaciones en tiempo real
 *   - AppLayout         → estructura visual (sidebar + header + main)
 *   - useNavigation     → routing basado en hash
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import AppProviders from './app/AppProviders';
import AppLayout from './app/AppLayout';
import { readPublicFormToken } from './utils/formAnswerMapping';

const PublicClientForm = lazy(() => import('./components/PublicClientForm'));

function App() {
  const [publicToken, setPublicToken] = useState(() => readPublicFormToken());

  useEffect(() => {
    const syncPublicToken = () => setPublicToken(readPublicFormToken());
    window.addEventListener('hashchange', syncPublicToken);
    window.addEventListener('popstate', syncPublicToken);
    return () => {
      window.removeEventListener('hashchange', syncPublicToken);
      window.removeEventListener('popstate', syncPublicToken);
    };
  }, []);

  if (publicToken) {
    return (
      <AppProviders>
        <Suspense fallback={null}>
          <PublicClientForm token={publicToken} />
        </Suspense>
      </AppProviders>
    );
  }

  return (
    <AppProviders>
      <AppLayout />
    </AppProviders>
  );
}

export default App;
