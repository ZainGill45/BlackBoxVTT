import {
  MAX_DRAWING_PREVIEW_POINTS,
  MAX_DRAWING_PREVIEW_STROKE_POINTS,
} from '../../../shared/network';
import {
  MAX_DRAWING_POINTS,
  type SceneDrawing,
  type SceneDrawingPoint,
  type SceneDrawingStyle,
} from '../../../shared/scenes';

// Screen-pixel wobble expands in scene space as the camera zooms out. Repeated
// local averaging removes that high-frequency input without baking camera zoom
// into the canonical drawing shape; dense close-up samples move much less.
const FREEFORM_SMOOTHING_PASSES = 4;

export function appendFreeformPoint(
  points: SceneDrawingPoint[],
  point: SceneDrawingPoint,
  zoom: number,
  minimumScreenDistance = 0.25,
): boolean {
  const previous = points.at(-1);
  if (
    !previous ||
    Math.hypot(point.x - previous.x, point.y - previous.y) <
      minimumScreenDistance / zoom
  ) {
    return false;
  }
  points.push(point);
  return true;
}

export function advancePolyline(
  points: SceneDrawingPoint[],
  point: SceneDrawingPoint,
  detail: number,
  zoom: number,
): 'close' | 'finish' | 'full' | 'point-added' {
  const first = points[0];
  if (
    points.length >= 3 &&
    Math.hypot(point.x - first.x, point.y - first.y) * zoom <= 10
  ) {
    return 'close';
  }
  if (detail >= 2) {
    return 'finish';
  }
  if (points.length >= MAX_DRAWING_POINTS) {
    return 'full';
  }
  points.push(point);
  return 'point-added';
}

export function simplifyFreeform(
  points: SceneDrawingPoint[],
): SceneDrawingPoint[] {
  if (points.length <= 2) {
    return points.map((point) => ({ ...point }));
  }
  const simplified = [points[0]];
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = simplified[simplified.length - 1];
    const point = points[index];
    if (Math.hypot(point.x - previous.x, point.y - previous.y) >= 0.5) {
      simplified.push(point);
    }
  }
  simplified.push(points[points.length - 1]);
  if (simplified.length <= MAX_DRAWING_POINTS) {
    return simplified.map((point) => ({ ...point }));
  }
  const step = (simplified.length - 1) / (MAX_DRAWING_POINTS - 1);
  return Array.from({ length: MAX_DRAWING_POINTS }, (_, index) => ({
    ...simplified[
      Math.min(simplified.length - 1, Math.round(index * step))
    ],
  }));
}

export function smoothFreeform(
  points: readonly SceneDrawingPoint[],
): SceneDrawingPoint[] {
  if (points.length <= 2) {
    return points.map((point) => ({ ...point }));
  }
  let smoothed = points.map((point) => ({ ...point }));
  for (let pass = 0; pass < FREEFORM_SMOOTHING_PASSES; pass += 1) {
    const next = [smoothed[0]];
    for (let index = 1; index < smoothed.length - 1; index += 1) {
      next.push({
        x:
          (smoothed[index - 1].x +
            smoothed[index].x * 2 +
            smoothed[index + 1].x) /
          4,
        y:
          (smoothed[index - 1].y +
            smoothed[index].y * 2 +
            smoothed[index + 1].y) /
          4,
      });
    }
    next.push(smoothed[smoothed.length - 1]);
    smoothed = next;
  }
  return smoothed;
}

export function createSceneDrawing(
  points: SceneDrawingPoint[],
  kind: SceneDrawing['kind'],
  style: SceneDrawingStyle,
  closed: boolean,
  id: string,
  ownerId: string | null,
): SceneDrawing {
  const normalized = kind === 'freeform' ? simplifyFreeform(points) : points;
  const minX = Math.min(...normalized.map((point) => point.x));
  const maxX = Math.max(...normalized.map((point) => point.x));
  const minY = Math.min(...normalized.map((point) => point.y));
  const maxY = Math.max(...normalized.map((point) => point.y));
  const x = (minX + maxX) / 2;
  const y = (minY + maxY) / 2;
  return {
    closed,
    id,
    kind,
    ownerId,
    points: normalized.map((point) => ({
      x: point.x - x,
      y: point.y - y,
    })),
    revision: 0,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    style: {
      ...structuredClone(style),
      fillEnabled: kind === 'polyline' && closed && style.fillEnabled,
    },
    x,
    y,
  };
}

/** Live previews carry hundredths of a scene pixel, which keeps a full update
 * inside one datagram whatever the pointer produced. */
function previewCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * The newest part of a live stroke, as one preview update carries it: the
 * last points up to the stroke's current end. Consecutive updates overlap, so
 * a watcher that misses one still receives its points in the next.
 */
export function previewStrokeTail(points: readonly SceneDrawingPoint[]): {
  points: SceneDrawingPoint[];
  start: number;
} {
  const end = Math.min(points.length, MAX_DRAWING_PREVIEW_STROKE_POINTS);
  const start = Math.max(0, end - MAX_DRAWING_PREVIEW_POINTS);
  return {
    points: points.slice(start, end).map(({ x, y }) => ({
      x: previewCoordinate(x),
      y: previewCoordinate(y),
    })),
    start,
  };
}

/** A watcher's copy of someone else's live stroke, rebuilt from its tails. */
export interface PreviewStroke {
  /** The stroke index of each point, ascending; gaps are updates never received. */
  indices: number[];
  points: SceneDrawingPoint[];
}

/**
 * Applies one preview tail: points before `start` stand, and everything from
 * `start` on is replaced, which also covers a Polyline vertex being removed.
 */
export function applyPreviewStrokeTail(
  stroke: PreviewStroke,
  start: number,
  tail: readonly SceneDrawingPoint[],
): void {
  while ((stroke.indices.at(-1) ?? -1) >= start) {
    stroke.indices.pop();
    stroke.points.pop();
  }
  tail.forEach((point, offset) => {
    stroke.indices.push(start + offset);
    stroke.points.push({ ...point });
  });
}
