import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptWithKey,
  decryptWithPassword,
  deriveEncryptionKey,
  encryptPayload,
  envelopeMatchesKey,
  isEncryptedEnvelope,
  validateNewPassword,
  WrongPasswordError,
} from '../src/renderer/utils/dataEncryption';

// Poche iterazioni: i test devono restare veloci (l'app ne usa 600.000).
const FAST = 1000;
const payload = { schemaVersion: 1, transactions: [{ id: 't1', amount: -12.5, merchant: 'Caffè ☕' }] };

test('andata e ritorno: i dati decifrati sono identici', async () => {
  const key = await deriveEncryptionKey('una password lunga', undefined, FAST);
  const envelope = await encryptPayload(payload, key);
  assert.ok(isEncryptedEnvelope(envelope));
  assert.ok(!envelope.data.includes('Caff'));
  assert.deepEqual(await decryptWithKey(envelope, key), payload);
  const again = await decryptWithPassword(envelope, 'una password lunga');
  assert.deepEqual(again.payload, payload);
  assert.equal(again.encryptionKey.salt, key.salt);
});

test('ogni salvataggio usa un IV nuovo, ma lo stesso sale', async () => {
  const key = await deriveEncryptionKey('una password lunga', undefined, FAST);
  const a = await encryptPayload(payload, key);
  const b = await encryptPayload(payload, key);
  assert.notEqual(a.cipher.iv, b.cipher.iv);
  assert.notEqual(a.data, b.data);
  assert.equal(a.kdf.salt, b.kdf.salt);
  assert.ok(envelopeMatchesKey(a, key));
});

test('password sbagliata: errore dedicato, nessun dato', async () => {
  const key = await deriveEncryptionKey('una password lunga', undefined, FAST);
  const envelope = await encryptPayload(payload, key);
  await assert.rejects(decryptWithPassword(envelope, 'password diversa'), WrongPasswordError);
});

test('file manomesso: la decifratura fallisce invece di restituire dati alterati', async () => {
  const key = await deriveEncryptionKey('una password lunga', undefined, FAST);
  const envelope = await encryptPayload(payload, key);
  const bytes = Buffer.from(envelope.data, 'base64');
  bytes[0] ^= 0xff;
  await assert.rejects(decryptWithKey({ ...envelope, data: bytes.toString('base64') }, key), WrongPasswordError);
  await assert.rejects(decryptWithKey({ ...envelope, version: 1, format: 'budget-app-encrypted', cipher: { name: 'AES-GCM', iv: Buffer.alloc(12).toString('base64') } }, key), WrongPasswordError);
});

test('una chiave con un altro sale non corrisponde alla busta', async () => {
  const key = await deriveEncryptionKey('una password lunga', undefined, FAST);
  const other = await deriveEncryptionKey('una password lunga', undefined, FAST);
  const envelope = await encryptPayload(payload, key);
  assert.ok(!envelopeMatchesKey(envelope, other));
  assert.ok(!envelopeMatchesKey(envelope, null));
});

test('riconoscimento della busta', () => {
  assert.ok(!isEncryptedEnvelope(payload));
  assert.ok(!isEncryptedEnvelope(null));
  assert.ok(!isEncryptedEnvelope({ format: 'budget-app-encrypted' }));
});

test('regole della nuova password', () => {
  assert.match(validateNewPassword('corta', 'corta') ?? '', /almeno 8/);
  assert.match(validateNewPassword('abbastanza lunga', 'diversa lunga') ?? '', /non coincidono/);
  assert.equal(validateNewPassword('abbastanza lunga', 'abbastanza lunga'), null);
});
