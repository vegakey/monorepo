import CryptoKit
import Foundation
import LocalAuthentication
import Security

public enum VegaSecureEnclaveSigningError: Error, Equatable {
    case unavailable
    case unsupportedAlgorithm
}

private struct EnclaveCredentialRecord: Codable {
    let format: String
    let version: Int
    let credential: VegaSigningCredential
    let opaqueKeyRepresentation: Data
}

/// Signs ES256 assertions with private keys generated and used by Secure Enclave.
/// Private key bytes never enter the SDK or its host application's process. Only
/// the enclave's opaque, device-bound key representation and public metadata are
/// persisted through the store. There is no key import or software fallback.
///
/// This provider supports the SDK's ES256 algorithm. Its current ML-DSA-44,
/// Falcon-512, and Winternitz algorithms are explicitly unsupported. Newer Apple
/// ML-DSA-65/87 APIs use different protocol parameters and are not substitutes.
///
/// Every process must use the same underlying store and lock configuration. Lost
/// Keychain records or lock files, device replacement, and unavailable enclave keys
/// require recovery/revocation and new enrollment; records are never recreated or
/// migrated automatically. Capability availability does not guarantee authorization.
/// Version-8 UUID handles reserve a separate record namespace from the software
/// provider's version-4 handles, so a software credential is rejected before reading
/// a record that could contain software private key bytes.
public final class VegaSecureEnclaveSigner: VegaSigningProvider, @unchecked Sendable {
    public static let supportedAlgorithms: Set<VegaSigningAlgorithm> = [.es256]
    public var supportedAlgorithms: Set<VegaSigningAlgorithm> { Self.supportedAlgorithms }
    public var privateKeyProtection: VegaPrivateKeyProtection { .secureEnclave }
    public static var isAvailable: Bool { SecureEnclave.isAvailable }

    private static let format = "org.vegakey.secure-enclave-p256"
    private let store: any VegaSigningStore
    private let backend: any VegaEnclaveSigningBackend
    private let queue = DispatchQueue(label: "org.vegakey.secure-enclave-signing", qos: .userInitiated)

    public convenience init(store: any VegaSigningStore) throws {
        try self.init(store: store, backend: HardwareEnclaveSigningBackend())
    }

    public convenience init(keychainService: String) throws {
        guard Self.isAvailable else { throw VegaSecureEnclaveSigningError.unavailable }
        try self.init(store: VegaKeychainSigningStore(service: keychainService))
    }

    // Only tests may replace the hardware backend. Public APIs fail closed.
    init(store: any VegaSigningStore, backend: any VegaEnclaveSigningBackend) throws {
        guard backend.isAvailable else { throw VegaSecureEnclaveSigningError.unavailable }
        self.store = store
        self.backend = backend
    }

    public func createCredential(algorithm: VegaSigningAlgorithm, scope: String,
                                 purpose: VegaCredentialPurpose = .delegate) async throws -> VegaSigningCredential {
        guard algorithm == .es256 else { throw VegaSecureEnclaveSigningError.unsupportedAlgorithm }
        guard !scope.isEmpty else { throw VegaSigningError.invalidInput }
        return try await run { cancellation in
            try cancellation.check()
            let handle = Self.newEnclaveHandle()
            return try self.store.withExclusiveAccess(keyHandle: handle) { record in
                try cancellation.check()
                guard try record.read() == nil else { throw VegaSigningError.storageFailure }
                return try Self.withAuthentication(record) { context in
                    let key = try self.backend.generate(context: context)
                    // Validate public metadata before committing; never accept raw private keys.
                    _ = try P256.Signing.PublicKey(compressedRepresentation: key.publicKey)
                    guard !key.opaqueRepresentation.isEmpty else { throw VegaSigningError.storageFailure }
                    let credential = VegaSigningCredential(version: 1, keyHandle: handle,
                        algorithm: .es256, publicKey: key.publicKey, scope: scope, purpose: purpose)
                    let state = EnclaveCredentialRecord(format: Self.format, version: 1,
                        credential: credential, opaqueKeyRepresentation: key.opaqueRepresentation)
                    try cancellation.check()
                    // One atomic create under the original store lock; no separate key store.
                    try record.create(JSONEncoder().encode(state))
                    return credential
                }
            }
        }
    }

    public func signAssertion(_ message: Data, credential: VegaSigningCredential, scope: String,
                               currentWinternitzPublicKey: Data? = nil) async throws -> Data {
        guard credential.algorithm == .es256 else { throw VegaSecureEnclaveSigningError.unsupportedAlgorithm }
        guard message.count == 69, credential.version == 1, !scope.isEmpty, credential.scope == scope,
              credential.publicKey.count == VegaSigningAlgorithm.es256.publicKeySize,
              let uuid = UUID(uuidString: credential.keyHandle), credential.keyHandle.count == 36,
              uuid.uuidString.lowercased() == credential.keyHandle.lowercased(),
              uuid.uuid.6 >> 4 == 8, uuid.uuid.8 & 0xc0 == 0x80,
              currentWinternitzPublicKey == nil else { throw VegaSigningError.invalidInput }
        _ = try P256.Signing.PublicKey(compressedRepresentation: credential.publicKey)
        return try await run { cancellation in
            try cancellation.check()
            return try self.store.withExclusiveAccess(keyHandle: credential.keyHandle) { record in
                try cancellation.check()
                guard let bytes = try record.read(),
                      let state = try? JSONDecoder().decode(EnclaveCredentialRecord.self, from: bytes),
                      state.format == Self.format, state.version == 1, state.credential == credential,
                      !state.opaqueKeyRepresentation.isEmpty else { throw VegaSigningError.recoveryRequired }
                return try Self.withAuthentication(record) { context in
                    let key = try self.backend.restore(state.opaqueKeyRepresentation, context: context)
                    guard key.publicKey == credential.publicKey else { throw VegaSigningError.recoveryRequired }
                    try cancellation.check()
                    let signature = try key.signature(for: message)
                    let parsed = try P256.Signing.ECDSASignature(derRepresentation: signature)
                    let publicKey = try P256.Signing.PublicKey(compressedRepresentation: credential.publicKey)
                    guard publicKey.isValidSignature(parsed, for: message) else { throw VegaSigningError.invalidSignature }
                    try cancellation.check()
                    return try Self.canonicalSignature(parsed)
                }
            }
        }
    }

