import AuthenticationServices
import Foundation
import Vegakey

// Integration sketch for a consuming app. Its core/backend supplies this prepared request
// after validating the reviewed wallet, deployment, action, nonce and expiry.
struct PreparedVegaApproval {
    let requestID: String
    let challenge: Data
    let credentialID: Data
}

private struct ApprovalBody: Encodable {
    let response: VegaAssertion
}

/// Create one coordinator per login session. The session ID is a fresh per-login UUID,
/// including when the same account logs out and signs back in.
@MainActor final class NativeWalletApproval {
    private let client: VegaPasskeyClient
    private let sessionID: UUID
    private let currentSessionID: @MainActor () -> UUID?

    init(window: ASPresentationAnchor, relyingPartyID: String, sessionID: UUID,
         currentSessionID: @escaping @MainActor () -> UUID?) throws {
        self.sessionID = sessionID
        self.currentSessionID = currentSessionID
        self.client = try VegaPasskeyClient(
            relyingPartyID: relyingPartyID,
            expectedOrigin: "https://" + relyingPartyID,
            provider: ApplePasskeyProvider(presentationAnchor: { window })
        )
    }

    // The host retains and cancels this method's Task on logout/account replacement.
    // `prepare` and `submit` use the host's existing authenticated cancellable transport.
    // On an uncertain submit outcome, reconcile the same requestID rather than approving again.
    func approve<Receipt>(
        prepare: @MainActor () async throws -> PreparedVegaApproval,
        submit: @MainActor (_ requestID: String, _ body: Data) async throws -> Receipt
    ) async throws -> Receipt {
        try requireCurrentSession()
        let prepared = try await prepare()
        try requireCurrentSession()
        let assertion = try await client.approveWalletChallenge(
            prepared.challenge, credentialID: prepared.credentialID)
        try requireCurrentSession()
        let body = try JSONEncoder().encode(ApprovalBody(response: assertion))
        return try await submit(prepared.requestID, body)
    }

    private func requireCurrentSession() throws {
        try Task.checkCancellation()
        guard currentSessionID() == sessionID else { throw CancellationError() }
    }
}
