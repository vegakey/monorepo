import CryptoKit
import Foundation

/// A passkey provider that can derive an application encryption key during an assertion.
@MainActor public protocol VegaPasskeyPRFProvider: VegaPasskeyProvider {
    func authenticateWithPRF(_ options: VegaAuthenticationOptions, input: Data) async throws -> VegaPasskeyPRFResult
}

/// The assertion may be sent to a verifier; the PRF key stays inside the local signing flow.
/// This result deliberately does not conform to Encodable or Codable.
public struct VegaPasskeyPRFResult {
    public let assertion: VegaAssertion
    let key: SymmetricKey

    /// Providers must supply the 256-bit PRF output. The client validates its size before use.
    public init(assertion: VegaAssertion, key: SymmetricKey) {
        self.assertion = assertion
        self.key = key
    }
}

public enum VegaPasskeyPRFError: Error, Equatable, LocalizedError {
    case unavailable
    case missingOutput

    public var errorDescription: String? {
        switch self {
        case .unavailable: return "Passkey PRF is unavailable on this provider or platform."
        case .missingOutput: return "The passkey did not return a 256-bit PRF key."
        }
    }
}