    private static func newEnclaveHandle() -> String {
        // RFC 9562 version 8 permits an application-defined layout. Preserve the
        // OS-generated random UUID and variant, reserving only the version nibble.
        var bytes = UUID().uuid
        bytes.6 = (bytes.6 & 0x0f) | 0x80
        return UUID(uuid: bytes).uuidString
    }

    private static func withAuthentication<T>(_ record: any VegaSigningRecord,
                                               _ body: (LAContext) throws -> T) throws -> T {
        if let shared = record as? any VegaSigningAuthenticationRecord {
            return try body(shared.signingAuthenticationContext())
        }
        // A custom store without shared context remains protected by enclave user
        // presence, but Keychain and enclave access may each prompt independently.
        let context = LAContext()
        defer { context.invalidate() }
        return try body(context)
    }

    private static func canonicalSignature(_ signature: P256.Signing.ECDSASignature) throws -> Data {
        // Match the Vega ES256 wire contract's low-S signature without a software
        // signing runtime. These are public signature scalars, not private key data.
        let order: [UInt8] = [255,255,255,255,0,0,0,0,255,255,255,255,255,255,255,255,
                             188,230,250,173,167,23,158,132,243,185,202,194,252,99,37,81]
        let half: [UInt8] = [127,255,255,255,128,0,0,0,127,255,255,255,255,255,255,255,
                            222,115,125,86,211,139,207,66,121,220,229,97,126,49,146,168]
        var raw = [UInt8](signature.rawRepresentation)
        let s = Array(raw[32..<64])
        if half.lexicographicallyPrecedes(s) {
            var borrow = 0
            for index in stride(from: 31, through: 0, by: -1) {
                let difference = Int(order[index]) - Int(s[index]) - borrow
                raw[32 + index] = UInt8(truncatingIfNeeded: difference)
                borrow = difference < 0 ? 1 : 0
            }
        }
        return try P256.Signing.ECDSASignature(rawRepresentation: Data(raw)).derRepresentation
    }

    private func run<T: Sendable>(_ operation: @escaping @Sendable (EnclaveSigningCancellation) throws -> T) async throws -> T {
        let cancellation = EnclaveSigningCancellation()
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            let result: T
            do {
                result = try await withCheckedThrowingContinuation { continuation in
                    queue.async {
                        do {
                            try cancellation.check()
                            let value = try operation(cancellation)
                            try cancellation.check()
                            continuation.resume(returning: value)
                        } catch let operationError {
                            do {
                                try cancellation.check()
                                continuation.resume(throwing: operationError)
                            } catch { continuation.resume(throwing: error) }
                        }
                    }
                }
            } catch {
                try Task.checkCancellation()
                throw error
            }
            try Task.checkCancellation()
            return result
        } onCancel: {
            // Do not invalidate authentication or release the store lock while a
            // synchronous enclave request is still running. Suppress its result.
            cancellation.cancel()
        }
    }
}

protocol VegaEnclaveSigningKey {
    var opaqueRepresentation: Data { get }
    var publicKey: Data { get }
    func signature(for message: Data) throws -> Data
}

protocol VegaEnclaveSigningBackend: Sendable {
    var isAvailable: Bool { get }
    func generate(context: LAContext) throws -> any VegaEnclaveSigningKey
    func restore(_ opaqueRepresentation: Data, context: LAContext) throws -> any VegaEnclaveSigningKey
}

private struct HardwareEnclaveSigningBackend: VegaEnclaveSigningBackend {
    var isAvailable: Bool { SecureEnclave.isAvailable }
    func generate(context: LAContext) throws -> any VegaEnclaveSigningKey {
        guard isAvailable else { throw VegaSecureEnclaveSigningError.unavailable }
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            [.privateKeyUsage, .userPresence], nil) else { throw VegaSigningError.storageFailure }
        return HardwareEnclaveSigningKey(key: try SecureEnclave.P256.Signing.PrivateKey(
            accessControl: access, authenticationContext: context))
    }
    func restore(_ opaqueRepresentation: Data, context: LAContext) throws -> any VegaEnclaveSigningKey {
        guard isAvailable else { throw VegaSecureEnclaveSigningError.unavailable }
        return HardwareEnclaveSigningKey(key: try SecureEnclave.P256.Signing.PrivateKey(
            dataRepresentation: opaqueRepresentation, authenticationContext: context))
    }
}

private struct HardwareEnclaveSigningKey: VegaEnclaveSigningKey {
    let key: SecureEnclave.P256.Signing.PrivateKey
    var opaqueRepresentation: Data { key.dataRepresentation }
    var publicKey: Data { key.publicKey.compressedRepresentation }
    func signature(for message: Data) throws -> Data { try key.signature(for: message).derRepresentation }
}

private final class EnclaveSigningCancellation: @unchecked Sendable {
    private let mutex = NSLock()
    private var cancelled = false
    func cancel() { mutex.lock(); cancelled = true; mutex.unlock() }
    func check() throws {
        mutex.lock(); let value = cancelled; mutex.unlock()
        if value { throw CancellationError() }
    }
}
