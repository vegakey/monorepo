import XCTest
import Combine
import Vegakey
@testable import VegakeyUI

@MainActor private final class StoreTransport: VegaAccountTransport {
    var calls: [String] = []
    var body: VegaJSON?
    var handle: @MainActor (String) async throws -> VegaJSON = { _ in .null }
    func request(_ path: String, method: String, body: VegaJSON?) async throws -> VegaJSON {
        calls.append(path); self.body = body
        return try await handle(path)
    }
    func reset() {}
}

@MainActor private final class StorePasskeys: VegaAccountPasskeys {
    var onAuthenticate: (@MainActor () async throws -> Void)?
    func register(_ options: VegaJSON) async throws -> VegaJSON { assertion() }
    func authenticate(_ options: VegaJSON) async throws -> VegaJSON {
        try await onAuthenticate?()
        return assertion()
    }
    private func assertion() -> VegaJSON {
        let data = Data(#"{"type":"webauthn.get","origin":"https://example.com","challenge":"challenge"}"#.utf8)
        let encoded = data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return .object(["id": .string("credential"), "rawId": .string("credential"), "type": .string("public-key"),
            "response": .object(["authenticatorData": .string("data"), "clientDataJSON": .string(encoded), "signature": .string("proof")]),
            "clientExtensionResults": .object([:])])
    }
}

final class VegaAccountStoreTests: XCTestCase {
    private func session(_ id: String = "account") -> VegaJSON {
        .object(["user": .object(["id": .string(id), "name": .string("Account"), "email": .null]),
            "expiresAt": .number((Date().addingTimeInterval(3600).timeIntervalSince1970 * 1000).rounded(.down))])
    }
    private func wallet() -> VegaJSON {
        .object(["status": .string("ready"), "wallet": .object([
            "accountId": .string("account"), "passkeyId": .string("root"), "credentialId": .string("credential"),
            "programAddress": .string("program"), "walletAddress": .string("wallet"), "address": .string("vault"),
            "genesisHash": .string("genesis"), "network": .string("devnet"),
            "rpId": .string("example.com"), "origins": .array([.string("https://example.com")])])])
    }
    private func options() -> VegaJSON {
        .object(["operationId": .string("operation"), "publicKey": .object([
            "challenge": .string("challenge"), "rpId": .string("example.com"), "userVerification": .string("required"),
            "allowCredentials": .array([.object(["id": .string("credential"), "type": .string("public-key")])])])])
    }
    @MainActor private func make(_ transport: StoreTransport, _ passkeys: StorePasskeys, automaticWallet: Bool = false) throws -> VegaAccountClient {
        let config = try VegaAccountConfiguration(apiURL: URL(string: "https://api.example.com/api/v1/account")!,
            relyingPartyID: "example.com", automaticallyConnectWallet: automaticWallet)
        return VegaAccountClient(configuration: config, transport: transport, passkeys: passkeys)
    }
    @MainActor private func settle() async { for _ in 0..<150 { await Task.yield() } }
    @MainActor private func ready(_ transport: StoreTransport, _ passkeys: StorePasskeys) throws -> VegaAccountClient {
        let stableSession = session()
        transport.handle = { path in
            if path == "session" { return stableSession }
            if path.hasPrefix("wallet?") || path == "wallet/connect" { return self.wallet() }
            if path == "wallet/connect-options" || path == "wallet/send-options" { return self.options() }
            if path.hasPrefix("wallet/balance?") { return .object(["address": .string("vault"), "network": .string("devnet"), "lamports": .string("9007199254740993")]) }
            if path.hasPrefix("wallet/send?") { return .object(["status": .string("none")]) }
            if path == "sign-out" { return .object(["status": .bool(true)]) }
            return .object(["verified": .bool(true)])
        }
        return try make(transport, passkeys)
    }

    @MainActor func testExactDecimalConversionAndLimits() throws {
        XCTAssertEqual(try VegaAccountStore.lamports(fromSOL: "0.000000001"), "1")
        XCTAssertEqual(try VegaAccountStore.lamports(fromSOL: "9007199.254740993"), "9007199254740993")
        XCTAssertEqual(try VegaAccountStore.lamports(fromSOL: "18446744073.709551615"), String(UInt64.max))
        XCTAssertEqual(try VegaAccountStore.sol(fromLamports: "9007199254740993"), "9007199.254740993")
        XCTAssertEqual(try VegaAccountStore.sol(fromLamports: "0"), "0")
        for invalid in ["0", "-1", "+1", ".1", "1.", " 1", "1e2", "1,2", "0.0000000001", "18446744073.709551616"] {
            XCTAssertThrowsError(try VegaAccountStore.lamports(fromSOL: invalid), invalid)
        }
    }

