#ifndef VEGA_NATIVE_H
#define VEGA_NATIVE_H
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
    VEGA_NATIVE_ES256 = 1,
    VEGA_NATIVE_ML_DSA_44 = 2,
    VEGA_NATIVE_FALCON_512 = 3,
    VEGA_NATIVE_WINTERNITZ = 4
};
enum {
    VEGA_NATIVE_OK = 0,
    VEGA_NATIVE_INVALID_ARGUMENT = 1,
    VEGA_NATIVE_RANDOM_FAILED = 2,
    VEGA_NATIVE_INTERNAL_ERROR = 3
};

/* Caller owns this buffer. Exact byte lengths are set only on success.
 * No allocation, JSON, strings, callbacks or secret ownership crosses this ABI.
 * Concurrent calls must use distinct, exclusively owned buffers.
 */
typedef struct VegaNativeKeypair {
    uint32_t public_key_len;
    uint32_t secret_key_len;
    uint32_t parameter_len;
    uint8_t public_key[1312];
    uint8_t secret_key[2560];
    uint8_t parameter[18];
} VegaNativeKeypair;

/* out must be nonnull, aligned and writable for sizeof(VegaNativeKeypair).
 * Wipes all output on failure. Uses only the operating system CSPRNG.
 * Release panics abort the process; Rust exceptions never unwind into C/Swift.
 */
uint32_t vega_native_generate(uint32_t algorithm, VegaNativeKeypair *out);
/* Wipes the whole struct, including padding. Null is accepted. Call on every exit. */
void vega_native_keypair_clear(VegaNativeKeypair *out);

#ifdef __cplusplus
}
#endif
#endif
