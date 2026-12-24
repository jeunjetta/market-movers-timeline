import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MARKER_HIT_PX,
  clampMarkerY,
  markerHitBox,
  markerHitBoxes,
  markerIsOnPlot,
  markerTapPoint,
  nearestMarkerId,
} from '../src/lib/chart-marker-hit.js';

describe('chart marker hit targets', () => {
  it('keeps a 44px target fully inside the plot for the left-most dot', () => {
    const hit = markerHitBox(2, 40, 320, 280);
    assert.equal(hit.size, MARKER_HIT_PX);
    assert.equal(hit.left, 0);
    assert.ok(hit.left + hit.size <= 320);
    assert.ok(hit.top >= 0);
    assert.ok(hit.top + hit.size <= 280);
  });

  it('centres the target when the dot sits inside the plot', () => {
    const hit = markerHitBox(160, 140, 320, 280);
    assert.equal(hit.left, 160 - MARKER_HIT_PX / 2);
    assert.equal(hit.top, 140 - MARKER_HIT_PX / 2);
  });

  it('keeps a right-edge dot tappable', () => {
    const hit = markerHitBox(318, 10, 320, 280);
    assert.equal(hit.left, 320 - MARKER_HIT_PX);
    assert.equal(hit.top, 0);
  });

  it('treats a slightly off-plot x as still on the plot', () => {
    assert.equal(markerIsOnPlot(-8, 320), true);
    assert.equal(markerIsOnPlot(0, 320), true);
    assert.equal(markerIsOnPlot(320, 320), true);
    assert.equal(markerIsOnPlot(-40, 320), false);
    assert.equal(markerIsOnPlot(400, 320), false);
    assert.equal(markerIsOnPlot(Number.NaN, 320), false);
  });

  it('falls back to a 1px target when the requested hit size is invalid', () => {
    const hit = markerHitBox(10, 10, 0, 0, 0);
    assert.equal(hit.size, 1);
    assert.equal(hit.left, 0);
    assert.equal(hit.top, 0);
  });

  it('keeps a 44px target on an isolated left-most dot and shrinks clustered dots', () => {
    const hits = markerHitBoxes(
      [
        { x: 2, y: 40 },
        { x: 160, y: 140 },
        { x: 172, y: 140 },
      ],
      320,
      280
    );
    assert.equal(hits[0]!.size, MARKER_HIT_PX);
    assert.equal(hits[0]!.left, 0);
    assert.ok(hits[1]!.size < MARKER_HIT_PX);
    assert.ok(hits[2]!.size < MARKER_HIT_PX);
  });

  it('keeps the left-most target at 44px when the next dot is close', () => {
    const hits = markerHitBoxes(
      [
        { x: 30, y: 80 },
        { x: 2, y: 80 },
      ],
      320,
      280
    );
    assert.equal(hits[1]!.size, MARKER_HIT_PX);
    assert.equal(hits[1]!.left, 0);
    assert.ok(hits[0]!.size < MARKER_HIT_PX);
  });

  it('uses the pointer-up point when a touch click lands a few pixels off', () => {
    assert.deepEqual(markerTapPoint(293, 80, 296, 80), { x: 293, y: 80 });
    assert.deepEqual(markerTapPoint(null, null, 296, 80), { x: 296, y: 80 });
    assert.deepEqual(markerTapPoint(Number.NaN, 80, 296, 81), { x: 296, y: 81 });
  });

  it('clamps a marker centre that the price scale placed past the plot edge', () => {
    assert.equal(clampMarkerY(284.7, 280), 272);
    assert.equal(clampMarkerY(-4, 280), 8);
    assert.equal(clampMarkerY(140, 280), 140);
    assert.equal(clampMarkerY(Number.NaN, 280), 8);
    assert.equal(clampMarkerY(40, 0), 40);
    const firstY = clampMarkerY(284.7, 280);
    assert.equal(
      nearestMarkerId(4.5, firstY, [
        { id: 'first', x: 4.5, y: firstY },
        { id: 'second', x: 5.8, y: 253.4 },
      ]),
      'first'
    );
  });

  it('resolves a tap to the nearest dot centre inside the 44px radius', () => {
    const markers = [
      { id: 'first', x: 2, y: 80 },
      { id: 'second', x: 28, y: 80 },
      { id: 'third', x: 54, y: 80 },
    ];
    assert.equal(nearestMarkerId(2, 80, markers), 'first');
    assert.equal(nearestMarkerId(28, 80, markers), 'second');
    assert.equal(nearestMarkerId(42, 80, markers), 'third');
    assert.equal(nearestMarkerId(2, 80 + MARKER_HIT_PX + 1, markers), null);
    assert.equal(nearestMarkerId(Number.NaN, 80, markers), null);
  });
});
