import XCTest
@testable import VegakeyUI

@MainActor private final class PresenterHost: VegaAccountModalHost {
    var state: VegaNativeSnapshot
    var calls: [VegaAccountAction] = []
    var pending: CheckedContinuation<VegaAccountActionResult, Error>?
    init(_ state: VegaNativeSnapshot) { self.state = state }
    func getState() -> VegaAccountSnapshot { state.account }
    func getPresentation() -> VegaNativeSnapshot { state }
    func handle(_ action: VegaAccountAction) async throws -> VegaAccountActionResult {
        calls.append(action)
        return try await withCheckedThrowingContinuation { pending = $0 }
    }
    func finish(_ result: VegaAccountActionResult = .none) {
        let continuation = pending; pending = nil; continuation?.resume(returning: result)
    }
}
final class VegaPresenterTests: XCTestCase {
    @MainActor private func state() -> VegaNativeSnapshot {
        .init(contextId: "login-1", identity: .init(id: "account", label: "Account", method: .passkey,
            expiresAt: Date().addingTimeInterval(3600).timeIntervalSince1970 * 1000),
            capabilities: [.signIn, .signOut, .approveRequest, .denyRequest, .send, .refreshTransaction, .resumeTransaction, .acknowledgeTransaction],
            wallet: .init(id: "wallet", address: "address", network: .devnet, balance: "1"))
    }
    @MainActor private func settle() async { for _ in 0..<30 { await Task.yield() } }
    @MainActor func testSignInDefaultIsOneWeekAndStableAcrossRefreshAndNavigation() {
        let before = Date().timeIntervalSince1970 * 1000
        let host = PresenterHost(.init(contextId: "signed-out", capabilities: [.signIn]))
        let presenter = VegaAccountPresenter(host: host)
        let deadline = presenter.signInExpiresAt
        let week = Double(7 * 24 * 60 * 60 * 1000)
        XCTAssertGreaterThanOrEqual(deadline, before + week)
        XCTAssertLessThanOrEqual(deadline, Date().timeIntervalSince1970 * 1000 + week)
        presenter.refresh(configuration: .init())
        presenter.navigate(.email); presenter.navigate(.signIn)
        var config = presenter.configuration; config.appearance = .dark
        presenter.refresh(configuration: config)
        XCTAssertEqual(presenter.signInExpiresAt, deadline)
        XCTAssertNil(presenter.configuration.signInExpiresAt)
        XCTAssertNil(presenter.snapshot.identity)
        XCTAssertNil(presenter.snapshot.account.session)
    }
    @MainActor func testExplicitSignInExpiryIsPreservedWithoutProviderExpiry() {
        let host = PresenterHost(.init(contextId: "signed-out"))
        var config = VegaAccountModalConfiguration()
        config.signInExpiresAt = Date().addingTimeInterval(300).timeIntervalSince1970 * 1000
        let presenter = VegaAccountPresenter(host: host, configuration: config)
        XCTAssertEqual(presenter.signInExpiresAt, config.signInExpiresAt)
        presenter.refresh(configuration: config)
        XCTAssertEqual(presenter.signInExpiresAt, config.signInExpiresAt)
    }
    @MainActor func testConfirmedProviderExpiryOverridesDefaultAndRequestedDisplayExpiry() {
        let host = PresenterHost(state())
        var config = VegaAccountModalConfiguration()
        let presenter = VegaAccountPresenter(host: host, configuration: config)
        XCTAssertEqual(presenter.signInExpiresAt, host.state.identity?.expiresAt)
        // The displayed session expiry is authoritative even when the request deadline differs.
        for interval in [Double(60), Double(14 * 24 * 60 * 60)] {
            config.signInExpiresAt = Date().addingTimeInterval(interval).timeIntervalSince1970 * 1000
            presenter.refresh(configuration: config)
            XCTAssertEqual(presenter.signInExpiresAt, host.state.identity?.expiresAt)
        }
        host.state.identity?.expiresAt = nil
        host.state.account.session = .init(id: "session", account: .init(id: "account", address: "wallet", chain: "solana"),
            expiresAt: Date().addingTimeInterval(1800).timeIntervalSince1970 * 1000)
        presenter.refresh()
        XCTAssertEqual(presenter.signInExpiresAt, host.state.account.session?.expiresAt)
    }
    @MainActor func testNewRequestGetsNewDefaultWithoutRenewingItOnHostRefresh() async throws {
        let host = PresenterHost(.init(contextId: "signed-out"))
        let presenter = VegaAccountPresenter(host: host)
        let first = presenter.signInExpiresAt
        try await Task.sleep(nanoseconds: 2_000_000)
        var config = presenter.configuration; config.requestingOrigin = "https://another.example"
        presenter.refresh(configuration: config)
        let second = presenter.signInExpiresAt
        XCTAssertGreaterThan(second, first)
        host.state = state(); presenter.refresh()
        XCTAssertEqual(presenter.signInExpiresAt, host.state.identity?.expiresAt)
        host.state = .init(contextId: "signed-out"); presenter.refresh()
        XCTAssertEqual(presenter.signInExpiresAt, second)
    }
    @MainActor func testMalformedOrExpiredExplicitSignInDeadlineCannotApprove() async throws {
        for deadline in [Double.nan, Double.infinity, -Double.infinity, 8_640_000_000_000_001, 0, 1] {
            let host = PresenterHost(state())
            var config = VegaAccountModalConfiguration(actions: [.approveSignIn])
            config.signInExpiresAt = deadline
            let presenter = VegaAccountPresenter(host: host, configuration: config)
            XCTAssertTrue(presenter.isSignInExpired)
            presenter.perform(.approveSignIn(identity: try VegaUIJSON.encoded(host.state.identity!)))
            await settle()
            XCTAssertTrue(host.calls.isEmpty)
            // A malformed request never replaces the provider's actual session expiry.
            XCTAssertEqual(presenter.signInExpiresAt, host.state.identity?.expiresAt)
        }
    }
    @MainActor func testExpiredProviderSessionIsNeverReplacedByDefault() async throws {
        var value = state(); value.identity?.expiresAt = 1
        let host = PresenterHost(value)
        let presenter = VegaAccountPresenter(host: host, configuration: .init(actions: [.approveSignIn]))
        XCTAssertEqual(presenter.signInExpiresAt, 1)
        XCTAssertTrue(presenter.isSignInExpired)
        presenter.perform(.approveSignIn(identity: try VegaUIJSON.encoded(value.identity!)))
        await settle(); XCTAssertTrue(host.calls.isEmpty)
    }
    @MainActor func testSynchronousGuardPreventsDoubleCommand() async {
        let host = PresenterHost(state()); let presenter = VegaAccountPresenter(host: host)
        presenter.perform(.signOut); presenter.perform(.signOut)
        await settle(); XCTAssertEqual(host.calls, [.signOut])
        host.finish(); await settle(); XCTAssertFalse(presenter.isBusy)
    }
    @MainActor func testLogoutRetiresLateResultIncludingSameAccountRelogin() async {
        let host = PresenterHost(state()); let presenter = VegaAccountPresenter(host: host)
        presenter.perform(.signOut); await settle()
        host.state.contextId = "login-2"; presenter.refresh()
        host.finish(.grants([.init(id: "stale", accountId: "account", sessionId: "old", agentId: "agent", scopes: [], expiresAt: 100, createdAt: 1)]))
        await settle()
        XCTAssertEqual(presenter.snapshot.contextId, "login-2"); XCTAssertTrue(presenter.snapshot.grants.isEmpty)
        XCTAssertFalse(presenter.isBusy)
    }
    @MainActor func testChangedReviewCancelsOldApproval() async {
        let host = PresenterHost(state())
        var config = VegaAccountModalConfiguration()
        config.approvalReview = .init(requestId: "request-1", appName: "App", requestingOrigin: "https://app.example", subject: "account", expiresAt: Date().addingTimeInterval(300).timeIntervalSince1970 * 1000, content: .message(message: "first", purpose: "login"))
        let presenter = VegaAccountPresenter(host: host, configuration: config)
        presenter.perform(.approveRequest(config.approvalReview!), next: .completion); await settle()
        config.approvalReview?.requestId = "request-2"
        presenter.refresh(configuration: config); host.finish(); await settle()
        XCTAssertEqual(presenter.screen, .approval); XCTAssertFalse(presenter.isBusy)
        presenter.perform(.approveRequest(.init(requestId: "request-1", appName: "App", requestingOrigin: "https://app.example", subject: "account", expiresAt: 1, content: .message(message: "first", purpose: "login"))))
        await settle(); XCTAssertEqual(host.calls.count, 1)
    }
    @MainActor func testExpiredIdentityCannotApproveOrSend() async {
        var value = state(); value.identity?.expiresAt = 1
        let host = PresenterHost(value); let presenter = VegaAccountPresenter(host: host)
        presenter.perform(.native(.send(walletId: "wallet", recipient: "recipient", amount: "0.1", currency: "SOL")))
        await settle(); XCTAssertTrue(host.calls.isEmpty); XCTAssertNotNil(presenter.error)
    }
    @MainActor func testRetainedTransactionBlocksNewSendAndOnlyResumesExactOperation() async {
        var value = state(); value.transaction = .init(operationId: "op", kind: .transfer, status: .unknown, canResume: true)
        let host = PresenterHost(value); let presenter = VegaAccountPresenter(host: host)
        presenter.perform(.native(.send(walletId: "wallet", recipient: "recipient", amount: "0.1", currency: "SOL")))
        presenter.perform(.native(.resumeTransaction(operationId: "different")))
        await settle(); XCTAssertTrue(host.calls.isEmpty)
        presenter.perform(.native(.resumeTransaction(operationId: "op"))); await settle()
        XCTAssertEqual(host.calls, [.native(.resumeTransaction(operationId: "op"))]); host.finish(); await settle()
        presenter.perform(.native(.acknowledgeTransaction(operationId: "op", signature: nil)))
        await settle(); XCTAssertEqual(host.calls.count, 1)
    }
    @MainActor func testResultCannotPublishUnownedIdentity() async {
        let host = PresenterHost(.init(contextId: "signed-out", capabilities: [.signIn]))
        let presenter = VegaAccountPresenter(host: host)
        presenter.perform(.signIn); await settle(); host.finish(.presentation(state())); await settle()
        XCTAssertFalse(presenter.hasIdentity); XCTAssertEqual(presenter.snapshot.contextId, "signed-out")
    }
    @MainActor func testCancelWaitingSuppressesNonCooperativeCompletion() async {
        let host = PresenterHost(state()); let presenter = VegaAccountPresenter(host: host)
        presenter.perform(.signOut, next: .completion); await settle()
        presenter.cancel(); host.finish(); await settle()
        XCTAssertNotEqual(presenter.screen, .completion); XCTAssertFalse(presenter.isBusy)
    }
    @MainActor func testAuthPhaseRoutesWithoutInventedSuccess() async {
        var value = VegaNativeSnapshot(contextId: "signed-out", capabilities: [.sendEmail], auth: .init(step: .identifier, mode: .signIn))
        let host = PresenterHost(value); let presenter = VegaAccountPresenter(host: host)
        presenter.navigate(.email); presenter.perform(.native(.sendEmail(email: "a@example.com")))
        await settle()
        value.auth?.step = .verification
        value.emailChallenge = .init(id: "code", email: "a@example.com", expiresAt: Date().addingTimeInterval(30).timeIntervalSince1970 * 1000)
        host.state = value; host.finish(); await settle()
        XCTAssertEqual(presenter.screen, .emailVerification)
        XCTAssertNil(presenter.snapshot.completion)
    }
    @MainActor func testClosedProviderCannotRetainAuthenticatedControls() async {
        var value = state(); value.account.status = .closed
        let host = PresenterHost(value); let presenter = VegaAccountPresenter(host: host)
        XCTAssertFalse(presenter.hasIdentity); XCTAssertFalse(presenter.supports(.signOut))
        presenter.perform(.signOut); await settle(); XCTAssertTrue(host.calls.isEmpty)
    }
    @MainActor func testExpiredApprovalRetiresNonCooperativeSuccess() async {
        let host = PresenterHost(state()); var config = VegaAccountModalConfiguration()
        config.approvalReview = .init(requestId: "short", appName: "App", requestingOrigin: "https://app.example", subject: "account", expiresAt: Date().addingTimeInterval(0.1).timeIntervalSince1970 * 1000, content: .message(message: "hello", purpose: "login"))
        let presenter = VegaAccountPresenter(host: host, configuration: config)
        presenter.perform(.approveRequest(config.approvalReview!), next: .completion); await settle()
        try? await Task.sleep(nanoseconds: 120_000_000)
        presenter.refresh(); host.finish(); await settle()
        XCTAssertFalse(presenter.isBusy); XCTAssertNotEqual(presenter.screen, .completion)
    }

