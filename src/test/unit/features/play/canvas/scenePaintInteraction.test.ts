import { describe, expect, it } from 'vitest';
import {
  advancePolyline,
  appendFreeformPoint,
  applyPreviewStrokeTail,
  createSceneDrawing,
  previewStrokeTail,
  smoothFreeform,
  type PreviewStroke,
} from '../../../../../features/play/canvas/scenePaintInteraction';
import { MAX_DRAWING_PREVIEW_POINTS } from '../../../../../shared/network';
import type {
  SceneDrawingPoint,
  SceneDrawingStyle,
} from '../../../../../shared/scenes';

/** What a watcher holds after receiving the tail of `points` as it stood. */
function receiveTail(
  watcher: PreviewStroke,
  points: readonly SceneDrawingPoint[],
): void {
  const tail = previewStrokeTail(points);
  expect(tail.points.length).toBeLessThanOrEqual(MAX_DRAWING_PREVIEW_POINTS);
  applyPreviewStrokeTail(watcher, tail.start, tail.points);
}

const hundredths = ({ x, y }: SceneDrawingPoint) => ({
  x: Math.round(x * 100) / 100,
  y: Math.round(y * 100) / 100,
});

const style: SceneDrawingStyle = {
  edge: 'hard',
  fillColor: '#ffffff',
  fillEnabled: true,
  fillOpacity: 0.25,
  hardness: 1,
  strokeColor: '#ffffff',
  strokeOpacity: 1,
  strokeWidth: 8,
};

describe('scene paint interaction', () => {
  it('samples freeform movement in screen-space resolution', () => {
    const points = [{ x: 0, y: 0 }];
    expect(appendFreeformPoint(points, { x: 0.1, y: 0 }, 1)).toBe(false);
    expect(appendFreeformPoint(points, { x: 0.3, y: 0 }, 1)).toBe(true);
    expect(points).toEqual([{ x: 0, y: 0 }, { x: 0.3, y: 0 }]);
  });

  it('closes near the first polyline point before considering double-click', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 50 },
    ];
    expect(advancePolyline(points, { x: 2, y: 1 }, 2, 1)).toBe('close');
    expect(points).toHaveLength(3);
    expect(advancePolyline(points, { x: 100, y: 100 }, 2, 1)).toBe(
      'finish',
    );
  });

  it('normalizes committed drawings around their center', () => {
    const drawing = createSceneDrawing(
      [{ x: 10, y: 20 }, { x: 30, y: 40 }],
      'polyline',
      style,
      true,
      'drawing-id',
      'player-id',
    );

    expect(drawing).toMatchObject({
      closed: true,
      id: 'drawing-id',
      ownerId: 'player-id',
      x: 20,
      y: 30,
    });
    expect(drawing.points).toEqual([{ x: -10, y: -10 }, { x: 10, y: 10 }]);
    expect(drawing.style.fillEnabled).toBe(true);
  });

  it('lets a watcher rebuild a long live stroke point for point despite lost updates', () => {
    const stroke = Array.from({ length: 300 }, (_, index) => ({
      x: index * 1.234567891,
      y: Math.sin(index / 7) * 98.76543219,
    }));
    const watcher: PreviewStroke = { indices: [], points: [] };

    // An update every three new points; every other one is lost on the way,
    // though the last one arrives.
    for (let end = 3, sent = 0; end <= stroke.length; end += 3, sent += 1) {
      if (sent % 2 === 0 || end === stroke.length) {
        receiveTail(watcher, stroke.slice(0, end));
      }
    }

    expect(watcher.points).toEqual(stroke.map(hundredths));
  });

  it('follows a Polyline vertex being removed from the live stroke', () => {
    const vertices = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 40 },
      { x: 0, y: 40 },
    ];
    const watcher: PreviewStroke = { indices: [], points: [] };

    receiveTail(watcher, vertices);
    receiveTail(watcher, vertices.slice(0, 3));

    expect(watcher.points).toEqual(vertices.slice(0, 3));
  });

  it('keeps what a watcher already has when more updates are lost than the overlap covers', () => {
    const stroke = Array.from({ length: 60 }, (_, x) => ({ x, y: 0 }));
    const watcher: PreviewStroke = { indices: [], points: [] };

    receiveTail(watcher, stroke.slice(0, 16));
    receiveTail(watcher, stroke);

    expect(watcher.points).toEqual([
      ...stroke.slice(0, 16),
      ...stroke.slice(60 - MAX_DRAWING_PREVIEW_POINTS),
    ]);
  });

  it('filters coarse Freeform jitter without moving its endpoints', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 4 },
      { x: 20, y: -4 },
      { x: 30, y: 4 },
      { x: 40, y: 0 },
    ];

    const smoothed = smoothFreeform(points);

    expect(smoothed[0]).toEqual(points[0]);
    expect(smoothed.at(-1)).toEqual(points.at(-1));
    expect(Math.max(...smoothed.slice(1, -1).map((point) => Math.abs(point.y))))
      .toBeLessThan(1);
    expect(points).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 4 },
      { x: 20, y: -4 },
      { x: 30, y: 4 },
      { x: 40, y: 0 },
    ]);
  });
});
