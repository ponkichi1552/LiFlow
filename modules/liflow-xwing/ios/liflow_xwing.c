#include "liflow_xwing.h"
#include <sodium/core.h>
#include <sodium/crypto_kem_xwing.h>
#include <sodium/utils.h>

_Static_assert(LF_XWING_SEED_BYTES == crypto_kem_xwing_SEEDBYTES &&
               LF_XWING_SEED_BYTES == crypto_kem_xwing_SECRETKEYBYTES &&
               LF_XWING_PUBLIC_KEY_BYTES == crypto_kem_xwing_PUBLICKEYBYTES &&
               LF_XWING_CIPHERTEXT_BYTES == crypto_kem_xwing_CIPHERTEXTBYTES &&
               LF_XWING_SHARED_SECRET_BYTES == crypto_kem_xwing_SHAREDSECRETBYTES,
               "Unexpected X-Wing wire format");

uint8_t *lf_xwing_public_key(const uint8_t *seed, size_t seed_length) {
  if (seed == NULL || seed_length != LF_XWING_SEED_BYTES || sodium_init() < 0) {
    return NULL;
  }
  uint8_t *public_key = sodium_malloc(LF_XWING_PUBLIC_KEY_BYTES);
  if (public_key == NULL) {
    return NULL;
  }
  uint8_t secret_key[crypto_kem_xwing_SECRETKEYBYTES];
  int status = crypto_kem_xwing_seed_keypair(public_key, secret_key, seed);
  sodium_memzero(secret_key, sizeof secret_key);
  if (status != 0) {
    sodium_free(public_key);
    return NULL;
  }
  return public_key;
}

uint8_t *lf_xwing_decapsulate(const uint8_t *ciphertext, size_t ciphertext_length,
                              const uint8_t *seed, size_t seed_length) {
  if (ciphertext == NULL || ciphertext_length != LF_XWING_CIPHERTEXT_BYTES ||
      seed == NULL || seed_length != LF_XWING_SEED_BYTES || sodium_init() < 0) {
    return NULL;
  }
  uint8_t *secret = sodium_malloc(LF_XWING_SHARED_SECRET_BYTES);
  if (secret == NULL) {
    return NULL;
  }
  /* X-Wing's serialized decapsulation key is the original 32-byte seed. */
  if (crypto_kem_xwing_dec(secret, ciphertext, seed) != 0) {
    sodium_free(secret);
    return NULL;
  }
  return secret;
}

uint8_t *lf_xwing_encapsulate(const uint8_t *public_key, size_t public_key_length) {
  if (public_key == NULL || public_key_length != crypto_kem_xwing_PUBLICKEYBYTES || sodium_init() < 0) {
    return NULL;
  }

  uint8_t *result = sodium_malloc(LF_XWING_RESULT_BYTES);
  if (result == NULL) {
    return NULL;
  }
  if (crypto_kem_xwing_enc(result, result + crypto_kem_xwing_CIPHERTEXTBYTES, public_key) != 0) {
    sodium_free(result);
    return NULL;
  }
  return result;
}

void lf_xwing_free(void *result) {
  /* sodium_free wipes allocations from sodium_malloc before releasing them. */
  sodium_free(result);
}
