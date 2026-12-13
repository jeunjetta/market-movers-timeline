import { ClerkProvider } from '@clerk/react';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { markClerkActive, readClerkPublishableKey } from './lib/api-auth';
import './index.css';

const bakedKey = readClerkPublishableKey(
  (import.meta as { env?: { VITE_CLERK_PUBLISHABLE_KEY?: unknown } }).env?.VITE_CLERK_PUBLISHABLE_KEY
);

const clerkAppearance = {
  variables: {
    colorPrimary: '#0F766E',
    colorBackground: '#FFFFFF',
    colorText: '#142130',
    colorTextSecondary: '#526478',
    colorInputBackground: '#F8FAFC',
    colorInputText: '#142130',
    colorDanger: '#2546A6',
    colorSuccess: '#0F766E',
    colorWarning: '#526478',
    colorNeutral: '#64748B',
    borderRadius: '0.5rem',
    fontFamily: 'DM Sans, system-ui, sans-serif',
  },
};

function Root() {
  const [publishableKey, setPublishableKey] = useState(bakedKey);
  const [ready, setReady] = useState(bakedKey.length > 0);

  useEffect(() => {
    if (bakedKey) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3000);
    fetch('/api/auth/config', { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { publishableKey?: unknown } | null) => {
        setPublishableKey(readClerkPublishableKey(body?.publishableKey));
      })
      .catch(() => {
        setPublishableKey('');
      })
      .finally(() => {
        window.clearTimeout(timer);
        setReady(true);
      });
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  if (!ready) return null;
  if (!publishableKey) {
    markClerkActive(false);
    return <App />;
  }
  markClerkActive(true);
  return (
    <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance}>
      <App />
    </ClerkProvider>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
