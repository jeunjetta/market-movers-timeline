import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createEscapeLayerStack, pushEscapeLayer } from '../src/lib/escape-layers.js';

describe('escape layer stack', () => {
  it('closes only the top layer on Escape', () => {
    const closed: string[] = [];
    const stack = createEscapeLayerStack();
    stack.push('story', () => closed.push('story'));
    stack.push('filters', () => closed.push('filters'));

    assert.equal(stack.handleEscape(), true);
    assert.deepEqual(closed, ['filters']);
    assert.equal(stack.handleEscape(), true);
    assert.deepEqual(closed, ['filters', 'story']);
    assert.equal(stack.handleEscape(), false);
  });

  it('lets a later story sit above Filters', () => {
    const closed: string[] = [];
    const stack = createEscapeLayerStack();
    const popFilters = stack.push('filters', () => closed.push('filters'));
    stack.push('story', () => closed.push('story'));

    assert.equal(stack.handleEscape(), true);
    assert.deepEqual(closed, ['story']);
    popFilters();
    assert.equal(stack.handleEscape(), false);
  });

  it('closes the top page layer from a captured Escape key', () => {
    const listeners: Array<(event: KeyboardEvent) => void> = [];
    const previous = globalThis.window;
    (globalThis as { window?: unknown }).window = {
      addEventListener(_type: string, listener: (event: KeyboardEvent) => void) {
        listeners.push(listener);
      },
    };
    const closed: string[] = [];
    const popStory = pushEscapeLayer('story', () => closed.push('story'));
    const popFilters = pushEscapeLayer('filters', () => closed.push('filters'));
    const event = {
      key: 'Escape',
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    } as KeyboardEvent;
    listeners[0]?.(event);
    assert.deepEqual(closed, ['filters']);
    listeners[0]?.(event);
    assert.deepEqual(closed, ['filters', 'story']);
    popFilters();
    popStory();
    if (previous === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = previous;
  });
});
