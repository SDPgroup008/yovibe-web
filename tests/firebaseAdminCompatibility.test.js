/** @jest-environment node */
const { execFileSync } = require('node:child_process');

test('Firebase Admin initializes and validates input in the Node runtime', () => {
  // Jest 29 does not load the ESM jose dependency used by Firebase Admin 14.
  const program = `
    const assert = require('node:assert/strict');
    const { generateKeyPairSync } = require('node:crypto');
    const { cert, initializeApp, deleteApp } = require('firebase-admin/app');
    const { getAuth } = require('firebase-admin/auth');
    const { getMessaging } = require('firebase-admin/messaging');
    (async () => {
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const app = initializeApp({
        projectId: 'demo-yovibe-test',
        credential: cert({
          projectId: 'demo-yovibe-test',
          clientEmail: 'test@demo-yovibe-test.iam.gserviceaccount.com',
          privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        }),
      });
      try {
        await assert.rejects(async () => getMessaging(app).sendEachForMulticast({ tokens: [] }));
        await assert.rejects(async () => getAuth(app).verifyIdToken('invalid'));
      } finally {
        await deleteApp(app);
      }
      process.stdout.write('ok');
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `;
  expect(execFileSync(process.execPath, ['-e', program], { encoding: 'utf8', timeout: 15000 })).toBe('ok');
});
