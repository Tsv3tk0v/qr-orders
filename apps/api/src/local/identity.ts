import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';

/**
 * Кой е този сървър (реш. 25). Идентификаторът е отпечатък на публичния ключ, а отговорът на таблета е
 * подписан върху негово случайно число. Така таблетът познава сървъра си и при нов адрес от DHCP
 * и не дава достъпа си на друго устройство, което само твърди, че е сървърът.
 */
export interface Identity { id: string; publicKey: string; prove(nonce: string): string }

export function newIdentityKey(): string {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
}

export const idOf = (spkiBase64: string) =>
  createHash('sha256').update(Buffer.from(spkiBase64, 'base64')).digest('hex').slice(0, 32);

const message = (id: string, nonce: string) => Buffer.from(`qr-orders|${id}|${nonce}`);

export function identityFrom(privatePem: string): Identity {
  const key: KeyObject = createPrivateKey(privatePem);
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
  const id = idOf(publicKey);
  return { id, publicKey, prove: (nonce) => sign('sha256', message(id, nonce), key).toString('base64') };
}

/** Същата проверка прави и таблетът (Discovery.kt). */
export function verifyProof(id: string, publicKey: string, nonce: string, proof: string): boolean {
  if (idOf(publicKey) !== id) return false;
  return verify('sha256', message(id, nonce),
    createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }), Buffer.from(proof, 'base64'));
}
