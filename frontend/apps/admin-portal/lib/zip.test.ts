import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { crc32, zipFiles } from './zip';

describe('zipFiles', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('writes a zip that a real unzipper opens, repeated names kept apart', async () => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    const blob = zipFiles([
      { bytes: bytes('first'), name: 'Room 101.jpg' },
      { bytes: bytes('second'), name: 'Room 101.jpg' },
      { bytes: bytes('third'), name: 'Café.jpg' },
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'zip-'));
    const file = join(dir, 'qr.zip');
    writeFileSync(file, Buffer.from(await blob.arrayBuffer()));

    // bsdtar (Windows' own tar) reads zips; GNU tar does not.
    const tar = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'bsdtar';
    execFileSync(tar, ['-xf', file, '-C', dir]);
    expect(readFileSync(join(dir, 'Room 101.jpg'), 'utf8')).toBe('first');
    expect(readFileSync(join(dir, 'Room 101 (2).jpg'), 'utf8')).toBe('second');
    expect(readFileSync(join(dir, 'Café.jpg'), 'utf8')).toBe('third');
  });
});
