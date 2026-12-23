import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import { clampOffset, coverScale, cropRect } from './photo-crop';

// A 2:1 cover frame, 400×200, over a 1000×1000 photo.
const frame = { height: 200, width: 400 };
const photo = { height: 1000, width: 1000 };

test('the photo always fills the frame: scaled to its wider need, zoom on top', () => {
  assert.equal(coverScale(photo, frame, 1), 0.4);
  assert.equal(coverScale(photo, frame, 2), 0.8);
  // A wide photo in a square frame scales by its height.
  assert.equal(coverScale({ height: 500, width: 2000 }, { height: 100, width: 100 }, 1), 0.2);
});

test('dragging stops where an edge of the photo would show inside the frame', () => {
  const scale = coverScale(photo, frame, 1); // 400×400 on screen
  assert.deepEqual(clampOffset({ x: 50, y: 50 }, photo, frame, scale), { x: 0, y: 0 });
  assert.deepEqual(clampOffset({ x: -10, y: -500 }, photo, frame, scale), { x: 0, y: -200 });
  assert.deepEqual(clampOffset({ x: -10, y: -90 }, photo, frame, scale), { x: 0, y: -90 });
});

test('the saved part of the photo is what the frame shows, in the photo’s own pixels', () => {
  const scale = coverScale(photo, frame, 2); // 800×800 on screen
  assert.deepEqual(cropRect({ x: -200, y: -300 }, frame, scale), {
    height: 250,
    width: 500,
    x: 250,
    y: 375,
  });
});