    @MainActor func testRestorePublishesIdentityWithoutInventingOnchainAccountOrCapabilities() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys), store = VegaAccountStore(client: client)
        let existing = transport.handle
        transport.handle = { path in
            if path.hasPrefix("wallet?") { return .object(["status": .string("unbound")]) }
            return try await existing(path)
        }
        let presenter = VegaAccountPresenter(host: store)
        presenter.perform(.restore)
        await settle()
        XCTAssertFalse(presenter.isBusy)
        XCTAssertEqual(store.state.status, .signedIn)
        XCTAssertEqual(presenter.snapshot.identity?.id, "account")
        XCTAssertEqual(presenter.screen, .account)
        XCTAssertNil(presenter.snapshot.account.session)
        XCTAssertNil(presenter.snapshot.wallet)
        XCTAssertFalse(presenter.supports(.sendEmail))
        XCTAssertFalse(presenter.supports(.grantAgentAccess))
        XCTAssertFalse(presenter.supports(.approvePayment))
        XCTAssertFalse(presenter.supports(.send))
        presenter.close(); store.close(); client.close()
    }

    @MainActor func testRestoreDiscoversWalletBalanceAndRecoveryWithoutPasskeyApproval() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys), store = VegaAccountStore(client: client)
        let existing = transport.handle
        transport.handle = { path in
            if path.hasPrefix("wallet/send?") {
                return .object(["operationId": .string("saved"), "status": .string("confirmed"), "signature": .string("signature")])
            }
            return try await existing(path)
        }
        passkeys.onAuthenticate = { XCTFail("Restoring must not start a new approval") }
        let presenter = VegaAccountPresenter(host: store)
        presenter.perform(.restore)
        await settle()
        XCTAssertFalse(presenter.isBusy)
        XCTAssertNil(presenter.error)
        XCTAssertEqual(presenter.snapshot.wallet?.address, "vault")
        XCTAssertEqual(presenter.snapshot.wallet?.balance, "9007199.254740993")
        XCTAssertEqual(presenter.snapshot.transaction?.operationId, "saved")
        XCTAssertTrue(presenter.supports(.acknowledgeTransaction))
        XCTAssertFalse(transport.calls.contains("wallet/connect-options"))
        presenter.close(); store.close(); client.close()
    }

    @MainActor func testSendUsesExactSOLWireAmountAndRequiresMatchingAcknowledgement() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys)
        _ = try await client.restore(); _ = try await client.wallet.getWallet()
        let store = VegaAccountStore(client: client), presenter = VegaAccountPresenter(host: store)
        let existing = transport.handle
        var submitted = false
        transport.handle = { path in
            if path == "wallet/send-options" {
                XCTAssertEqual(transport.body?["amount"]?.string, "0.1")
                XCTAssertEqual(transport.body?["recipient"]?.string, "recipient")
                return self.options()
            }
            if path == "wallet/send" { submitted = true }
            if path == "wallet/send" || (path.hasPrefix("wallet/send?") && submitted) {
                return .object(["operationId": .string("operation"), "status": .string("confirmed"), "signature": .string("signature")])
            }
            if path == "wallet/send/acknowledge" {
                return .object(["operationId": .string("operation"), "status": .string("acknowledged")])
            }
            return try await existing(path)
        }
        presenter.perform(.native(.send(walletId: "vault", recipient: "recipient", amount: "00.1000", currency: "SOL")))
        await settle()
        XCTAssertTrue(submitted)
        XCTAssertFalse(presenter.isBusy)
        XCTAssertEqual(presenter.snapshot.transaction?.signature, "signature")
        do { _ = try await store.handle(.native(.acknowledgeTransaction(operationId: "other", signature: "signature"))); XCTFail("Accepted stale acknowledgement") }
        catch { XCTAssertEqual((error as? VegaModalError)?.code, "STALE_OPERATION") }
        presenter.perform(.native(.acknowledgeTransaction(operationId: "operation", signature: "signature")))
        await settle()
        XCTAssertNil(presenter.snapshot.transaction)
        presenter.close(); store.close(); client.close()
    }

    @MainActor func testSignInDoesNotCancelItsOwnIdentityAndWalletNotifications() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let stableSession = session()
        var walletGate: CheckedContinuation<VegaJSON, Error>?
        var walletReads = 0
        transport.handle = { path in
            if path == "session" { return stableSession }
            if path.hasPrefix("wallet?") {
                walletReads += 1
                if walletReads == 1 { return try await withCheckedThrowingContinuation { walletGate = $0 } }
                return self.wallet()
            }
            if path == "wallet/connect-options" { return self.options() }
            if path == "wallet/connect" { return self.wallet() }
            if path.hasPrefix("wallet/balance?") { return .object(["address": .string("vault"), "network": .string("devnet"), "lamports": .string("1")]) }
            if path.hasPrefix("wallet/send?") { return .object(["status": .string("none")]) }
            return .object(["verified": .bool(true)])
        }
        let client = try make(transport, passkeys, automaticWallet: true)
        let store = VegaAccountStore(client: client), presenter = VegaAccountPresenter(host: store)
        presenter.perform(.native(.auth(.signInWithPasskey)))
        await settle()
        XCTAssertNotNil(walletGate)
        XCTAssertEqual(presenter.snapshot.identity?.id, "account")
        XCTAssertTrue(presenter.isBusy, "Identity acquisition must not cancel its own authentication")
        walletGate?.resume(returning: wallet()); walletGate = nil
        await settle()
        XCTAssertFalse(presenter.isBusy)
        XCTAssertNil(presenter.error)
        XCTAssertEqual(presenter.snapshot.wallet?.address, "vault")
        XCTAssertEqual(presenter.snapshot.wallet?.balance, "0.000000001")
        XCTAssertEqual(presenter.screen, .account)
        presenter.close(); store.close(); client.close()
    }

    @MainActor func testSignupLoadsWalletAndBalanceThroughTheSDK() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys), store = VegaAccountStore(client: client)
        let presenter = VegaAccountPresenter(host: store)
        presenter.perform(.native(.auth(.createAccountWithPasskey)))
        await settle()
        XCTAssertFalse(presenter.isBusy)
        XCTAssertNil(presenter.error)
        XCTAssertEqual(presenter.snapshot.identity?.id, "account")
        XCTAssertEqual(presenter.snapshot.wallet?.balance, "9007199.254740993")
        presenter.close(); store.close(); client.close()
    }

    @MainActor func testWalletSetupKeepsItsOwnOperationAndLoadsExactBalance() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys)
        _ = try await client.restore()
        let store = VegaAccountStore(client: client), presenter = VegaAccountPresenter(host: store)
        let context = presenter.snapshot.contextId
        presenter.perform(.native(.setupWallet))
        await settle()
        XCTAssertFalse(presenter.isBusy)
        XCTAssertNil(presenter.error)
        XCTAssertEqual(presenter.snapshot.contextId, context)
        XCTAssertEqual(presenter.snapshot.wallet?.balance, "9007199.254740993")
        XCTAssertTrue(presenter.supports(.send))
        XCTAssertTrue(transport.calls.contains { $0.hasPrefix("wallet/send?") })
        presenter.close(); store.close(); client.close()
    }

    @MainActor func testLogoutDuringWalletSetupCancelsStaleSubmission() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys)
        _ = try await client.restore()
        let store = VegaAccountStore(client: client), presenter = VegaAccountPresenter(host: store)
        var prompt: CheckedContinuation<Void, Error>?
        passkeys.onAuthenticate = { try await withCheckedThrowingContinuation { prompt = $0 } }
        presenter.perform(.native(.setupWallet))
        await settle()
        XCTAssertNotNil(prompt)
        try await client.signOut()
        XCTAssertFalse(presenter.isBusy)
        XCTAssertNil(presenter.snapshot.identity)
        prompt?.resume(); prompt = nil
        await settle()
        XCTAssertFalse(transport.calls.contains("wallet/connect"))
        XCTAssertNil(presenter.snapshot.wallet)
        presenter.close(); store.close(); client.close()
    }

    @MainActor func testPresenterCancellationPropagatesToCoreAndStoreCloseLeavesClientOpen() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        var cancelled = false
        transport.handle = { _ in
            do { try await Task.sleep(nanoseconds: 30_000_000_000); return .null }
            catch { cancelled = true; throw error }
        }
        let client = try make(transport, passkeys), store = VegaAccountStore(client: client)
        let presenter = VegaAccountPresenter(host: store)
        presenter.perform(.signIn)
        await settle()
        presenter.cancel()
        await settle()
        XCTAssertTrue(cancelled)
        XCTAssertTrue(client.getState().pendingOperations.isEmpty)
        store.close()
        XCTAssertEqual(store.getState().status, .closed)
        XCTAssertEqual(client.getState().status, .signedOut)
        let stableSession = session()
        transport.handle = { _ in stableSession }
        _ = try await client.restore()
        XCTAssertEqual(client.getState().status, .signedIn)
        XCTAssertEqual(store.state.status, .signedOut, "A closed store must detach its SDK hooks")
        presenter.close(); client.close()
    }

    @MainActor func testReentrantPublishedObserverCannotLeaveAClosedClientSignedIn() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys), store = VegaAccountStore(client: client)
        let presenter = VegaAccountPresenter(host: store)
        var closed = false
        let observer = store.$state.sink { value in
            if value.status == .signedIn && !closed { closed = true; client.close() }
        }
        presenter.perform(.signIn)
        await settle()
        XCTAssertTrue(closed)
        XCTAssertEqual(store.state.status, .closed)
        XCTAssertEqual(presenter.snapshot.account.status, .closed)
        XCTAssertNil(presenter.snapshot.identity)
        XCTAssertFalse(presenter.isBusy)
        observer.cancel(); presenter.close(); store.close()
    }

    @MainActor func testSameAccountReloginRetiresPendingWalletWork() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys)
        _ = try await client.restore(); _ = try await client.wallet.getWallet()
        let store = VegaAccountStore(client: client), presenter = VegaAccountPresenter(host: store)
        let originalContext = presenter.snapshot.contextId
        var gate: CheckedContinuation<VegaJSON, Error>?
        let existing = transport.handle
        transport.handle = { path in
            if path.hasPrefix("wallet/balance?") { return try await withCheckedThrowingContinuation { gate = $0 } }
            return try await existing(path)
        }
        presenter.perform(.native(.refreshWallet(walletId: "vault")))
        await settle()
        XCTAssertNotNil(gate)
        try await client.signOut()
        _ = try await client.restore()
        XCTAssertNotEqual(presenter.snapshot.contextId, originalContext)
        XCTAssertEqual(presenter.snapshot.identity?.id, "account")
        let newContext = presenter.snapshot.contextId
        gate?.resume(returning: .object(["address": .string("vault"), "network": .string("devnet"), "lamports": .string("1")]))
        gate = nil
        await settle()
        XCTAssertEqual(presenter.snapshot.contextId, newContext)
        XCTAssertFalse(presenter.isBusy)
        XCTAssertNil(presenter.snapshot.wallet)
        XCTAssertNil(store.balance)
        presenter.close(); store.close(); client.close()
    }

    @MainActor func testResetErrorClearsAdapterBalanceAndCoreWalletErrors() async throws {
        let transport = StoreTransport(), passkeys = StorePasskeys()
        let client = try ready(transport, passkeys)
        _ = try await client.restore(); _ = try await client.wallet.getWallet()
        let store = VegaAccountStore(client: client)
        let existing = transport.handle
        transport.handle = { path in
            if path.hasPrefix("wallet/balance?") { throw VegaAccountError(code: "balance_failed", message: "Balance unavailable") }
            return try await existing(path)
        }
        do { _ = try await store.handle(.native(.refreshWallet(walletId: "vault"))); XCTFail("Expected balance failure") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "balance_failed") }
        XCTAssertEqual(store.getPresentation().wallet?.error, "Balance unavailable")
        XCTAssertNotNil(store.walletState.error)
        _ = try await store.handle(.resetError)
        XCTAssertNil(store.getPresentation().wallet?.error)
        XCTAssertNil(store.getState().error)
        XCTAssertNil(store.walletState.error)
        store.close(); client.close()
    }
}
