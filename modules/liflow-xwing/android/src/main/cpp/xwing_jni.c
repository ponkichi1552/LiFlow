#include <jni.h>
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
