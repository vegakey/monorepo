import AuthenticationServices
import CryptoKit
import Foundation

/// Presents Apple's platform passkey registration and authentication flows.
///
/// Platform passkeys use ES256. Private key material remains with the platform;
/// this adapter returns WebAuthn response bytes. PRF requests additionally derive a
/// separate, local encryption key without exposing it through those response bytes.
@available(iOS 18.0, macOS 15.0, *)
@MainActor
public final class ApplePasskeyProvider: NSObject, VegaPasskeyPRFProvider {
    private enum RequestKind {
        case registration
        case authentication
        case authenticationWithPRF
    }

    private enum Response {
        case registration(VegaRegistration)
        case assertion(VegaAssertion)
        case prf(VegaPasskeyPRFResult)
    }

    // Preserve the object identity while a delegate callback hops to the main
    // actor. Only the reference is transported; its native API is used on main.
    private struct ControllerIdentity: @unchecked Sendable {
        let controller: ASAuthorizationController
    }

    private final class Operation {
        let id: UUID
        let controller: ASAuthorizationController
        let anchor: ASPresentationAnchor
        let kind: RequestKind
        var continuation: CheckedContinuation<Response, Error>?

        // Both controller delegate properties are weak. Keep the provider alive
        // even after a cancelled caller has returned, until the terminal callback.
        var owner: ApplePasskeyProvider?

        init(
            id: UUID,
            controller: ASAuthorizationController,
            anchor: ASPresentationAnchor,
            kind: RequestKind,
            continuation: CheckedContinuation<Response, Error>,
            owner: ApplePasskeyProvider
        ) {
            self.id = id
            self.controller = controller
            self.anchor = anchor
            self.kind = kind
            self.continuation = continuation
            self.owner = owner
        }
    }

    private let makePresentationAnchor: @MainActor () -> ASPresentationAnchor
    private var operation: Operation?

    /// Supply the window that should host each authorization flow.
    public init(presentationAnchor: @escaping @MainActor () -> ASPresentationAnchor) {
        self.makePresentationAnchor = presentationAnchor
        super.init()
    }

    public func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration {
        try Task.checkCancellation()
        guard operation == nil else { throw VegaError.busy }
        // The baseline native registration API has no exclusion list. The SDK's
        // newer browser-specific registration API is outside this adapter's scope.
        guard options.excludedCredentialIDs.isEmpty else { throw VegaError.unsupportedOptions }

        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
            relyingPartyIdentifier: options.relyingPartyID
        )
        let request = provider.createCredentialRegistrationRequest(
            challenge: options.challenge,
            name: options.userName,
            userID: options.userID
        )
        request.displayName = options.userDisplayName
        request.userVerificationPreference = .required
        request.attestationPreference = .none
        // Request PRF capability at creation without deriving any key material.
        // Ordinary registration remains valid when the provider does not support PRF.
        request.prf = .checkForSupport

        let response = try await perform(request, kind: .registration)
        guard case let .registration(registration) = response else { throw VegaError.invalidResponse }
        return registration
    }

    public func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion {
        try Task.checkCancellation()
        guard operation == nil else { throw VegaError.busy }

        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
            relyingPartyIdentifier: options.relyingPartyID
        )
        let request = provider.createCredentialAssertionRequest(challenge: options.challenge)
        request.allowedCredentials = options.allowedCredentialIDs.map {
            ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0)
        }
        request.userVerificationPreference = .required

        let response = try await perform(request, kind: .authentication)
        guard case let .assertion(assertion) = response else { throw VegaError.invalidResponse }
        return assertion
    }

    public func authenticateWithPRF(
        _ options: VegaAuthenticationOptions, input: Data
    ) async throws -> VegaPasskeyPRFResult {
        try Task.checkCancellation()
        guard operation == nil else { throw VegaError.busy }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
            relyingPartyIdentifier: options.relyingPartyID
        )
        let request = provider.createCredentialAssertionRequest(challenge: options.challenge)
        request.allowedCredentials = options.allowedCredentialIDs.map {
            ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0)
        }
        request.userVerificationPreference = .required
        request.prf = .inputValues(
            .init(saltInput1: input, saltInput2: nil), perCredentialInputValues: nil
        )
        let response = try await perform(request, kind: .authenticationWithPRF)
        guard case let .prf(result) = response else { throw VegaError.invalidResponse }
        return result
    }

    private func perform(_ request: ASAuthorizationRequest, kind: RequestKind) async throws -> Response {
        let id = UUID()
        let response: Response
        do {
            response = try await withTaskCancellationHandler {
                try Task.checkCancellation()
                return try await withCheckedThrowingContinuation { continuation in
                    guard operation == nil else {
                        continuation.resume(throwing: VegaError.busy)
                        return
                    }
                    guard !Task.isCancelled else {
                        continuation.resume(throwing: CancellationError())
                        return
                    }
                    let controller = ASAuthorizationController(authorizationRequests: [request])
                    let current = Operation(
                        id: id,
                        controller: controller,
                        anchor: makePresentationAnchor(),
                        kind: kind,
                        continuation: continuation,
                        owner: self
                    )
                    operation = current
                    controller.delegate = self
                    controller.presentationContextProvider = self
                    controller.performRequests()
                }
            } onCancel: {
                Task { @MainActor [self] in
                    cancelOperation(id: id)
                }
            }
        } catch {
            try Task.checkCancellation()
            throw error
        }
        // Cancellation may race a terminal callback before the cancellation
        // handler's hop to the main actor. A cancelled caller still gets cancellation.
        try Task.checkCancellation()
        return response
    }

    private func cancelOperation(id: UUID) {
        guard let current = operation, current.id == id,
              let continuation = current.continuation else { return }
        current.continuation = nil
        continuation.resume(throwing: CancellationError())
        // cancel() promises a terminal delegate callback, but not synchronous UI
        // dismissal. Keep the busy slot and delegate/anchor ownership until then.
        current.controller.cancel()
    }

    private func finish(
        identity: ControllerIdentity,
        result: Result<Response, Error>
    ) {
        guard let current = operation, current.controller === identity.controller else { return }
        let continuation = current.continuation
        current.continuation = nil
        operation = nil
        current.controller.delegate = nil
        current.controller.presentationContextProvider = nil
        current.owner = nil
        continuation?.resume(with: result)
    }
}

