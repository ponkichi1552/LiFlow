#include <jni.h>
#include "liflow_xwing.h"
#include <sodium/core.h>
#include <sodium/crypto_kem_xwing.h>
#include <sodium/utils.h>

_Static_assert(crypto_kem_xwing_PUBLICKEYBYTES == 1216 &&
               crypto_kem_xwing_CIPHERTEXTBYTES == 1120 &&
               crypto_kem_xwing_SHAREDSECRETBYTES == 32,
               "Unexpected X-Wing wire format");

static void throw_error(JNIEnv *env, const char *exception_type, const char *message)
{
    jclass type = (*env)->FindClass(env, exception_type);
    if (type != NULL) {
        (*env)->ThrowNew(env, type, message);
    }
}

JNIEXPORT jbyteArray JNICALL
Java_expo_modules_liflowxwing_XWingBridge_encapsulate(JNIEnv *env, jobject self, jbyteArray public_key)
{
    (void) self;
    unsigned char recipient[crypto_kem_xwing_PUBLICKEYBYTES];
    unsigned char output[crypto_kem_xwing_CIPHERTEXTBYTES + crypto_kem_xwing_SHAREDSECRETBYTES];
    jbyteArray result;

    if (public_key == NULL || (*env)->GetArrayLength(env, public_key) != (jsize) sizeof recipient) {
        throw_error(env, "java/lang/IllegalArgumentException", "Invalid X-Wing public key");
        return NULL;
    }
    (*env)->GetByteArrayRegion(env, public_key, 0, sizeof recipient, (jbyte *) recipient);
    if ((*env)->ExceptionCheck(env)) {
        return NULL;
    }
    if (sodium_init() < 0 || crypto_kem_xwing_enc(output, output + crypto_kem_xwing_CIPHERTEXTBYTES, recipient) != 0) {
        sodium_memzero(output, sizeof output);
        throw_error(env, "java/lang/IllegalStateException", "X-Wing encapsulation failed");
        return NULL;
    }
    result = (*env)->NewByteArray(env, sizeof output);
    if (result != NULL) {
        (*env)->SetByteArrayRegion(env, result, 0, sizeof output, (const jbyte *) output);
    }
    sodium_memzero(output, sizeof output);
    return (*env)->ExceptionCheck(env) ? NULL : result;
}

static int read_bytes(JNIEnv *env, jbyteArray source, uint8_t *output, jsize length)
{
    if (source == NULL || (*env)->GetArrayLength(env, source) != length) {
        throw_error(env, "java/lang/IllegalArgumentException", "Invalid X-Wing input length");
        return 0;
    }
    (*env)->GetByteArrayRegion(env, source, 0, length, (jbyte *) output);
    return !(*env)->ExceptionCheck(env);
}

static jbyteArray take_result(JNIEnv *env, uint8_t *value, jsize length)
{
    if (value == NULL) {
        throw_error(env, "java/lang/IllegalStateException", "X-Wing recipient operation failed");
        return NULL;
    }
    jbyteArray result = (*env)->NewByteArray(env, length);
    if (result != NULL) {
        (*env)->SetByteArrayRegion(env, result, 0, length, (const jbyte *) value);
    }
    lf_xwing_free(value);
    return (*env)->ExceptionCheck(env) ? NULL : result;
}

JNIEXPORT jbyteArray JNICALL
Java_expo_modules_liflowxwing_XWingBridge_publicKey(JNIEnv *env, jobject self, jbyteArray seed)
{
    (void) self;
    uint8_t key[LF_XWING_SEED_BYTES];
    uint8_t *public_key = NULL;
    int success = read_bytes(env, seed, key, sizeof key);
    if (success) {
        public_key = lf_xwing_public_key(key, sizeof key);
    }
    sodium_memzero(key, sizeof key);
    return success ? take_result(env, public_key, LF_XWING_PUBLIC_KEY_BYTES) : NULL;
}

JNIEXPORT jbyteArray JNICALL
Java_expo_modules_liflowxwing_XWingBridge_decapsulate(JNIEnv *env, jobject self, jbyteArray ciphertext, jbyteArray seed)
{
    (void) self;
    uint8_t encrypted[LF_XWING_CIPHERTEXT_BYTES];
    if (!read_bytes(env, ciphertext, encrypted, sizeof encrypted)) {
        return NULL;
    }
    uint8_t key[LF_XWING_SEED_BYTES];
    uint8_t *secret = NULL;
    int success = read_bytes(env, seed, key, sizeof key);
    if (success) {
        secret = lf_xwing_decapsulate(encrypted, sizeof encrypted, key, sizeof key);
    }
    sodium_memzero(key, sizeof key);
    return success ? take_result(env, secret, LF_XWING_SHARED_SECRET_BYTES) : NULL;
}
