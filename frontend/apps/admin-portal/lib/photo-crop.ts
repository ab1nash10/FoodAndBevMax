/**
 * Placing a photo in a fixed frame (restaurant thumbnail and cover, 2026-12-23): it always fills
 * the frame, the user drags it and zooms, and the part in the frame is what gets saved.
 * `offset` is where the photo's top-left corner sits in the frame, in screen pixels (≤ 0).
 */
export interface Size {
  height: number;
  width: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Screen pixels per photo pixel: just enough to fill the frame, times the zoom (1 or more). */
export function coverScale(photo: Size, frame: Size, zoom: number): number {
  return Math.max(frame.width / photo.width, frame.height / photo.height) * zoom;
}

/** The offset kept so no edge of the photo shows inside the frame. */
export function clampOffset(offset: Point, photo: Size, frame: Size, scale: number): Point {
  const clamp = (value: number, min: number) => Math.min(0, Math.max(min, value));

  return {
    x: clamp(offset.x, frame.width - photo.width * scale),
    y: clamp(offset.y, frame.height - photo.height * scale),
  };
}

/** The part of the photo the frame shows, in the photo's own pixels. */
export function cropRect(offset: Point, frame: Size, scale: number): Point & Size {
  return {
    height: frame.height / scale,
    width: frame.width / scale,
    x: -offset.x / scale,
    y: -offset.y / scale,
  };
}
