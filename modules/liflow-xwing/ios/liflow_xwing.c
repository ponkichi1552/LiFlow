#include "liflow_xwing.h"
#include <sodium.h>

_Static_assert(crypto_kem_xwing_CIPHERTEXTBYTES == 1120 &&
               crypto_kem_xwing_SHAREDSECRETBYTES == 32 &&
               LF_XWING_RESULT_BYTES == crypto_kem_xwing_CIPHERTEXTBYTES + crypto_kem_xwing_SHAREDSECRETBYTES,
               "The PDF upload wire format requires a 1120-byte ciphertext and 32-byte shared secret");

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
