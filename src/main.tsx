import { ClerkProvider } from '@clerk/react';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { WorkspaceLoadingShell } from './components/WorkspaceLoadingShell';
import { markClerkActive, readClerkPublishableKey } from './lib/api-auth';
import { CHROME_PALETTE } from './lib/chrome-palette';
import { startMarketGraphPrefetch } from './lib/initial-load';
import './index.css';

// Start loading the public timeline immediately in parallel with /api/auth/config.
startMarketGraphPrefetch();

const bakedKey = readClerkPublishableKey(
  (import.meta as { env?: { VITE_CLERK_PUBLISHABLE_KEY?: unknown } }).env?.VITE_CLERK_PUBLISHABLE_KEY
);

const clerkAppearance = {
  variables: {
    colorPrimary: CHROME_PALETTE.brand,
    colorBackground: CHROME_PALETTE.surface,
    colorText: CHROME_PALETTE.ink,
    colorTextSecondary: CHROME_PALETTE.muted,
    colorInputBackground: CHROME_PALETTE.inset,
    colorInputText: CHROME_PALETTE.ink,
    colorDanger: CHROME_PALETTE.brand,
    colorSuccess: CHROME_PALETTE.link,
    colorWarning: CHROME_PALETTE.muted,
    colorNeutral: CHROME_PALETTE.line,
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

  if (!ready) return <WorkspaceLoadingShell fullPage />;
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
