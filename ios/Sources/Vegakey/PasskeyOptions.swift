import Foundation

public struct VegaRegistrationOptions: Sendable {
    public let relyingPartyID: String
    public let challenge: Data
    public let userID: Data
    public let userName: String
    public let userDisplayName: String?
    public let excludedCredentialIDs: [Data]

    /// Use the server-reserved account handle and challenge, never a device-generated identity.
    public init(relyingPartyID: String, challenge: Data, userID: Data, userName: String,
                userDisplayName: String? = nil, excludedCredentialIDs: [Data] = []) throws {
        try validateRequest(relyingPartyID: relyingPartyID, challenge: challenge,
                            credentialIDs: excludedCredentialIDs)
        guard (1...64).contains(userID.count), !userName.isEmpty else { throw VegaError.invalidOptions }
        self.relyingPartyID = relyingPartyID
        self.challenge = challenge
        self.userID = userID
        self.userName = userName
        self.userDisplayName = userDisplayName
        self.excludedCredentialIDs = excludedCredentialIDs
    }
}

public struct VegaAuthenticationOptions: Sendable {
    public let relyingPartyID: String
    public let challenge: Data
    public let allowedCredentialIDs: [Data]

    /// Empty credentials permit account discovery. Wallet approvals must pin a credential.
    public init(relyingPartyID: String, challenge: Data, allowedCredentialIDs: [Data] = []) throws {
        try validateRequest(relyingPartyID: relyingPartyID, challenge: challenge,
                            credentialIDs: allowedCredentialIDs)
        self.relyingPartyID = relyingPartyID
        self.challenge = challenge
        self.allowedCredentialIDs = allowedCredentialIDs
    }
}

func validateRequest(relyingPartyID: String, challenge: Data, credentialIDs: [Data]) throws {
    guard !relyingPartyID.isEmpty, relyingPartyID == relyingPartyID.lowercased(),
          relyingPartyID.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0)
              || $0 == 45 || $0 == 46 }),
          !relyingPartyID.hasPrefix("."), !relyingPartyID.hasSuffix("."),
          !relyingPartyID.contains(".."), (16...1024).contains(challenge.count),
          credentialIDs.allSatisfy({ (1...1023).contains($0.count) }) else {
        throw VegaError.invalidOptions
    }
}
