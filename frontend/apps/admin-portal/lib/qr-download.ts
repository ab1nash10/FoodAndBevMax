import QRCode from 'qrcode';
import { zipFiles } from '@/lib/zip';

/** One QR to download: what it opens, and the name printed under it (also its file name). */
export interface QrCodeFile {
  subtitle?: string;
  title: string;
  url: string;
}

const WIDTH = 720;
const QR = 640;

/** A QR as a JPEG card: white, the code, its name (and a smaller line) under it. */
async function qrJpeg({ subtitle, title, url }: QrCodeFile): Promise<Uint8Array> {
  const code = document.createElement('canvas');
  await QRCode.toCanvas(code, url, { errorCorrectionLevel: 'H', margin: 2, width: QR });

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = QR + (subtitle ? 150 : 110);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(code, (WIDTH - QR) / 2, 20, QR, QR);
  context.fillStyle = '#111';
  context.textAlign = 'center';
  context.font = 'bold 34px Arial, sans-serif';
  context.fillText(title, WIDTH / 2, QR + 70, WIDTH - 40);
  if (subtitle) {
    context.fillStyle = '#555';
    context.font = '24px Arial, sans-serif';
    context.fillText(subtitle, WIDTH / 2, QR + 112, WIDTH - 40);
  }

  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
  if (!blob) throw new Error('The QR picture could not be made.');
  return new Uint8Array(await blob.arrayBuffer());
}

/** File-name-safe: characters Windows refuses become "-". */
const fileName = (title: string) => `${title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'QR'}.jpg`;

/** Every QR as a JPEG in one .zip, saved to the user's downloads. */
export async function downloadQrZip(zipName: string, codes: QrCodeFile[]) {
  const files = [];
  for (const code of codes) files.push({ bytes: await qrJpeg(code), name: fileName(code.title) });

  const href = URL.createObjectURL(zipFiles(files));
  const link = document.createElement('a');
  link.href = href;
  link.download = `${zipName}.zip`;
  link.click();
  URL.revokeObjectURL(href);
}
