#ifndef LIFLOW_XWING_H
#define LIFLOW_XWING_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
  LF_XWING_SEED_BYTES = 32,
  LF_XWING_PUBLIC_KEY_BYTES = 1216,
  LF_XWING_CIPHERTEXT_BYTES = 1120,
  LF_XWING_SHARED_SECRET_BYTES = 32,
  LF_XWING_RESULT_BYTES = LF_XWING_CIPHERTEXT_BYTES + LF_XWING_SHARED_SECRET_BYTES
};

/* Each function returns NULL on failure. Release successful results with lf_xwing_free(). */
uint8_t *lf_xwing_public_key(const uint8_t *seed, size_t seed_length);
uint8_t *lf_xwing_decapsulate(const uint8_t *ciphertext, size_t ciphertext_length,
                              const uint8_t *seed, size_t seed_length);
/* The encapsulation result contains the ciphertext followed by the shared secret. */
uint8_t *lf_xwing_encapsulate(const uint8_t *public_key, size_t public_key_length);
void lf_xwing_free(void *result);

#ifdef __cplusplus
}
#endif

#endif
