import Foundation
@preconcurrency import XCTest
@testable import VegakeyAccountCore

final class WalletClientTests: XCTestCase {
    @MainActor private final class Transport: VegaAccountTransport {
        struct Call { let path: String; let method: String; let body: VegaJSON? }
        var calls: [Call] = []
        var handle: @MainActor (Call) async throws -> VegaJSON = { _ in .null }
        func request(_ path: String, method: String, body: VegaJSON?) async throws -> VegaJSON {
            let call = Call(path: path, method: method, body: body); calls.append(call)
            return try await handle(call)
        }
        func reset() {}
        func cancelPendingRequests() {}
    }
    @MainActor private final class Passkeys: VegaAccountPasskeys {
        var authentications: [VegaJSON] = []
        var onAuthenticate: (@MainActor () -> Void)?
        var authenticateAction: (@MainActor () async throws -> Void)?
        var response: VegaJSON
        init(response: VegaJSON) { self.response = response }
        func register(_ options: VegaJSON) async throws -> VegaJSON { XCTFail("Wallet must never create a replacement passkey"); return .null }
        func authenticate(_ options: VegaJSON) async throws -> VegaJSON {
            authentications.append(options); onAuthenticate?()
            try await authenticateAction?()
            return response
        }
    }
    private final class Identity { var id = "account" }
    @MainActor private func wallet(status: String = "ready", address: String = "vault") -> VegaJSON {
        .object(["status": .string(status), "wallet": .object([
            "accountId": .string("account"), "passkeyId": .string("root"), "credentialId": .string("credential"),
            "programAddress": .string("program"), "walletAddress": .string("wallet"), "address": .string(address),
            "genesisHash": .string("genesis"), "network": .string("devnet"),
            "rpId": .string("example.com"), "origins": .array([.string("https://example.com")])])])
    }
    @MainActor private func options(credential: String = "credential", operation: String = "op") -> VegaJSON {
        .object(["operationId": .string(operation), "publicKey": .object([
            "challenge": .string("challenge"), "rpId": .string("example.com"), "userVerification": .string("required"),
            "allowCredentials": .array([.object(["id": .string(credential), "type": .string("public-key")])])])])
    }
    @MainActor private func assertion(credential: String = "credential") -> VegaJSON {
        let data = Data(#"{"type":"webauthn.get","origin":"https://example.com","challenge":"challenge"}"#.utf8)
        let encoded = data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return .object(["id": .string(credential), "rawId": .string(credential), "type": .string("public-key"),
            "response": .object(["authenticatorData": .string("data"), "clientDataJSON": .string(encoded), "signature": .string("proof")]),
            "clientExtensionResults": .object([:])])
    }
    @MainActor private func transaction(_ status: String, operation: String = "op") -> VegaJSON {
        .object(["operationId": .string(operation), "status": .string(status), "signature": .string(status == "confirmed" ? "signature" : "")])
    }
    @MainActor private func client(_ transport: Transport, _ passkeys: Passkeys, identity: Identity = Identity(),
                        attempts: Int = 2, sleep: @escaping @MainActor (UInt64) async throws -> Void = { _ in }) -> VegaWalletClient {
        VegaWalletClient(transport: transport, passkeys: passkeys, relyingPartyID: "example.com", expectedOrigin: "https://example.com",
            validateSession: { identity.id }, polling: .init(intervalNanoseconds: 0, maximumAttempts: attempts), sleep: sleep)
    }

    @MainActor func testConnectUsesSupportedInventoryAndExactCredential() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        transport.handle = { call in
            switch call.path {
            case "wallet?expectedAccountId=account": return .object(["status": .string("unbound")])
            case "passkeys": return .array([
                .object(["id": .string("unsupported"), "credentialId": .string("other"), "algorithm": .string("other")]),
                .object(["id": .string("numeric-is-not-inventory"), "credentialId": .string("credential"), "algorithm": .number(-7)]),
                .object(["id": .string("root"), "credentialId": .string("credential"), "algorithm": .string("es256")])])
            case "wallet/connect-options":
                XCTAssertEqual(call.body?["passkeyId"]?.string, "root"); return self.options()
            case "wallet/connect": return self.wallet()
            default: XCTFail("Unexpected \(call.path)"); return .null
            }
        }
        let client = client(transport, passkeys)
        let connected = try await client.connect(credentialId: "credential")
        XCTAssertEqual(connected.address, "vault")
        XCTAssertEqual(passkeys.authentications.count, 1)
        XCTAssertTrue(client.getState().pendingOperations.isEmpty)
    }