    @MainActor func testOptionalPasskeyCompletionLeavesSetup() async {
        var value = state()
        value.auth = .init(step: .createPasskey, mode: .signIn, screen: .passkeySetup, supportedActions: ["skipPasskey"])
        let host = PresenterHost(value); let presenter = VegaAccountPresenter(host: host)
        XCTAssertEqual(presenter.screen, .passkeySetup)
        presenter.perform(.native(.auth(.skipPasskey))); await settle()
        host.state.auth?.step = .complete; host.state.auth?.screen = nil
        host.finish(); await settle()
        XCTAssertEqual(presenter.screen, .account)
    }
    @MainActor func testPendingReviewTakesPriorityAfterAuthentication() async {
        let host = PresenterHost(state()); var config = VegaAccountModalConfiguration(mode: .account)
        config.initialScreen = .account
        config.approvalReview = .init(requestId: "review", appName: "App", requestingOrigin: "https://app.example", subject: "account", expiresAt: Date().addingTimeInterval(300).timeIntervalSince1970 * 1000, content: .message(message: "hello", purpose: "login"))
        let presenter = VegaAccountPresenter(host: host, configuration: config)
        XCTAssertEqual(presenter.screen, .approval)
        presenter.navigate(.signIn)
        host.state.contextId = "login-2"; presenter.refresh()
        XCTAssertEqual(presenter.screen, .approval)
    }

