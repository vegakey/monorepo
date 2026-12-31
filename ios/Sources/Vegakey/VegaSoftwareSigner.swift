import CryptoKit
import Foundation

private struct StoredSecret: Codable {
    let secretKey: Data
    let parameter: Data?
}
private struct KeyUsage: Codable {
    let publicKey: Data
    let nextPublicKey: Data
    let message: Data
}
private struct PendingSignature: Codable {
    let publicKey: Data
    let nextPublicKey: Data
    let nextSecret: StoredSecret
    let message: Data
    let digest: Data
    var proof: Data?
}
private struct SigningRecord: Codable {
    let credential: VegaSigningCredential
    var currentPublicKey: Data
    var secret: StoredSecret?
    var history: [KeyUsage]
    var pending: PendingSignature?
}

/// Explicit opt-in to software private keys in the consuming application's process.
/// An SDK and its host share the same address space; this is not hardware isolation.
public enum VegaSoftwareSigningConsent: Sendable {
    case allowPrivateKeysInProcess
}

/// Optional software signing. This provider does not satisfy a requirement that
/// plaintext private keys never enter the host application's process.
/// All secret access and one-time checkpoints run off the main actor under the store's lock.
public final class VegaSoftwareSigner: VegaSigningProvider, @unchecked Sendable {
    public let supportedAlgorithms = Set(VegaSigningAlgorithm.allCases)
    public let privateKeyProtection: VegaPrivateKeyProtection = .software
    private let store: any VegaSigningStore
    private let queue = DispatchQueue(label: "org.vegakey.software-signing", qos: .userInitiated)

    public init(store: any VegaSigningStore, consent: VegaSoftwareSigningConsent) { self.store = store }

    public convenience init(keychainService: String, consent: VegaSoftwareSigningConsent) throws {
        self.init(store: try VegaKeychainSigningStore(service: keychainService), consent: consent)
    }

    public func createCredential(algorithm: VegaSigningAlgorithm, scope: String,
                                 purpose: VegaCredentialPurpose = .delegate) async throws -> VegaSigningCredential {
        guard !scope.isEmpty, !(purpose == .walletRoot && algorithm.delegateOnly) else {
            throw VegaSigningError.invalidInput
        }
        return try await run { cancellation in
            let pair = try Self.generate(algorithm: algorithm)
            let credential = VegaSigningCredential(version: 1, keyHandle: UUID().uuidString,
                algorithm: algorithm, publicKey: pair.publicKey, scope: scope, purpose: purpose)
            try cancellation.check()
            try self.store.withExclusiveAccess(keyHandle: credential.keyHandle) { record in
                try record.create(JSONEncoder().encode(SigningRecord(credential: credential,
                    currentPublicKey: pair.publicKey, secret: pair.secret, history: [], pending: nil)))
            }
            return credential
        }
    }

    /// Signs the exact 69-byte Vega assertion message. For Winternitz, supply the currently
    /// finalized key read from the validated signer record on the bound deployment.
    /// A stale snapshot can reject or return the retained proof; it never permits key reuse.
    public func signAssertion(_ message: Data, credential: VegaSigningCredential, scope: String,
                               currentWinternitzPublicKey: Data? = nil) async throws -> Data {
        guard message.count == 69, credential.version == 1, credential.scope == scope,
              !scope.isEmpty, UUID(uuidString: credential.keyHandle) != nil,
              credential.publicKey.count == credential.algorithm.publicKeySize,
              !(credential.purpose == .walletRoot && credential.algorithm.delegateOnly),
              credential.algorithm != .winternitz || currentWinternitzPublicKey?.count == 41 else {
            throw VegaSigningError.invalidInput
        }
        return try await run { cancellation in
            let runtime = try VegaCryptoRuntime()
            return try self.store.withExclusiveAccess(keyHandle: credential.keyHandle) { storage in
                try cancellation.check()
                guard let data = try storage.read(),
                      var state = try? JSONDecoder().decode(SigningRecord.self, from: data),
                      state.credential == credential else { throw VegaSigningError.recoveryRequired }
                if credential.algorithm == .winternitz {
                    return try Self.signOneTime(message, state: &state,
                        chainKey: currentWinternitzPublicKey!, storage: storage, runtime: runtime,
                        cancellation: cancellation)
                }
                guard let secret = state.secret, state.pending == nil, state.history.isEmpty,
                      state.currentPublicKey == credential.publicKey else { throw VegaSigningError.recoveryRequired }
                try Self.validateSecret(secret, publicKey: credential.publicKey, algorithm: credential.algorithm, runtime: runtime)
                try cancellation.check()
                return try Self.sign(message, secret: secret, algorithm: credential.algorithm, runtime: runtime)
            }
        }
    }

