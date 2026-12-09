import CryptoKit
import Foundation
import Security

@MainActor public protocol VegaPasskeyProvider: AnyObject {
    func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration
    func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion
}

/// Native passkey boundary. Transport, session credentials, transaction preparation and submission
/// stay with the host's backend/core. Successful local checks do not verify the signature.
@MainActor public final class VegaPasskeyClient {
    public let relyingPartyID: String
    public let expectedOrigin: String
    private let provider: any VegaPasskeyProvider
    private var busy = false

    /// Pin the origin from trusted deployment configuration, not from a challenge response.
    public init(relyingPartyID: String, expectedOrigin: String, provider: any VegaPasskeyProvider) throws {
        try validateRequest(relyingPartyID: relyingPartyID, challenge: Data(repeating: 0, count: 32),
                            credentialIDs: [])
        guard let url = URL(string: expectedOrigin), url.scheme == "https",
              let host = url.host, host == relyingPartyID || host.hasSuffix("." + relyingPartyID),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty, url.port == nil else { throw VegaError.invalidOptions }
        self.relyingPartyID = relyingPartyID
        self.expectedOrigin = expectedOrigin
        self.provider = provider
    }

    public func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration {
        try begin(relyingPartyID: options.relyingPartyID)
        defer { busy = false }
        let result = try await provider.register(options)
        try Task.checkCancellation()
        guard (1...1023).contains(result.credentialID.count), !result.attestationObject.isEmpty else {
            throw VegaError.invalidResponse
        }
        guard !options.excludedCredentialIDs.contains(result.credentialID) else {
            throw VegaError.credentialMismatch
        }
        try validateClientData(result.clientDataJSON, type: "webauthn.create", challenge: options.challenge)
        return result
    }

    public func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion {
        try begin(relyingPartyID: options.relyingPartyID)
        defer { busy = false }
        let result = try await provider.authenticate(options)
        try Task.checkCancellation()
        try validateAssertion(result, options: options)
        return result
    }

    /// A fresh assertion binds this unlock to the configured RP, origin and credential.
    /// The PRF output, rather than the assertion bytes, is the encryption key.
    func unlockSoftwareSigningKey(credentialID: Data, input: Data) async throws -> SymmetricKey {
        try begin(relyingPartyID: relyingPartyID)
        defer { busy = false }
        guard let prfProvider = provider as? any VegaPasskeyPRFProvider else {
            throw VegaPasskeyPRFError.unavailable
        }
        var challenge = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, challenge.count, &challenge) == errSecSuccess else {
            throw VegaError.invalidResponse
        }
        let options = try VegaAuthenticationOptions(
            relyingPartyID: relyingPartyID, challenge: Data(challenge), allowedCredentialIDs: [credentialID]
        )
        let result: VegaPasskeyPRFResult
        do {
            result = try await prfProvider.authenticateWithPRF(options, input: input)
        } catch {
            try Task.checkCancellation()
            throw error
        }
        try Task.checkCancellation()
        try validateAssertion(result.assertion, options: options)
        guard result.key.bitCount == 256 else { throw VegaPasskeyPRFError.missingOutput }
        try Task.checkCancellation()
        return result.key
    }

    private func validateAssertion(_ result: VegaAssertion, options: VegaAuthenticationOptions) throws {
        guard (1...1023).contains(result.credentialID.count), !result.signature.isEmpty,
              result.authenticatorData.count >= 37 else { throw VegaError.invalidResponse }
        if !options.allowedCredentialIDs.isEmpty && !options.allowedCredentialIDs.contains(result.credentialID) {
            throw VegaError.credentialMismatch
        }
        let rpHash = Data(SHA256.hash(data: Data(relyingPartyID.utf8)))
        guard result.authenticatorData.prefix(32) == rpHash,
              result.authenticatorData[result.authenticatorData.startIndex + 32] & 0x05 == 0x05 else {
            throw VegaError.invalidResponse
        }
        try validateClientData(result.clientDataJSON, type: "webauthn.get", challenge: options.challenge)
    }

    /// The 32-byte digest must come from Vega's authorization encoder, which binds the wallet,
    /// deployment, action, nonce and expiry. Never pass a raw Solana transaction here.
    public func approveWalletChallenge(_ challenge: Data, credentialID: Data) async throws -> VegaAssertion {
        guard challenge.count == 32, !credentialID.isEmpty else { throw VegaError.invalidOptions }
        return try await authenticate(VegaAuthenticationOptions(
            relyingPartyID: relyingPartyID, challenge: challenge, allowedCredentialIDs: [credentialID]))
    }

    private func begin(relyingPartyID: String) throws {
        try Task.checkCancellation()
        guard !busy else { throw VegaError.busy }
        guard relyingPartyID == self.relyingPartyID else { throw VegaError.relyingPartyMismatch }
        busy = true
    }

    private func validateClientData(_ data: Data, type: String, challenge: Data) throws {
        struct ClientData: Decodable {
            let type: String
            let challenge: String
            let origin: String
            let crossOrigin: Bool?
            let topOrigin: String?
        }
        guard data.count <= 16_384, let decoded = try? JSONDecoder().decode(ClientData.self, from: data),
              decoded.type == type, decoded.crossOrigin != true, decoded.topOrigin == nil else {
            throw VegaError.invalidResponse
        }
        guard decoded.challenge == Base64URL.encode(challenge) else { throw VegaError.challengeMismatch }
        guard decoded.origin == expectedOrigin else { throw VegaError.originMismatch }
    }
}