    @MainActor func testAgentReviewReplacementRetiresPendingDecision() async {
        let request = VegaNativeAgentRequest(id: "request", name: "Agent", publicKey: "public-key")
        let review = VegaNativeAgentReview(id: "review-A", identityId: "account", requestId: "request", agent: request, policyBase64: "policy-A", network: "devnet", vault: "vault", policy: .object([:]))
        var value = state()
        value.agent = .init(phase: .review, supportedActions: ["approve"], selectedRequest: request, review: review)
        let host = PresenterHost(value); let presenter = VegaAccountPresenter(host: host)
        presenter.perform(.native(.agent(.approve(review: review, uncappedAcknowledged: false))), next: .completion)
        await settle(); XCTAssertEqual(host.calls.count, 1)
        host.state.agent?.review = .init(id: "review-B", identityId: "account", requestId: "request", agent: request, policyBase64: "policy-B", network: "devnet", vault: "vault", policy: .object([:]))
        presenter.refresh(); host.finish(); await settle()
        XCTAssertFalse(presenter.isBusy); XCTAssertNotEqual(presenter.screen, .completion)
        XCTAssertEqual(presenter.snapshot.agent?.review?.id, "review-B")
    }

    @MainActor func testClosedProviderRejectsNativeAuthentication() async {
        var value = VegaNativeSnapshot(contextId: "closed", auth: .init(step: .identifier, mode: .signIn, supportedActions: ["signInWithPasskey"]))
        value.account.status = .closed
        let host = PresenterHost(value); let presenter = VegaAccountPresenter(host: host)
        presenter.perform(.native(.auth(.signInWithPasskey))); await settle()
        XCTAssertTrue(host.calls.isEmpty)
    }
    @MainActor func testLoadingImmediatelyHidesAndBlocksApproval() async {
        let host = PresenterHost(state()); var config = VegaAccountModalConfiguration()
        config.approvalReview = .init(requestId: "loading", appName: "App", requestingOrigin: "https://app.example", subject: "account", expiresAt: Date().addingTimeInterval(300).timeIntervalSince1970 * 1000, content: .message(message: "hello", purpose: "login"))
        let presenter = VegaAccountPresenter(host: host, configuration: config)
        host.state.isLoading = true; presenter.refresh()
        XCTAssertEqual(presenter.screen, .loading)
        presenter.perform(.approveRequest(config.approvalReview!)); await settle()
        XCTAssertTrue(host.calls.isEmpty)
    }

}