    private static func signOneTime(_ message: Data, state: inout SigningRecord, chainKey: Data,
        storage: any VegaSigningRecord, runtime: VegaCryptoRuntime,
        cancellation: SigningCancellation) throws -> Data {
        var expected = state.credential.publicKey
        var used = Set<Data>()
        for usage in state.history {
            guard usage.publicKey == expected, usage.nextPublicKey.count == 41,
                  used.insert(usage.publicKey).inserted else { throw VegaSigningError.recoveryRequired }
            expected = usage.nextPublicKey
        }
        guard state.currentPublicKey == expected, !used.contains(expected) else {
            throw VegaSigningError.recoveryRequired
        }
        if let pending = state.pending {
            guard state.secret == nil, pending.publicKey == state.currentPublicKey,
                  pending.message.count == 69, pending.nextPublicKey.count == 41,
                  pending.publicKey != pending.nextPublicKey, !used.contains(pending.nextPublicKey),
                  pending.digest == digest(pending.message, nextPublicKey: pending.nextPublicKey),
                  let proof = pending.proof, proof.count == 890,
                  proof.prefix(41) == pending.nextPublicKey,
                  try verifyOneTime(pending.message, publicKey: pending.publicKey, signature: proof, runtime: runtime) else {
                throw VegaSigningError.recoveryRequired
            }
            if chainKey == state.currentPublicKey {
                guard message == pending.message else { throw VegaSigningError.recoveryRequired }
                return proof
            }
            guard chainKey == pending.nextPublicKey else { throw VegaSigningError.recoveryRequired }
            try validateSecret(pending.nextSecret, publicKey: pending.nextPublicKey, algorithm: .winternitz, runtime: runtime)
            state.history.append(KeyUsage(publicKey: pending.publicKey, nextPublicKey: pending.nextPublicKey, message: pending.message))
            used.insert(pending.publicKey)
            state.currentPublicKey = pending.nextPublicKey
            state.secret = pending.nextSecret
            state.pending = nil
            try storage.write(JSONEncoder().encode(state))
        } else if chainKey != state.currentPublicKey { throw VegaSigningError.recoveryRequired }
        guard !state.history.contains(where: { $0.message == message }), let secret = state.secret else {
            throw VegaSigningError.recoveryRequired
        }
        try validateSecret(secret, publicKey: state.currentPublicKey, algorithm: .winternitz, runtime: runtime)
        try cancellation.check()
        let next = try generate(algorithm: .winternitz)
        guard next.publicKey != state.currentPublicKey, !used.contains(next.publicKey) else {
            throw VegaSigningError.recoveryRequired
        }
        state.pending = PendingSignature(publicKey: state.currentPublicKey, nextPublicKey: next.publicKey,
            nextSecret: next.secret, message: message, digest: digest(message, nextPublicKey: next.publicKey), proof: nil)
        state.secret = nil
        // Irreversible burn: storage must commit before the old secret signs any message.
        try storage.write(JSONEncoder().encode(state))
        try cancellation.check()
        let proof = try sign(message, secret: secret, algorithm: .winternitz, runtime: runtime, nextPublicKey: next.publicKey)
        guard try verifyOneTime(message, publicKey: state.currentPublicKey, signature: proof, runtime: runtime) else {
            throw VegaSigningError.invalidSignature
        }
        state.pending?.proof = proof
        try storage.write(JSONEncoder().encode(state))
        return proof
    }

    private static func digest(_ message: Data, nextPublicKey: Data) -> Data {
        Data(SHA256.hash(data: Data("vegakey-winternitz-delegate-v1".utf8) + message + nextPublicKey))
    }

    private static func verifyOneTime(_ message: Data, publicKey: Data, signature: Data,
                                       runtime: VegaCryptoRuntime) throws -> Bool {
        try runtime.call("verify", ["algorithm": "winternitz", "message": [UInt8](message),
            "publicKey": [UInt8](publicKey), "signature": [UInt8](signature)])["valid"] as? Bool == true
    }

    private static func generate(algorithm: VegaSigningAlgorithm)
        throws -> (publicKey: Data, secret: StoredSecret) {
        let pair = try VegaNativeKeyGenerator.generate(algorithm)
        return (pair.publicKey, StoredSecret(secretKey: pair.secretKey, parameter: pair.parameter))
    }

    private static func validateSecret(_ secret: StoredSecret, publicKey: Data, algorithm: VegaSigningAlgorithm,
                                        runtime: VegaCryptoRuntime) throws {
        var args: [String: Any] = ["algorithm": algorithm.rawValue, "secretKey": [UInt8](secret.secretKey)]
        if let parameter = secret.parameter { args["parameter"] = [UInt8](parameter) }
        guard try VegaCryptoRuntime.bytes(runtime.call("publicKey", args), "publicKey") == publicKey else {
            throw VegaSigningError.recoveryRequired
        }
    }

    private static func sign(_ message: Data, secret: StoredSecret, algorithm: VegaSigningAlgorithm,
                             runtime: VegaCryptoRuntime, nextPublicKey: Data? = nil) throws -> Data {
        var args: [String: Any] = ["algorithm": algorithm.rawValue, "message": [UInt8](message),
                                  "secretKey": [UInt8](secret.secretKey)]
        if let parameter = secret.parameter { args["parameter"] = [UInt8](parameter) }
        if let nextPublicKey { args["nextPublicKey"] = [UInt8](nextPublicKey) }
        return try VegaCryptoRuntime.bytes(runtime.call("sign", args), "signature")
    }

    private func run<T: Sendable>(_ operation: @escaping @Sendable (SigningCancellation) throws -> T) async throws -> T {
        let cancellation = SigningCancellation()
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            let result: T
            do {
                result = try await withCheckedThrowingContinuation { continuation in
                    queue.async {
                        do {
                            try cancellation.check()
                            let result = try operation(cancellation)
                            try cancellation.check()
                            continuation.resume(returning: result)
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
            // The worker may have resumed the continuation before cancellation,
            // while this awaiting task has not yet resumed on its executor.
            try Task.checkCancellation()
            return result
        } onCancel: { cancellation.cancel() }
    }
}

private final class SigningCancellation: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    func cancel() { lock.lock(); cancelled = true; lock.unlock() }
    func check() throws {
        lock.lock(); let value = cancelled; lock.unlock()
        if value { throw CancellationError() }
    }
}
