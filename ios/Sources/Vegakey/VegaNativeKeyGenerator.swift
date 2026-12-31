import Foundation
import VegakeyNative

/// Used only by the explicitly opted-in software signer. Rust and Swift execute
/// in the host process; this is never a Secure Enclave generation/import path.
enum VegaNativeKeyGenerator {
    static func generate(_ algorithm: VegaSigningAlgorithm) throws
        -> (publicKey: Data, secretKey: Data, parameter: Data?) {
        let identifier: UInt32
        let secretSize: Int
        switch algorithm {
        case .es256: identifier = UInt32(VEGA_NATIVE_ES256); secretSize = 32
        case .mlDsa44: identifier = UInt32(VEGA_NATIVE_ML_DSA_44); secretSize = 2560
        case .falcon512: identifier = UInt32(VEGA_NATIVE_FALCON_512); secretSize = 1281
        case .winternitz: identifier = UInt32(VEGA_NATIVE_WINTERNITZ); secretSize = 828
        }
        // Allocate in place so C owns one stable writable buffer across generation
        // and clearing. Returned Data deliberately belongs to the software signer.
        let pair = UnsafeMutablePointer<VegaNativeKeypair>.allocate(capacity: 1)
        defer { vega_native_keypair_clear(pair); pair.deallocate() }
        guard vega_native_generate(identifier, pair) == UInt32(VEGA_NATIVE_OK) else {
            throw VegaSigningError.runtimeUnavailable
        }
        let publicSize = Int(pair.pointee.public_key_len)
        let nativeSecretSize = Int(pair.pointee.secret_key_len)
        let parameterSize = Int(pair.pointee.parameter_len)
        guard publicSize == algorithm.publicKeySize, nativeSecretSize == secretSize,
              parameterSize == (algorithm == .winternitz ? 18 : 0) else {
            throw VegaSigningError.runtimeUnavailable
        }
        let publicKey = withUnsafeBytes(of: &pair.pointee.public_key) { Data($0.prefix(publicSize)) }
        let secretKey = withUnsafeBytes(of: &pair.pointee.secret_key) { Data($0.prefix(secretSize)) }
        let parameter = parameterSize == 0 ? nil : withUnsafeBytes(of: &pair.pointee.parameter) {
            Data($0.prefix(parameterSize))
        }
        return (publicKey, secretKey, parameter)
    }
}
