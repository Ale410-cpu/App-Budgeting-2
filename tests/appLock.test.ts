import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppLock, parseAppLock, validateNewPassword, verifyAppLockPassword } from '../src/renderer/utils/appLock';

// Poche iterazioni: i test verificano la logica, non la lentezza di PBKDF2.
const FAST = 1_000;

test('la password giusta sblocca, quella sbagliata no', async () => {
  const lock = await createAppLock('password-segreta', FAST);
  assert.equal(await verifyAppLockPassword(lock, 'password-segreta'), true);
  assert.equal(await verifyAppLockPassword(lock, 'password-sbagliata'), false);
  assert.equal(await verifyAppLockPassword(lock, ''), false);
});

test('nel verificatore non compare la password', async () => {
  const lock = await createAppLock('password-segreta', FAST);
  assert.equal(JSON.stringify(lock).includes('password-segreta'), false);
});

test('sale nuovo a ogni password: stessa password, verificatori diversi', async () => {
  const a = await createAppLock('stessa-password', FAST);
  const b = await createAppLock('stessa-password', FAST);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.verifier, b.verifier);
});

test('la normalizzazione Unicode non cambia la password', async () => {
  const lock = await createAppLock('caffè-caffè', FAST);
  assert.equal(await verifyAppLockPassword(lock, 'caffè-caffè'), true);
});

test('il blocco sopravvive al giro nel file JSON', async () => {
  const lock = await createAppLock('password-segreta', FAST);
  const fromFile = parseAppLock(JSON.parse(JSON.stringify({ appLock: lock })).appLock);
  assert.ok(fromFile);
  assert.equal(await verifyAppLockPassword(fromFile, 'password-segreta'), true);
});

test('un campo appLock mancante o rovinato vale "nessun blocco"', async () => {
  const lock = await createAppLock('password-segreta', FAST);
  assert.equal(parseAppLock(undefined), null);
  assert.equal(parseAppLock(null), null);
  assert.equal(parseAppLock('appLock'), null);
  assert.equal(parseAppLock([]), null);
  assert.equal(parseAppLock({ ...lock, kdf: 'altro' }), null);
  assert.equal(parseAppLock({ ...lock, verifier: 'non-base64!!' }), null);
  assert.equal(parseAppLock({ ...lock, verifier: btoa('corto') }), null);
  assert.equal(parseAppLock({ ...lock, iterations: 0 }), null);
  assert.equal(parseAppLock({ ...lock, iterations: 'tante' }), null);
});

test('regole per una nuova password', () => {
  assert.match(validateNewPassword('corta', 'corta') ?? '', /almeno 8/);
  assert.match(validateNewPassword('lunga-abbastanza', 'diversa-davvero') ?? '', /non coincidono/);
  assert.equal(validateNewPassword('lunga-abbastanza', 'lunga-abbastanza'), null);
});
