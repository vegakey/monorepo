import Foundation

/// Original Apple assertion bytes. The signature remains DER-encoded ES256.
public struct VegaAssertion: Sendable, Equatable, Encodable {
    public let credentialID: Data
    public let clientDataJSON: Data
    public let authenticatorData: Data
    public let signature: Data
    public let userID: Data?

    public init(credentialID: Data, clientDataJSON: Data, authenticatorData: Data,
                signature: Data, userID: Data? = nil) {
        self.credentialID = credentialID
        self.clientDataJSON = clientDataJSON
        self.authenticatorData = authenticatorData
        self.signature = signature
        self.userID = userID
    }

    /// Encodes AuthenticationResponseJSON for the existing Vega verifier.
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CredentialKeys.self)
        try container.encode(Base64URL.encode(credentialID), forKey: .id)
        try container.encode(Base64URL.encode(credentialID), forKey: .rawId)
        try container.encode("public-key", forKey: .type)
        try container.encode("platform", forKey: .authenticatorAttachment)
        try container.encode([String: String](), forKey: .clientExtensionResults)
        var response = container.nestedContainer(keyedBy: ResponseKeys.self, forKey: .response)
        try response.encode(Base64URL.encode(clientDataJSON), forKey: .clientDataJSON)
        try response.encode(Base64URL.encode(authenticatorData), forKey: .authenticatorData)
        try response.encode(Base64URL.encode(signature), forKey: .signature)
        if let userID, !userID.isEmpty {
            try response.encode(Base64URL.encode(userID), forKey: .userHandle)
        }
    }
}

public struct VegaRegistration: Sendable, Equatable, Encodable {
    public let credentialID: Data
    public let clientDataJSON: Data
    public let attestationObject: Data

    public init(credentialID: Data, clientDataJSON: Data, attestationObject: Data) {
        self.credentialID = credentialID
        self.clientDataJSON = clientDataJSON
        self.attestationObject = attestationObject
    }

    /// Encodes RegistrationResponseJSON; key extraction and verification remain on the server.
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CredentialKeys.self)
        try container.encode(Base64URL.encode(credentialID), forKey: .id)
        try container.encode(Base64URL.encode(credentialID), forKey: .rawId)
        try container.encode("public-key", forKey: .type)
        try container.encode("platform", forKey: .authenticatorAttachment)
        try container.encode([String: String](), forKey: .clientExtensionResults)
        var response = container.nestedContainer(keyedBy: ResponseKeys.self, forKey: .response)
        try response.encode(Base64URL.encode(clientDataJSON), forKey: .clientDataJSON)
        try response.encode(Base64URL.encode(attestationObject), forKey: .attestationObject)
        try response.encode(["internal"], forKey: .transports)
    }
}

private enum CredentialKeys: String, CodingKey {
    case id, rawId, type, authenticatorAttachment, clientExtensionResults, response
}
private enum ResponseKeys: String, CodingKey {
    case clientDataJSON, authenticatorData, signature, userHandle, attestationObject, transports
}
