#ifndef LIFLOW_XWING_H
#define LIFLOW_XWING_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum { LF_XWING_RESULT_BYTES = 1152 };

/* Returns ciphertext followed by shared secret. Release with lf_xwing_free(). */
uint8_t *lf_xwing_encapsulate(const uint8_t *public_key, size_t public_key_length);
void lf_xwing_free(void *result);

#ifdef __cplusplus
}
#endif

#endif
