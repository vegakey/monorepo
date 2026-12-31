import Foundation

/// The same wallet algorithms and wire identifiers as PasskeyWalletAlgorithm in TypeScript.
public enum VegaSigningAlgorithm: String, Codable, CaseIterable, Sendable {
    case es256
    case mlDsa44 = "ml-dsa-44"
    case falcon512 = "falcon-512"
    case winternitz

    public var delegateOnly: Bool { self == .winternitz }
    public var publicKeySize: Int {
        switch self {
        case .es256: return 33
        case .mlDsa44: return 1312
        case .falcon512: return 897
        case .winternitz: return 41
        }
    }
    public var wireSignatureSize: Int {
        switch self {
        case .es256: return 64
        case .mlDsa44: return 2420
        case .falcon512: return 666
        case .winternitz: return 890
        }
    }
}

public enum VegaSigningError: Error, Equatable {
    case invalidInput
    case storageFailure
    case recoveryRequired
    case runtimeUnavailable
    case invalidSignature
    case algorithmMismatch
}

public enum VegaCredentialPurpose: String, Codable, Sendable {
    case walletRoot
    case delegate
}

/// Public metadata only. Key custody and any one-time journal belong to the provider.
public struct VegaSigningCredential: Codable, Equatable, Sendable {
    public let version: Int
    public let keyHandle: String
    public let algorithm: VegaSigningAlgorithm
    public let publicKey: Data
    public let scope: String
    public let purpose: VegaCredentialPurpose

    public init(version: Int = 1, keyHandle: String, algorithm: VegaSigningAlgorithm,
                publicKey: Data, scope: String, purpose: VegaCredentialPurpose) {
        self.version = version
        self.keyHandle = keyHandle
        self.algorithm = algorithm
        self.publicKey = publicKey
        self.scope = scope
        self.purpose = purpose
    }
}

/// Software assertion envelope for Vega's program client. This is separate from an Apple
/// authenticator response and must never be submitted as account passkey authentication.
public struct VegaWalletAssertion: Sendable, Encodable {
    public let algorithm: VegaSigningAlgorithm
    public let authenticatorData: Data
    public let clientDataJSON: Data
    public let signature: Data

    public init(algorithm: VegaSigningAlgorithm, authenticatorData: Data, clientDataJSON: Data, signature: Data) {
        self.algorithm = algorithm
        self.authenticatorData = authenticatorData
        self.clientDataJSON = clientDataJSON
        self.signature = signature
    }

    private enum CodingKeys: String, CodingKey { case algorithm, authenticatorData, clientDataJSON, signature }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(algorithm, forKey: .algorithm)
        try container.encode(Base64URL.encode(authenticatorData), forKey: .authenticatorData)
        try container.encode(Base64URL.encode(clientDataJSON), forKey: .clientDataJSON)
        try container.encode(Base64URL.encode(signature), forKey: .signature)
    }
}

public extension VegaAssertion {
    /// Common program-proof view of an Apple ES256 assertion, preserving every signed byte.
    var walletAssertion: VegaWalletAssertion {
        VegaWalletAssertion(algorithm: .es256, authenticatorData: authenticatorData,
                            clientDataJSON: clientDataJSON, signature: signature)
    }
}
