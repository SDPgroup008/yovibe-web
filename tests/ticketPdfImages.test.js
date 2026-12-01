jest.mock('../netlify/shared/r2', () => ({
  privateKeyFromReference: () => null,
  getObject: jest.fn(),
  getR2Config: () => ({ endpoint: 'https://r2.example', bucket: 'private-test', publicUrl: 'https://media.example' }),
}));

const QRCode = require('qrcode');
const { PNG } = require('pngjs');
const { renderTicketPng } = require('../netlify/shared/ticketPdfArtwork');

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
