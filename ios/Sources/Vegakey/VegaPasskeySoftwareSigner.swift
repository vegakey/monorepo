import CryptoKit
import Foundation

/// Software keys encrypted with the PRF of one pinned passkey. Each create/sign
/// performs a fresh passkey ceremony; there is no unlocked-key cache or fallback.
/// Private keys temporarily enter this process for native generation and signing.
/// Swift/CryptoKit may copy key bytes; releasing them is not guaranteed zeroization.
@MainActor public final class VegaPasskeySoftwareSigner: VegaSigningProvider {
    public nonisolated let supportedAlgorithms = Set(VegaSigningAlgorithm.allCases)
    public nonisolated let privateKeyProtection: VegaPrivateKeyProtection = .software
    private let client: VegaPasskeyClient
    private let credentialID: Data
    private let store: any VegaSigningStore
    private let storeIdentifier: String
    private var busy = false

    /// Use a distinct service for new PRF-encrypted records. Existing plaintext or
    /// differently protected records are never migrated or adopted by this signer.
    public convenience init(client: VegaPasskeyClient, credentialID: Data, keychainService: String) throws {
        try self.init(client: client, credentialID: credentialID,
            store: VegaKeychainSigningStore(service: keychainService, authentication: .deviceUnlocked),
            storeIdentifier: keychainService)
    }

    /// The host must preserve this identifier and supply a store whose successful
    /// writes are durable, exclusive checkpoints across every accessor/process.
    /// Losing or rolling back the store requires key recovery or re-enrollment.
    public init(client: VegaPasskeyClient, credentialID: Data,
                store: any VegaSigningStore, storeIdentifier: String) throws {
        guard (1...1023).contains(credentialID.count), !storeIdentifier.isEmpty,
              !storeIdentifier.utf8.contains(0) else { throw VegaSigningError.invalidInput }
        self.client = client
        self.credentialID = credentialID
        self.store = store
        self.storeIdentifier = storeIdentifier
    }

    public func createCredential(algorithm: VegaSigningAlgorithm, scope: String,
                                 purpose: VegaCredentialPurpose = .delegate) async throws -> VegaSigningCredential {
        guard supportedAlgorithms.contains(algorithm), !scope.isEmpty,
              !(purpose == .walletRoot && algorithm.delegateOnly) else { throw VegaSigningError.invalidInput }
        try begin()
        defer { busy = false }
        let signer = try await unlock(scope: scope)
        try Task.checkCancellation()
        let credential = try await signer.createCredential(algorithm: algorithm, scope: scope, purpose: purpose)
        try Task.checkCancellation()
        return credential
    }

    /// The host supplies the exact Vega 69-byte message and validated deployment
    /// scope. For Winternitz it also supplies the finalized on-chain chain key.
    public func signAssertion(_ message: Data, credential: VegaSigningCredential, scope: String,
                              currentWinternitzPublicKey: Data? = nil) async throws -> Data {
        guard supportedAlgorithms.contains(credential.algorithm), message.count == 69,
              credential.version == 1, !scope.isEmpty, credential.scope == scope,
              VegaPRFSigningStore.canonicalHandle(credential.keyHandle) != nil,
              credential.publicKey.count == credential.algorithm.publicKeySize,
              !(credential.purpose == .walletRoot && credential.algorithm.delegateOnly),
              (credential.algorithm == .winternitz
                ? currentWinternitzPublicKey?.count == 41 : currentWinternitzPublicKey == nil) else {
            throw VegaSigningError.invalidInput
        }
        try begin()
        defer { busy = false }
        let signer = try await unlock(scope: scope)
        try Task.checkCancellation()
        let signature = try await signer.signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: currentWinternitzPublicKey)
        try Task.checkCancellation()
        return signature
    }

    private func begin() throws {
        try Task.checkCancellation()
        guard !busy else { throw VegaError.busy }
        busy = true
    }

    private func unlock(scope: String) async throws -> VegaSoftwareSigner {
        let context = VegaPRFBinding.context(relyingPartyID: client.relyingPartyID,
            origin: client.expectedOrigin, storeIdentifier: storeIdentifier, scope: scope,
            credentialID: credentialID)
        let key = try await client.unlockSoftwareSigningKey(credentialID: credentialID,
            input: VegaPRFBinding.input(context: context))
        try Task.checkCancellation()
        return VegaSoftwareSigner(store: VegaPRFSigningStore(base: store, unlockKey: key,
            binding: VegaPRFBinding.envelope(context: context)), consent: .allowPrivateKeysInProcess)
    }
}
