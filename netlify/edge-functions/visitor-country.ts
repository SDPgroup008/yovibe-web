// Return approximate location only; never expose or persist the visitor's IP.
export default async (_request: Request, context: { geo?: { country?: { code?: string }; city?: string } }) => {
  const code = String(context.geo?.country?.code || '').trim().toUpperCase();
  const countryCode = /^[A-Z]{2}$/.test(code) ? code : null;
  const city = typeof context.geo?.city === 'string' ? context.geo.city.trim().replace(/\s+/g, ' ').slice(0, 100) : '';
  return new Response(JSON.stringify({ countryCode, city: countryCode && city && !/[\u0000-\u001f\u007f]/.test(city) ? city : null }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Vary': 'Cookie',
    },
  });
};
