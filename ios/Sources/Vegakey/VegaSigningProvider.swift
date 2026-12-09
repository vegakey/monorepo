import CryptoKit
import Foundation

private struct WalletClientData: Encodable {
    let type = "webauthn.get"
    let challenge: String
    let origin: String
    let crossOrigin = false
}

/// Where private-key operations execute. This declaration is a provider contract,
/// not remote attestation of a third-party provider's implementation.
public enum VegaPrivateKeyProtection: Sendable {
    case secureEnclave
    case software
    case external
}

/// Public metadata and signatures cross this boundary; private key bytes never do.
/// An external implementation can delegate to a hardware wallet or signing service.
/// A provider must reject unsupported algorithms rather than choosing a fallback.
public protocol VegaSigningProvider: Sendable {
    var supportedAlgorithms: Set<VegaSigningAlgorithm> { get }
    var privateKeyProtection: VegaPrivateKeyProtection { get }
    func createCredential(algorithm: VegaSigningAlgorithm, scope: String,
                          purpose: VegaCredentialPurpose) async throws -> VegaSigningCredential
    func signAssertion(_ message: Data, credential: VegaSigningCredential, scope: String,
                       currentWinternitzPublicKey: Data?) async throws -> Data
}

public extension VegaSigningProvider {
    /// Builds the TypeScript-compatible wallet envelope. Synthetic UP/UV flags are
    /// not evidence of a WebAuthn ceremony. Never use this for account authentication.
    func approveWalletChallenge(_ challenge: Data, credential: VegaSigningCredential,
        scope: String, relyingPartyID: String, origin: String, authorizationKind: UInt8,
        currentWinternitzPublicKey: Data? = nil) async throws -> VegaWalletAssertion {
        guard challenge.count == 32, supportedAlgorithms.contains(credential.algorithm),
              credential.algorithm != .winternitz || [14, 16, 17].contains(authorizationKind) else {
            throw VegaSigningError.invalidInput
        }
        try validateRequest(relyingPartyID: relyingPartyID, challenge: challenge, credentialIDs: [])
        guard let url = URL(string: origin), url.scheme == "https", let host = url.host,
              host == relyingPartyID || host.hasSuffix("." + relyingPartyID), url.path.isEmpty,
              url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil else {
            throw VegaSigningError.invalidInput
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let client = try encoder.encode(WalletClientData(challenge: Base64URL.encode(challenge), origin: origin))
        let auth = Data(SHA256.hash(data: Data(relyingPartyID.utf8))) + Data([5, 0, 0, 0, 0])
        let message = auth + Data(SHA256.hash(data: client))
        let signature = try await signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: currentWinternitzPublicKey)
        return VegaWalletAssertion(algorithm: credential.algorithm, authenticatorData: auth,
                                   clientDataJSON: client, signature: signature)
    }
}

public extension VegaSigningProvider {
    /// Public-data verification for every Vega wire algorithm. The crypto runtime
    /// receives no private key or opaque hardware handle.
    func verify(algorithm: VegaSigningAlgorithm, message: Data, publicKey: Data,
                signature: Data) async throws -> Bool {
        try Task.checkCancellation()
        let valid = try await Task.detached(priority: .userInitiated) {
            let result = try VegaCryptoRuntime().call("verify", ["algorithm": algorithm.rawValue,
                "message": [UInt8](message), "publicKey": [UInt8](publicKey), "signature": [UInt8](signature)])
            guard let valid = result["valid"] as? Bool else { throw VegaSigningError.runtimeUnavailable }
            return valid
        }.value
        try Task.checkCancellation()
        return valid
    }

    /// ES256 DER -> compact low-S; other schemes retain their TypeScript wire bytes.
    /// Only signatures, never private key material, enter this normalization runtime.
    func normalizeSignature(_ signature: Data, algorithm: VegaSigningAlgorithm) async throws -> Data {
        try Task.checkCancellation()
        let result = try await Task.detached(priority: .userInitiated) {
            let result = try VegaCryptoRuntime().call("normalize", ["algorithm": algorithm.rawValue,
                                                                  "signature": [UInt8](signature)])
            return try VegaCryptoRuntime.bytes(result, "signature")
        }.value
        try Task.checkCancellation()
        return result
    }
}
