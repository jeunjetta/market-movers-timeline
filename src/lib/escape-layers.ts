/**
 * Escape closes only the top overlay. Layers register in open order, so the
 * last opened story or Filters menu is the one Escape dismisses.
 */

export interface EscapeLayerStack {
  push(name: string, close: () => void): () => void;
  handleEscape(): boolean;
}

export function createEscapeLayerStack(): EscapeLayerStack {
  const layers: Array<{ id: number; close: () => void }> = [];
  let nextId = 1;

  return {
    push(_name, close) {
      const id = nextId++;
      layers.push({ id, close });
      return () => {
        const index = layers.findIndex((layer) => layer.id === id);
        if (index >= 0) layers.splice(index, 1);
      };
    },
    handleEscape() {
      const top = layers.pop();
      if (!top) return false;
      top.close();
      return true;
    },
  };
}

const pageStack = createEscapeLayerStack();
let listening = false;

function onEscapeKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (!pageStack.handleEscape()) return;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

/** Register an overlay. The returned function unregisters it. */
export function pushEscapeLayer(name: string, close: () => void): () => void {
  if (!listening && typeof window !== 'undefined') {
    window.addEventListener('keydown', onEscapeKey, true);
    listening = true;
  }
  return pageStack.push(name, close);
}
