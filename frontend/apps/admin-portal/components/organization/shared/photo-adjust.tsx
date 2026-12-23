'use client';

import { Button } from '@aahar/ui';
import { Move, ZoomIn } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Modal } from '@/components/ui-controls';
import { clampOffset, coverScale, cropRect, type Point, type Size } from '@/lib/photo-crop';

/** How big the saved photo is, by the frame's shape: a square thumbnail, a 2:1 phone cover. */
const OUTPUT_WIDTH = 1200;
const KEY_STEP = 10;

/**
 * Places a restaurant photo in its frame (the user, 2026-12-23): drag it, zoom it, and the part in
 * the frame is saved as a JPEG. `aspect` is width ÷ height (1 thumbnail, 2 cover).
 */
export function PhotoAdjust({
  aspect,
  name,
  onCancel,
  onDone,
  src,
  title,
}: Readonly<{
  aspect: number;
  name: string;
  onCancel: () => void;
  onDone: (file: File) => void;
  src: string;
  title: string;
}>) {
  const frameRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ from: Point; start: Point } | null>(null);
  const [photo, setPhoto] = useState<Size | null>(null);
  const [frame, setFrame] = useState<Size | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });
  const [error, setError] = useState('');
  const scale = photo && frame ? coverScale(photo, frame, zoom) : 0;

  // The frame's size once on screen; the photo starts centred.
  useEffect(() => {
    if (!photo || !frameRef.current) return;
    const width = frameRef.current.clientWidth;
    const size = { height: width / aspect, width };
    const start = coverScale(photo, size, 1);

    setFrame(size);
    setOffset({
      x: (size.width - photo.width * start) / 2,
      y: (size.height - photo.height * start) / 2,
    });
  }, [aspect, photo]);

  const move = (next: Point) => {
    if (photo && frame) setOffset(clampOffset(next, photo, frame, scale));
  };

  const zoomTo = (next: number) => {
    if (!photo || !frame) return;
    const nextScale = coverScale(photo, frame, next);
    const ratio = nextScale / scale;
    // Zoom about the frame's centre, so what is in the middle stays there.
    const centre = { x: frame.width / 2, y: frame.height / 2 };

    setZoom(next);
    setOffset(
      clampOffset(
        {
          x: centre.x - (centre.x - offset.x) * ratio,
          y: centre.y - (centre.y - offset.y) * ratio,
        },
        photo,
        frame,
        nextScale,
      ),
    );
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { from: { x: event.clientX, y: event.clientY }, start: offset };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    move({
      x: drag.current.start.x + event.clientX - drag.current.from.x,
      y: drag.current.start.y + event.clientY - drag.current.from.y,
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const by: Record<string, Point> = {
      ArrowDown: { x: 0, y: -KEY_STEP },
      ArrowLeft: { x: KEY_STEP, y: 0 },
      ArrowRight: { x: -KEY_STEP, y: 0 },
      ArrowUp: { x: 0, y: KEY_STEP },
    };
    const step = by[event.key];

    if (!step) return;
    event.preventDefault();
    move({ x: offset.x + step.x, y: offset.y + step.y });
  };

  const save = () => {
    const image = imageRef.current;

    if (!image || !photo || !frame) return;
    const crop = cropRect(offset, frame, scale);
    const canvas = document.createElement('canvas');

    canvas.width = aspect === 1 ? OUTPUT_WIDTH / 2 : OUTPUT_WIDTH;
    canvas.height = Math.round(canvas.width / aspect);
    canvas
      .getContext('2d')
      ?.drawImage(
        image,
        crop.x,
        crop.y,
        crop.width,
        crop.height,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            setError('This photo could not be saved. Choose it again.');
            return;
          }
          onDone(
            new File([blob], `${name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`, {
              type: 'image/jpeg',
            }),
          );
        },
        'image/jpeg',
        0.9,
      );
    } catch {
      // A photo from another site the browser will not let a page read back.
      setError('This photo cannot be adjusted here. Choose the file again to adjust it.');
    }
  };

  return (
    <Modal
      description="Drag the photo to place it, and zoom with the slider. What is inside the frame is saved."
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={!frame} onClick={save} type="button">
            Use photo
          </Button>
        </div>
      }
      onClose={onCancel}
      open
      title={title}
    >
      <div className="space-y-4">
        <div
          aria-label="Photo position: drag, or use the arrow keys"
          className="relative w-full cursor-grab touch-none overflow-hidden rounded-md bg-ds-subtle outline-hidden select-none focus-visible:ring-2 focus-visible:ring-ds-primary active:cursor-grabbing"
          onKeyDown={onKeyDown}
          onPointerCancel={() => (drag.current = null)}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          ref={frameRef}
          role="application"
          style={{ aspectRatio: String(aspect) }}
          tabIndex={0}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a local photo being placed, not a page image */}
          <img
            alt=""
            className="absolute top-0 left-0 max-w-none"
            crossOrigin="anonymous"
            draggable={false}
            onError={() => setError('This photo could not be opened.')}
            onLoad={(event) =>
              setPhoto({
                height: event.currentTarget.naturalHeight,
                width: event.currentTarget.naturalWidth,
              })
            }
            ref={imageRef}
            src={src}
            style={
              photo && frame
                ? {
                    transform: `translate(${offset.x}px, ${offset.y}px)`,
                    width: photo.width * scale,
                  }
                : { visibility: 'hidden' }
            }
          />
          <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded bg-black/55 px-2 py-1 text-xs text-white">
            <Move aria-hidden="true" className="h-3.5 w-3.5" /> Drag to place
          </span>
        </div>
        <label className="flex items-center gap-3 text-sm font-semibold text-ds-text">
          <ZoomIn aria-hidden="true" className="h-4 w-4 text-ds-muted" />
          Zoom
          <input
            className="flex-1 accent-ds-primary"
            disabled={!frame}
            max={3}
            min={1}
            onChange={(event) => zoomTo(Number(event.target.value))}
            step={0.01}
            type="range"
            value={zoom}
          />
        </label>
        {error ? (
          <p className="text-sm font-semibold text-ds-status-bad-fg" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
