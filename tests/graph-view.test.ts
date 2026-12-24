import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GRAPH_ZOOM_MAX,
  GRAPH_ZOOM_MAX_NARROW,
  GRAPH_ZOOM_MIN,
  clampGraphZoom,
  graphPanMoved,
  graphZoomMax,
  pinchGraphZoom,
  pointerDistance,
  stepGraphZoom,
} from '../src/lib/graph-view.js';

describe('graph view zoom and pan', () => {
  it('lets a narrow canvas zoom further than a wide one', () => {
    assert.equal(graphZoomMax(false), GRAPH_ZOOM_MAX);
    assert.equal(graphZoomMax(true), GRAPH_ZOOM_MAX_NARROW);
    assert.equal(clampGraphZoom(0.1, false), GRAPH_ZOOM_MIN);
    assert.equal(clampGraphZoom(9, false), GRAPH_ZOOM_MAX);
    assert.equal(clampGraphZoom(9, true), GRAPH_ZOOM_MAX_NARROW);
    assert.equal(clampGraphZoom(Number.NaN, false), 1);
  });

  it('steps zoom in 0.15 increments and stays inside the clamp', () => {
    assert.equal(stepGraphZoom(1, 1, false), 1.15);
    assert.equal(stepGraphZoom(1, -1, false), 0.85);
    assert.equal(stepGraphZoom(GRAPH_ZOOM_MAX, 1, false), GRAPH_ZOOM_MAX);
    assert.equal(stepGraphZoom(GRAPH_ZOOM_MIN, -1, true), GRAPH_ZOOM_MIN);
    assert.equal(stepGraphZoom(2.7, 1, true), GRAPH_ZOOM_MAX_NARROW);
  });

  it('scales pinch zoom from the start distance', () => {
    assert.equal(pointerDistance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
    assert.equal(pinchGraphZoom(1, 100, 150, false), 1.5);
    assert.equal(pinchGraphZoom(1, 0, 150, false), 1);
    assert.equal(pinchGraphZoom(1.5, 100, 400, false), GRAPH_ZOOM_MAX);
    assert.equal(pinchGraphZoom(1.5, 100, 400, true), 2.8);
  });

  it('treats a short pointer travel as a tap, not a pan', () => {
    assert.equal(graphPanMoved(10, 10, 12, 11), false);
    assert.equal(graphPanMoved(10, 10, 20, 10), true);
  });
});
