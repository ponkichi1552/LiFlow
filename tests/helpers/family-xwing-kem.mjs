import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';

/** The portable implementation exposes the native module's key, encapsulation and decapsulation contract for synthetic fixtures. */
export const familyXWingKem = {
  async publicKey(seed) { return xwing.keygen(seed).publicKey; },
  async encapsulate(publicKey) {
    const { cipherText, sharedSecret } = xwing.encapsulate(publicKey);
    try { return new Uint8Array([...cipherText, ...sharedSecret]); } finally { sharedSecret.fill(0); }
  },
  async decapsulate(ciphertext, seed) { return xwing.decapsulate(ciphertext, seed); },
};
