jest.mock('../netlify/shared/r2', () => ({
  privateKeyFromReference: () => null,
  getObject: jest.fn(),
  getR2Config: () => ({ endpoint: 'https://r2.example', bucket: 'private-test', publicUrl: 'https://media.example' }),
}));

const QRCode = require('qrcode');
const { PNG } = require('pngjs');
const { renderTicketPng } = require('../netlify/shared/ticketPdfArtwork');
const { getObject } = require('../netlify/shared/r2');
const sharp = require('sharp');

test('signed private QR and poster data are drawn into the ticket', async () => {
  const qr = await QRCode.toDataURL('https://example.com/ticket', { width: 200 });
  const qrBytes = Buffer.from(qr.split(',')[1], 'base64');
  global.fetch = jest.fn().mockResolvedValue(new Response(qrBytes, { headers: { 'content-type': 'image/png' } }));
  const poster = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < poster.data.length; i += 4) { poster.data[i] = 255; poster.data[i + 3] = 255; }
  const posterUrl = `data:image/png;base64,${PNG.sync.write(poster).toString('base64')}`;
  const result = await renderTicketPng({
    eventName: 'Event', ticketType: 'Regular', ticketRef: 'TEST',
    qrCodeDataUrl: 'https://r2.example/private-test/qr/test.png?X-Amz-Signature=test', posterUrl,
  });
  const image = PNG.sync.read(result.bytes);
  const top = (20 * image.width + 20) * 4;
  expect(image.data[top]).toBeGreaterThan(240);
  expect(image.data[top + 1]).toBeLessThan(15);
  expect(global.fetch).toHaveBeenCalledTimes(1);
  let black = 0; let white = 0;
  for (let y = 650; y < 830; y++) for (let x = 210; x < 390; x++) {
    const i = (y * image.width + x) * 4;
    if (image.data[i] < 20 && image.data[i + 1] < 20 && image.data[i + 2] < 20) black++;
    if (image.data[i] > 240 && image.data[i + 1] > 240 && image.data[i + 2] > 240) white++;
  }
  expect(black).toBeGreaterThan(100);
  expect(white).toBeGreaterThan(100);
});

test('fails instead of generating a ticket with an unavailable QR', async () => {
  await expect(renderTicketPng({ qrCodeDataUrl: 'https://untrusted.example/qr.png' })).rejects.toThrow('Ticket QR image is unavailable');
});

test('loads the event poster from the configured public R2 bucket', async () => {
  const poster = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < poster.data.length; i += 4) { poster.data[i] = 255; poster.data[i + 3] = 255; }
  const bytes = PNG.sync.write(poster);
  getObject.mockResolvedValueOnce({ ContentLength: bytes.length, ContentType: 'image/png', Body: { transformToByteArray: async () => bytes } });
  const qrCodeDataUrl = await QRCode.toDataURL('https://example.com/ticket');
  const result = await renderTicketPng({ qrCodeDataUrl, posterUrl: 'https://media.example/events/poster.png', ticketDesign: { orientation: 'landscape' } });
  const image = PNG.sync.read(result.bytes);
  const pixel = (20 * image.width + 800) * 4;
  expect(image.data[pixel]).toBeGreaterThan(240);
  expect(image.data[pixel + 1]).toBeLessThan(15);
  expect(getObject).toHaveBeenCalledWith('public', 'events/poster.png', expect.any(Object));
});

test.each(['portrait', 'landscape'])('renders WebP event poster in default %s artwork', async (orientation) => {
  const poster = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ff0000' } }).webp().toBuffer();
  getObject.mockResolvedValueOnce({ ContentLength: poster.length, ContentType: 'image/webp', Body: { transformToByteArray: async () => poster } });
  const qrCodeDataUrl = await QRCode.toDataURL('https://example.com/ticket');
  const result = await renderTicketPng({ qrCodeDataUrl, posterUrl: 'https://media.example/events/poster.webp', ticketDesign: { orientation } });
  const image = PNG.sync.read(result.bytes);
  const pixel = (20 * image.width + (orientation === 'portrait' ? 20 : 800)) * 4;
  expect(image.data[pixel]).toBeGreaterThan(230);
  expect(image.data[pixel + 1]).toBeLessThan(30);
  expect(image.data[pixel + 2]).toBeLessThan(30);
});

test.each([
  ['portrait', 600, 900, 20, 20],
  ['landscape', 900, 500, 800, 20],
  ['landscape', 720, 400, 650, 20],
])('default %s ticket %ix%i shows its poster and QR', async (orientation, width, height, posterX, posterY) => {
  const qrCodeDataUrl = await QRCode.toDataURL('https://example.com/ticket', { width: 200 });
  const poster = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < poster.data.length; i += 4) { poster.data[i] = 255; poster.data[i + 3] = 255; }
  const posterUrl = `data:image/png;base64,${PNG.sync.write(poster).toString('base64')}`;
  const { bytes } = await renderTicketPng({ eventName: 'Event', qrCodeDataUrl, posterUrl, ticketDesign: { orientation, dimensions: { width, height } } });
  const image = PNG.sync.read(bytes);
  const p = (posterY * width + posterX) * 4;
  expect(image.data[p]).toBeGreaterThan(240);
  expect(image.data[p + 1]).toBeLessThan(15);
  let black = 0; let white = 0;
  const minY = orientation === 'landscape' ? 270 : 630;
  const maxX = orientation === 'landscape' ? Math.floor(width * 0.55) : width;
  for (let y = minY; y < height - 40; y++) for (let x = 30; x < maxX; x++) {
    const i = (y * width + x) * 4;
    if (image.data[i] < 20 && image.data[i + 1] < 20 && image.data[i + 2] < 20) black++;
    if (image.data[i] > 240 && image.data[i + 1] > 240 && image.data[i + 2] > 240) white++;
  }
  expect(black).toBeGreaterThan(100);
  expect(white).toBeGreaterThan(100);
});