    @MainActor func testRejectsDifferentRootOptionsBeforeNativePrompt() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        transport.handle = { call in call.path.hasPrefix("wallet?") ? self.wallet() : self.options(credential: "other") }
        let client = client(transport, passkeys)
        do { _ = try await client.connect(); XCTFail("Expected root mismatch") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "wallet_root_mismatch") }
        XCTAssertTrue(passkeys.authentications.isEmpty)
        XCTAssertFalse(transport.calls.contains { $0.path == "wallet/connect" })
    }

    @MainActor func testIdentitySwitchDuringPasskeyNeverSubmits() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion()), identity = Identity()
        transport.handle = { call in call.path.hasPrefix("wallet?") ? self.wallet() : self.options() }
        passkeys.onAuthenticate = { identity.id = "another-account" }
        let client = client(transport, passkeys, identity: identity)
        do { _ = try await client.connect(); XCTFail("Expected stale account") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "account_changed") }
        XCTAssertFalse(transport.calls.contains { $0.path == "wallet/connect" })
        XCTAssertNil(client.getState().wallet)
        XCTAssertTrue(client.getState().pendingOperations.isEmpty)
    }

    @MainActor func testLostConnectResponseRecoversWithoutAnotherPrepareOrAssertion() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        var submitted = false
        transport.handle = { call in
            if call.path.hasPrefix("wallet?") { return self.wallet(status: submitted ? "ready" : "approval_required") }
            if call.path == "wallet/connect-options" { return self.options() }
            if call.path == "wallet/connect" { submitted = true; throw URLError(.networkConnectionLost) }
            XCTFail("Unexpected \(call.path)"); return .null
        }
        let client = client(transport, passkeys)
        do { _ = try await client.connect(); XCTFail("Expected lost response") } catch {}
        XCTAssertEqual(client.getState().pendingOperations.first?.operationId, "op")
        let recovered = try await client.connect()
        XCTAssertEqual(recovered.address, "vault")
        XCTAssertEqual(transport.calls.filter { $0.path == "wallet/connect-options" }.count, 1)
        XCTAssertEqual(passkeys.authentications.count, 1)
    }

    @MainActor func testDefinitiveFreshApprovalClearsUncertainConnectionForNextExplicitConnect() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        var submissions = 0
        transport.handle = { call in
            if call.path.hasPrefix("wallet?") { return self.wallet(status: "approval_required") }
            if call.path == "wallet/connect-options" { return self.options() }
            if call.path == "wallet/connect" {
                submissions += 1
                if submissions == 1 { throw URLError(.networkConnectionLost) }
                return self.wallet()
            }
            XCTFail("Unexpected \(call.path)"); return .null
        }
        let client = client(transport, passkeys)
        do { _ = try await client.connect(); XCTFail("Expected lost response") } catch {}
        XCTAssertEqual(client.getState().pendingOperations.count, 1)
        do { _ = try await client.connect(); XCTFail("Expected fresh approval request") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "wallet_approval_required") }
        XCTAssertTrue(client.getState().pendingOperations.isEmpty)
        XCTAssertEqual(client.getState().wallet?.credentialId, "credential")
        XCTAssertEqual(passkeys.authentications.count, 1)
        let result = try await client.connect()
        XCTAssertEqual(result.credentialId, "credential")
        XCTAssertEqual(passkeys.authentications.count, 2)
        XCTAssertEqual(transport.calls.filter { $0.path == "wallet/connect-options" }.count, 2)
    }

    @MainActor func testLostTransferResponseRetainsExactOperationAndBlocksDuplicatePrepare() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        var submitted = false
        transport.handle = { call in
            if call.path.hasPrefix("wallet?") { return self.wallet() }
            if call.path == "wallet/send?expectedAccountId=account" { return .object(["status": .string("none")]) }
            if call.path == "wallet/send-options" { return self.options() }
            if call.path == "wallet/send" { submitted = true; throw URLError(.networkConnectionLost) }
            if call.path == "wallet/send?expectedAccountId=account&operationId=op" { return self.transaction("pending") }
            if call.path == "wallet/send/reconcile" {
                XCTAssertTrue(submitted); XCTAssertEqual(call.body?["operationId"]?.string, "op")
                return self.transaction("confirmed")
            }
            XCTFail("Unexpected \(call.path)"); return .null
        }
        let client = client(transport, passkeys)
        _ = try await client.getWallet()
        do { _ = try await client.sendSol(recipient: "recipient", amount: "0.1"); XCTFail("Expected lost response") } catch {}
        XCTAssertEqual(client.getState().pendingTransaction?.operationId, "op")
        XCTAssertEqual(client.getState().pendingTransaction?.status, .uncertain)
        client.resetError()
        XCTAssertNil(client.getState().error)
        XCTAssertEqual(client.getState().pendingTransaction?.operationId, "op")
        do { _ = try await client.sendSol(recipient: "recipient", amount: "0.1"); XCTFail("Expected duplicate block") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "wallet_action_pending") }
        let recovered = try await client.getPendingTransaction()
        XCTAssertEqual(recovered?.signature, "signature")
        XCTAssertEqual(transport.calls.filter { $0.path == "wallet/send-options" }.count, 1)
        XCTAssertEqual(transport.calls.filter { $0.path == "wallet/send" }.count, 1)
        XCTAssertEqual(passkeys.authentications.count, 1)
    }

    @MainActor func testPendingWalletPollRejectsChangedBindingWithoutPreparing() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        var reads = 0
        transport.handle = { call in
            XCTAssertTrue(call.path.hasPrefix("wallet?")); reads += 1
            return self.wallet(status: reads == 1 ? "pending" : "ready", address: reads == 1 ? "vault" : "changed")
        }
        let client = client(transport, passkeys)
        do { _ = try await client.connect(); XCTFail("Expected binding mismatch") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "wallet_binding_changed") }
        XCTAssertEqual(client.getState().wallet?.address, "vault")
        XCTAssertTrue(passkeys.authentications.isEmpty)
        XCTAssertEqual(reads, 2)
    }

    @MainActor func testBalancePreservesDecimalLamportsBeyondDoublePrecision() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        transport.handle = { call in
            if call.path.hasPrefix("wallet?") { return self.wallet() }
            return .object(["address": .string("vault"), "network": .string("devnet"), "lamports": .string("18446744073709551615")])
        }
        let client = client(transport, passkeys)
        _ = try await client.getWallet()
        let balance = try await client.getBalance()
        XCTAssertEqual(balance, "18446744073709551615")
    }

    @MainActor func testCancelledPollRetainsSubmittedTransfer() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        transport.handle = { call in
            if call.path.hasPrefix("wallet?") { return self.wallet() }
            if call.path.hasPrefix("wallet/send?") { return .object(["status": .string("none")]) }
            if call.path == "wallet/send-options" { return self.options() }
            return self.transaction("pending")
        }
        let client = client(transport, passkeys, sleep: { _ in throw CancellationError() })
        _ = try await client.getWallet()
        do { _ = try await client.sendSol(recipient: "recipient", amount: "1"); XCTFail("Expected cancellation") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(client.getState().pendingTransaction?.operationId, "op")
        XCTAssertEqual(client.getState().pendingTransaction?.status, .pending)
    }

    @MainActor func testPendingPollStopsAtConfiguredBudgetWithoutPreparingAgain() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        var sleepCount = 0
        transport.handle = { call in
            if call.path.hasPrefix("wallet?") { return self.wallet() }
            if call.path == "wallet/send?expectedAccountId=account" { return .object(["status": .string("none")]) }
            if call.path == "wallet/send-options" { return self.options() }
            return self.transaction("pending")
        }
        let client = client(transport, passkeys, attempts: 3, sleep: { _ in sleepCount += 1 })
        _ = try await client.getWallet()
        do { _ = try await client.sendSol(recipient: "recipient", amount: "1"); XCTFail("Expected timeout") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "wallet_action_pending") }
        XCTAssertEqual(sleepCount, 3)
        XCTAssertEqual(client.getState().pendingTransaction?.operationId, "op")
        XCTAssertEqual(transport.calls.filter { $0.path == "wallet/send-options" }.count, 1)
        XCTAssertEqual(passkeys.authentications.count, 1)
    }

    @MainActor func testBackendPendingTransferPreventsAnotherApproval() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        transport.handle = { call in call.path.hasPrefix("wallet?") ? self.wallet() : self.transaction("pending", operation: "saved") }
        let client = client(transport, passkeys)
        _ = try await client.getWallet()
        do { _ = try await client.sendSol(recipient: "recipient", amount: "1"); XCTFail("Expected pending operation") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "wallet_action_pending") }
        XCTAssertEqual(client.getState().pendingTransaction?.operationId, "saved")
        XCTAssertFalse(transport.calls.contains { $0.path == "wallet/send-options" })
    }

    @MainActor func testInvalidationDuringReadCannotPublishOldWallet() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        let client = client(transport, passkeys)
        transport.handle = { _ in client.invalidate(); return self.wallet() }
        do { _ = try await client.getWallet(); XCTFail("Expected stale completion") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "account_changed") }
        XCTAssertNil(client.getState().wallet)
        XCTAssertNil(client.getState().error)
    }

    @MainActor func testSubscriberInvalidationCannotResurrectRecoveredTransfer() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        transport.handle = { call in call.path.hasPrefix("wallet?") ? self.wallet() : self.transaction("confirmed") }
        let client = client(transport, passkeys)
        _ = try await client.getWallet()
        let unsubscribe = client.subscribe { value in
            if value.pendingTransaction != nil { client.invalidate() }
        }
        defer { unsubscribe() }
        do { _ = try await client.getPendingTransaction(); XCTFail("Expected stale completion") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "account_changed") }
        XCTAssertNil(client.getState().pendingTransaction)
        XCTAssertNil(client.getState().wallet)
        XCTAssertTrue(client.getState().pendingOperations.isEmpty)
    }

    @MainActor func testInvalidationCancelsActiveNativeApproval() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        transport.handle = { call in call.path.hasPrefix("wallet?") ? self.wallet() : self.options() }
        let entered = expectation(description: "Native approval entered")
        var nativeCancelled = false
        passkeys.authenticateAction = {
            entered.fulfill()
            do { try await Task.sleep(nanoseconds: 5_000_000_000) }
            catch { nativeCancelled = true; throw error }
        }
        let client = client(transport, passkeys)
        let operation = Task { try await client.connect() }
        await fulfillment(of: [entered], timeout: 1)
        client.invalidate()
        do { _ = try await operation.value; XCTFail("Expected cancelled native approval") } catch {}
        XCTAssertTrue(nativeCancelled)
        XCTAssertNil(client.getState().wallet)
        XCTAssertFalse(transport.calls.contains { $0.path == "wallet/connect" })
    }

    @MainActor func testAcknowledgementRequiresTerminalExactResult() async throws {
        let transport = Transport(), passkeys = Passkeys(response: assertion())
        var terminal = false
        transport.handle = { call in
            if call.path.hasPrefix("wallet?") { return self.wallet() }
            if call.path == "wallet/send/acknowledge" {
                return .object(["status": .string("acknowledged"), "operationId": .string("op")])
            }
            return self.transaction(terminal ? "confirmed" : "pending")
        }
        let client = client(transport, passkeys)
        _ = try await client.getWallet()
        do { try await client.acknowledgeTransaction("op"); XCTFail("Expected terminal requirement") } catch {}
        XCTAssertFalse(transport.calls.contains { $0.path == "wallet/send/acknowledge" })
        terminal = true
        try await client.acknowledgeTransaction("op")
        XCTAssertNil(client.getState().pendingTransaction)
        XCTAssertTrue(client.getState().pendingOperations.isEmpty)
    }
}
