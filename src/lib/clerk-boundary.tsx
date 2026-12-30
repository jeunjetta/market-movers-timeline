import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

/** Publishable key for the sibling Clerk host. Empty until the key is known. */
export const ClerkPublishableKeyContext = createContext('');

export function useClerkPublishableKey(): string {
  return useContext(ClerkPublishableKeyContext);
}

interface PortalEntry {
  node: HTMLElement;
  child: ReactNode;
}

const portalNodes = new Map<string, PortalEntry>();
const hostListeners = new Set<() => void>();

function notifyClerkPortalHost(): void {
  for (const listener of hostListeners) listener();
}

/**
 * Placeholder inside App. The matching Clerk tree is portaled here so App
 * itself never remounts when the publishable key arrives.
 */
export function ClerkPortal({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [node, setNode] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    setNode(ref.current);
  }, []);

  useLayoutEffect(() => {
    if (!node) return;
    portalNodes.set(id, { node, child: children });
    notifyClerkPortalHost();
    return () => {
      const current = portalNodes.get(id);
      if (current?.node === node) portalNodes.delete(id);
      notifyClerkPortalHost();
    };
  }, [children, id, node]);

  return <span ref={ref} data-clerk-portal={id} style={{ display: 'contents' }} />;
}

/** Renders every registered Clerk island. Mount only under `ClerkProvider`. */
export function ClerkPortalHost() {
  const [, setTick] = useState(0);

  useLayoutEffect(() => {
    const listener = () => setTick((tick) => tick + 1);
    hostListeners.add(listener);
    notifyClerkPortalHost();
    return () => {
      hostListeners.delete(listener);
    };
  }, []);

  return (
    <>
      {[...portalNodes.entries()].map(([id, entry]) => createPortal(entry.child, entry.node, id))}
    </>
  );
}
