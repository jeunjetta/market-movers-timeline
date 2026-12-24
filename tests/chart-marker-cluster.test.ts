import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLUSTER_PX,
  clusterChartMarkers,
  markersShouldCluster,
} from '../src/lib/chart-marker-cluster.js';

describe('chart marker clusters', () => {
  it('clusters dots closer than 3px', () => {
    assert.equal(CLUSTER_PX, 3);
    assert.equal(
      markersShouldCluster({ id: 'a', x: 40, y: 40 }, { id: 'b', x: 42, y: 40 }, 320, 280),
      true
    );
    const clusters = clusterChartMarkers(
      [
        { id: 'a', x: 40, y: 40 },
        { id: 'b', x: 42.5, y: 41 },
        { id: 'c', x: 180, y: 80 },
      ],
      320,
      280
    );
    assert.equal(clusters.length, 2);
    const grouped = clusters.find((cluster) => cluster.members.length === 2);
    assert.ok(grouped);
    assert.deepEqual(
      grouped!.members.map((member) => member.id),
      ['a', 'b']
    );
    assert.equal(clusters.some((cluster) => cluster.id === 'c'), true);
  });

  it('does not cluster dots a few pixels apart that a nearest-centre tap can still split', () => {
    assert.equal(
      markersShouldCluster({ id: 'a', x: 100, y: 80 }, { id: 'b', x: 106, y: 82 }, 320, 280),
      false
    );
  });

  it('rejects a non-finite centre distance', () => {
    assert.equal(
      markersShouldCluster({ id: 'a', x: Number.NaN, y: 80 }, { id: 'b', x: 100, y: 80 }, 320, 280),
      false
    );
  });

  it('leaves dots a finger can tell apart as singletons', () => {
    assert.equal(
      markersShouldCluster({ id: 'a', x: 40, y: 40 }, { id: 'b', x: 80, y: 40 }, 320, 280),
      false
    );
    const clusters = clusterChartMarkers(
      [
        { id: 'a', x: 40, y: 40 },
        { id: 'b', x: 80, y: 40 },
      ],
      320,
      280
    );
    assert.equal(clusters.length, 2);
    assert.equal(clusters.every((cluster) => cluster.members.length === 1), true);
  });

  it('returns no clusters for an empty marker list', () => {
    assert.deepEqual(clusterChartMarkers([], 320, 280), []);
  });
});
