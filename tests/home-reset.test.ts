import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  HOME_PATH,
  createHomeResetState,
  isPlainPrimaryClick,
  needsHomeUrlNavigation,
  resolveSelectedEventOnDatasetUpdate,
} from '../src/lib/home-reset.js';

describe('home reset (#194)', () => {
  it('produces a clean home state with no event selected and all filters reset', () => {
    const state = createHomeResetState();
    assert.equal(HOME_PATH, '/');
    assert.equal(state.view, 'split');
    assert.equal(state.selectedEventId, null);
    assert.equal(state.deepLinkEventId, null);
    assert.equal(state.windowAnchorMs, null);
    assert.equal(state.chartFollowsSelection, false);
    assert.equal(state.heldEventTicker, null);
    assert.equal(state.restoredTicker, null);
    assert.equal(state.searchQuery, '');
    assert.equal(state.categoryGroup, 'all');
    assert.equal(state.statusFilter, 'all');
    assert.equal(state.assetFilter, 'BTC/USD');
    assert.deepEqual(state.chartIndicators, {
      sma50: false,
      ema20: false,
      sma200: false,
      volume: false,
    });
    assert.equal(state.overlayPref, null);
    assert.equal(state.selectedEntityName, null);
    assert.equal(state.selectedDate, null);
    assert.equal(state.hoveredEventId, null);
    assert.deepEqual(state.compareEventIds, [] as string[]);

    // Returns fresh indicator and compare objects each time so callers cannot mutate defaults.
    state.chartIndicators.sma50 = true;
    state.compareEventIds.push('mov-1');
    const fresh = createHomeResetState();
    assert.equal(fresh.chartIndicators.sma50, false);
    assert.deepEqual(fresh.compareEventIds, [] as string[]);
  });

  it('keeps selection cleared across live SSE dataset updates after returning home', () => {
    const eventIds = new Set(['mov-a', 'mov-b']);

    // Cleared by user with clean URL -> stays null instead of re-selecting defaultEventId.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: null,
        urlEventId: null,
        eventIds,
        selectionClearedByUser: true,
        defaultEventId: 'mov-a',
      }),
      null
    );

    // Initial landing load (not cleared by user) -> selects defaultEventId.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: null,
        urlEventId: null,
        eventIds,
        selectionClearedByUser: false,
        defaultEventId: 'mov-a',
      }),
      'mov-a'
    );

    // Existing valid selection is preserved across SSE updates.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: 'mov-b',
        urlEventId: null,
        eventIds,
        selectionClearedByUser: false,
        defaultEventId: 'mov-a',
      }),
      'mov-b'
    );

    // Valid ?event= deep link wins over default when previous selection is missing.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: 'mov-deleted',
        urlEventId: 'mov-b',
        eventIds,
        selectionClearedByUser: false,
        defaultEventId: 'mov-a',
      }),
      'mov-b'
    );

    // If the user explicitly cleared selection but a valid URL event is present, honour URL.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: null,
        urlEventId: 'mov-b',
        eventIds,
        selectionClearedByUser: true,
        defaultEventId: 'mov-a',
      }),
      'mov-b'
    );

    // If a previous selection disappears from the dataset while not cleared, fall back to default.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: 'mov-deleted',
        urlEventId: 'mov-missing',
        eventIds,
        selectionClearedByUser: false,
        defaultEventId: 'mov-a',
      }),
      'mov-a'
    );
  });

  it('recomputes the plain / landing pick when a newer past event arrives before the reader chooses', () => {
    const eventIds = new Set(['mov-a', 'mov-b']);

    // Cached first paint selected A. Fresh data now names B as the latest past event.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: 'mov-a',
        urlEventId: null,
        eventIds,
        selectionClearedByUser: false,
        defaultEventId: 'mov-b',
        landingSelectionPending: true,
      }),
      'mov-b'
    );

    // A ?event= deep link still wins over the recomputed landing pick.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: 'mov-a',
        urlEventId: 'mov-a',
        eventIds,
        selectionClearedByUser: false,
        defaultEventId: 'mov-b',
        landingSelectionPending: true,
      }),
      'mov-a'
    );

    // After the reader picks a row, later refreshes keep that choice.
    assert.equal(
      resolveSelectedEventOnDatasetUpdate({
        previousEventId: 'mov-a',
        urlEventId: null,
        eventIds,
        selectionClearedByUser: false,
        defaultEventId: 'mov-b',
        landingSelectionPending: false,
      }),
      'mov-a'
    );
  });

  it('intercepts only unmodified primary clicks on the brand home link', () => {
    assert.equal(
      isPlainPrimaryClick({
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      true
    );
    assert.equal(
      isPlainPrimaryClick({
        button: 1,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      false
    );
    assert.equal(
      isPlainPrimaryClick({
        button: 0,
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      false
    );
    assert.equal(
      isPlainPrimaryClick({
        button: 0,
        metaKey: false,
        ctrlKey: true,
        shiftKey: false,
        altKey: false,
      }),
      false
    );
    assert.equal(
      isPlainPrimaryClick({
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: true,
        altKey: false,
      }),
      false
    );
    assert.equal(
      isPlainPrimaryClick({
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: true,
      }),
      false
    );
  });

  it('detects when the browser URL carries qualifiers or a non-root path', () => {
    assert.equal(needsHomeUrlNavigation({ pathname: '/', search: '', hash: '' }), false);
    assert.equal(
      needsHomeUrlNavigation({ pathname: '/', search: '?event=mov-1&ticker=NVDA', hash: '' }),
      true
    );
    assert.equal(needsHomeUrlNavigation({ pathname: '/', search: '?chart=v2', hash: '' }), true);
    assert.equal(needsHomeUrlNavigation({ pathname: '/', search: '', hash: '#top' }), true);
    assert.equal(needsHomeUrlNavigation({ pathname: '/ledger', search: '', hash: '' }), true);
  });
});
