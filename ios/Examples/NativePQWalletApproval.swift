import AuthenticationServices
import Foundation
import Vegakey

/// The host prepares this only after validating the reviewed action, wallet,
/// deployment, nonce, expiry, and enrolled signing credential.
struct PreparedPQWalletApproval {
    let requestID: String
    let challenge: Data
    let scope: String
    let authorizationKind: UInt8
    let finalizedWinternitzPublicKey: Data?
}

/// One coordinator per login. The host retains the same prepared operation for
/// reconciliation after an uncertain submit; it must not prepare a replacement.
@MainActor final class NativePQWalletApproval {
    private let signer: VegaPasskeySoftwareSigner
    private let credential: VegaSigningCredential
    private let relyingPartyID: String
    private let origin: String
    private let sessionID: UUID
    private let currentSessionID: @MainActor () -> UUID?

    init(window: ASPresentationAnchor, relyingPartyID: String, expectedOrigin: String,
         passkeyCredentialID: Data, keychainService: String, credential: VegaSigningCredential,
         sessionID: UUID, currentSessionID: @escaping @MainActor () -> UUID?) throws {
        let client = try VegaPasskeyClient(relyingPartyID: relyingPartyID,
            expectedOrigin: expectedOrigin,
            provider: ApplePasskeyProvider(presentationAnchor: { window }))
        signer = try VegaPasskeySoftwareSigner(client: client, credentialID: passkeyCredentialID,
                                               keychainService: keychainService)
        self.credential = credential
        self.relyingPartyID = relyingPartyID
        self.origin = expectedOrigin
        self.sessionID = sessionID
        self.currentSessionID = currentSessionID
    }

    // First enrollment uses signer.createCredential(algorithm: .falcon512,
    // scope: validatedScope, purpose: .walletRoot). Persist its public Codable
    // metadata, then enroll the public key using the program's authorized flow.
    // Reopen that same credential and Keychain service for subsequent approvals.
    func approve<Receipt>(
        prepare: @MainActor () async throws -> PreparedPQWalletApproval,
        submit: @MainActor (_ requestID: String, _ assertion: VegaWalletAssertion,
                            _ normalizedSignature: Data) async throws -> Receipt
    ) async throws -> Receipt {
        try requireCurrentSession()
        let prepared = try await prepare()
        try requireCurrentSession()
        guard !prepared.requestID.isEmpty, prepared.scope == credential.scope else {
            throw VegaSigningError.invalidInput
        }
        // The native passkey PRF unlocks the encrypted local software key.
        // The returned wallet proof contains no PRF output or private key bytes.
        let assertion = try await signer.approveWalletChallenge(prepared.challenge,
            credential: credential, scope: prepared.scope, relyingPartyID: relyingPartyID,
            origin: origin, authorizationKind: prepared.authorizationKind,
            currentWinternitzPublicKey: prepared.finalizedWinternitzPublicKey)
        try requireCurrentSession()
        let wire = try await signer.normalizeSignature(assertion.signature, algorithm: credential.algorithm)
        try requireCurrentSession()
        // Use the program SDK's authorization/transaction encoder and submitter.
        // Preserve the exact authenticatorData/clientDataJSON bytes from assertion.
        return try await submit(prepared.requestID, assertion, wire)
    }

    private func requireCurrentSession() throws {
        try Task.checkCancellation()
        guard currentSessionID() == sessionID else { throw CancellationError() }
    }
}