@available(iOS 18.0, macOS 15.0, *)
extension ApplePasskeyProvider: ASAuthorizationControllerDelegate {
    nonisolated public func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        let identity = ControllerIdentity(controller: controller)
        Task { @MainActor [self] in
            complete(identity: identity, authorization: authorization)
        }
    }

    private func complete(identity: ControllerIdentity, authorization: ASAuthorization) {
        guard let current = operation, current.controller === identity.controller else { return }

        switch current.kind {
        case .registration:
            guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
                  !credential.credentialID.isEmpty,
                  !credential.rawClientDataJSON.isEmpty,
                  let attestation = credential.rawAttestationObject,
                  !attestation.isEmpty else {
                finish(identity: identity, result: .failure(VegaError.invalidResponse))
                return
            }
            finish(identity: identity, result: .success(.registration(VegaRegistration(
                credentialID: credential.credentialID,
                clientDataJSON: credential.rawClientDataJSON,
                attestationObject: attestation
            ))))

        case .authentication, .authenticationWithPRF:
            guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
                  !credential.credentialID.isEmpty,
                  !credential.rawClientDataJSON.isEmpty,
                  !credential.rawAuthenticatorData.isEmpty,
                  !credential.signature.isEmpty else {
                finish(identity: identity, result: .failure(VegaError.invalidResponse))
                return
            }
            let assertion = VegaAssertion(
                credentialID: credential.credentialID,
                clientDataJSON: credential.rawClientDataJSON,
                authenticatorData: credential.rawAuthenticatorData,
                signature: credential.signature,
                userID: credential.userID.isEmpty ? nil : credential.userID
            )
            switch current.kind {
            case .authenticationWithPRF:
                guard let output = credential.prf, output.first.bitCount == 256 else {
                    finish(identity: identity, result: .failure(VegaPasskeyPRFError.missingOutput))
                    return
                }
                finish(identity: identity, result: .success(.prf(VegaPasskeyPRFResult(
                    assertion: assertion, key: output.first
                ))))
            case .authentication:
                finish(identity: identity, result: .success(.assertion(assertion)))
            case .registration:
                finish(identity: identity, result: .failure(VegaError.invalidResponse))
            }
        }
    }

    nonisolated public func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithError error: Error
    ) {
        let identity = ControllerIdentity(controller: controller)
        Task { @MainActor [self] in
            let nativeError = error as NSError
            let resultError: Error
            if nativeError.domain == ASAuthorizationError.errorDomain,
               nativeError.code == ASAuthorizationError.canceled.rawValue {
                resultError = VegaError.cancelled
            } else {
                resultError = error
            }
            finish(identity: identity, result: .failure(resultError))
        }
    }
}

@available(iOS 18.0, macOS 15.0, *)
extension ApplePasskeyProvider: ASAuthorizationControllerPresentationContextProviding {
    nonisolated public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        let identity = ControllerIdentity(controller: controller)
        if Thread.isMainThread {
            return MainActor.assumeIsolated { anchor(for: identity) }
        }
        return DispatchQueue.main.sync {
            MainActor.assumeIsolated { anchor(for: identity) }
        }
    }

    private func anchor(for identity: ControllerIdentity) -> ASPresentationAnchor {
        // Only a live controller receives this delegate; retain its original
        // anchor for the complete flow, including cancellation dismissal.
        if let current = operation, current.controller === identity.controller {
            return current.anchor
        }
        return makePresentationAnchor()
    }
}
