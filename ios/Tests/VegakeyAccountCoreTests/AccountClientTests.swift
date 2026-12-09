import XCTest
@testable import VegakeyAccountCore

@MainActor private final class AccountTransportStub: VegaAccountTransport {
    var calls: [String] = []
    var resets = 0
    var cancellations = 0
    var handle: (String, String, VegaJSON?) async throws -> VegaJSON = { _, _, _ in .null }
    func request(_ path: String, method: String, body: VegaJSON?) async throws -> VegaJSON {
        calls.append(path)
        return try await handle(path, method, body)
    }
    func reset() { resets += 1 }
    func cancelPendingRequests() { cancellations += 1 }
}

@MainActor private final class AccountPasskeysStub: VegaAccountPasskeys {
    var creates = 0
    var authentications = 0
    func register(_ options: VegaJSON) async throws -> VegaJSON {
        creates += 1
        return .object(["id": .string("credential")])
    }
    func authenticate(_ options: VegaJSON) async throws -> VegaJSON {
        authentications += 1
        return .object(["id": .string("credential")])
    }
}

final class AccountClientTests: XCTestCase {
    @MainActor private func make(_ transport: AccountTransportStub, _ passkeys: AccountPasskeysStub) throws -> VegaAccountClient {
        let config = try VegaAccountConfiguration(apiURL: URL(string: "https://api.example.test/api/v1/account")!,
            relyingPartyID: "example.test", automaticallyConnectWallet: false)
        return VegaAccountClient(configuration: config, transport: transport, passkeys: passkeys)
    }

    private func session(_ id: String = "account", expires: Double = Date().addingTimeInterval(3600).timeIntervalSince1970 * 1000) -> VegaJSON {
        .object(["user": .object(["id": .string(id), "name": .string("Account"), "email": .null]),
                 "expiresAt": .number(expires.rounded(.down))])
    }

    @MainActor func testSignupOwnsOptionsCeremonyVerificationAndAuthoritativeSession() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        transport.handle = { path, method, body in
            switch path {
            case "passkey/signup-options?algorithm=es256":
                XCTAssertEqual(method, "GET"); return .object(["challenge": .string("server")])
            case "passkey/signup-verify":
                XCTAssertEqual(method, "POST"); XCTAssertEqual(body?["response"]?["id"]?.string, "credential")
                return .object(["verified": .bool(true), "credentialId": .string("credential")])
            case "session": return self.session()
            default: XCTFail("Unexpected route \(path)"); return .null
            }
        }
        let client = try make(transport, passkeys)
        var snapshots: [VegaAccountState.Status] = []
        let unsubscribe = client.subscribe { snapshots.append(client.getState().status) }
        let value = try await client.createAccount()
        XCTAssertEqual(value.identity.id, "account")
        XCTAssertEqual(passkeys.creates, 1); XCTAssertEqual(passkeys.authentications, 0)
        XCTAssertEqual(transport.calls, ["passkey/signup-options?algorithm=es256", "passkey/signup-verify", "session"])
        XCTAssertEqual(client.getState().status, .signedIn)
        XCTAssertTrue(client.getState().pendingOperations.isEmpty)
        XCTAssertTrue(snapshots.contains(.signedIn))
        unsubscribe(); client.close()
    }

    @MainActor func testRestoreCoalescesWithoutPromptingAndRejectsLateClosedResult() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        var pending: CheckedContinuation<VegaJSON, Error>?
        transport.handle = { _, _, _ in try await withCheckedThrowingContinuation { pending = $0 } }
        let client = try make(transport, passkeys)
        let first = Task { try await client.restore() }
        while pending == nil { await Task.yield() }
        let second = Task { try await client.restore() }
        for _ in 0..<10 { await Task.yield() }
        XCTAssertEqual(transport.calls, ["session"])
        client.close()
        pending?.resume(returning: session())
        do { _ = try await first.value; XCTFail("Accepted retired restore") } catch {}
        do { _ = try await second.value; XCTFail("Accepted retired restore") } catch {}
        XCTAssertEqual(client.getState().status, .closed)
        XCTAssertNil(client.getState().session)
        XCTAssertEqual(passkeys.creates + passkeys.authentications, 0)
    }

    @MainActor func testSignOutRetiresInFlightVerifyBeforeItCanPublishOrReadSession() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        var pending: CheckedContinuation<VegaJSON, Error>?
        transport.handle = { path, _, _ in
            if path == "passkey/authentication-verify" {
                return try await withCheckedThrowingContinuation { pending = $0 }
            }
            if path == "sign-out" { return .object(["status": .bool(true)]) }
            return .object([:])
        }
        let client = try make(transport, passkeys)
        let login = Task { try await client.signIn() }
        while pending == nil { await Task.yield() }
        try await client.signOut()
        XCTAssertEqual(transport.cancellations, 1)
        pending?.resume(returning: .object(["verified": .bool(true)]))
        do { _ = try await login.value; XCTFail("Accepted retired login") } catch {}
        XCTAssertFalse(transport.calls.contains("session"))
        XCTAssertEqual(client.getState().status, .signedOut)
        XCTAssertEqual(transport.resets, 1)
        client.close()
    }

    @MainActor func testInvalidVerificationCannotBecomeSignedIn() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        transport.handle = { _, _, _ in .object(["verified": .bool(false)]) }
        let client = try make(transport, passkeys)
        do { _ = try await client.signIn(); XCTFail("Accepted rejected assertion") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "INVALID_PROVIDER_RESPONSE") }
        XCTAssertNil(client.getState().session)
        XCTAssertFalse(transport.calls.contains("session"))
        client.close()
    }

    @MainActor func testMissingProviderSessionExpiryCannotAcquireDefaultSession() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        transport.handle = { path, _, _ in
            if path == "session" {
                return .object(["user": .object(["id": .string("account"), "name": .string("Account"), "email": .null])])
            }
            return .object(["verified": .bool(true)])
        }
        let client = try make(transport, passkeys)
        do { _ = try await client.signIn(); XCTFail("Accepted a session without provider expiry") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "INVALID_PROVIDER_RESPONSE") }
        XCTAssertNil(client.getState().session)
        XCTAssertEqual(client.getState().status, .signedOut)
        client.close()
    }

    @MainActor func testServerExpiryClearsIdentityAndWalletWithoutNetworkOrNewPrompt() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        transport.handle = { _, _, _ in self.session(expires: Date().addingTimeInterval(0.04).timeIntervalSince1970 * 1000) }
        let client = try make(transport, passkeys)
        _ = try await client.restore()
        XCTAssertEqual(client.getState().status, .signedIn)
        try await Task.sleep(nanoseconds: 80_000_000)
        XCTAssertEqual(client.getState().status, .signedOut)
        XCTAssertEqual(transport.calls, ["session"])
        XCTAssertEqual(passkeys.authentications, 0)
        client.close()
    }

    @MainActor func testReloginToSameAccountGetsNewContext() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        transport.handle = { path, _, _ in
            if path == "session" { return self.session() }
            return .object(["verified": .bool(true), "status": .bool(true)])
        }
        let client = try make(transport, passkeys)
        let first = try await client.signIn()
        try await client.signOut()
        let second = try await client.signIn()
        XCTAssertEqual(first.identity.id, second.identity.id)
        XCTAssertNotEqual(first.contextID, second.contextID)
        client.close()
    }

    @MainActor func testClosingFromPendingCallbackIsTerminalBeforeAnyNetworkWork() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        let client = try make(transport, passkeys)
        let unsubscribe = client.subscribe {
            if client.getState().status != .closed { client.close() }
        }
        do { _ = try await client.signIn(); XCTFail("Accepted closed client") } catch {}
        XCTAssertEqual(client.getState().status, .closed)
        XCTAssertTrue(transport.calls.isEmpty)
        unsubscribe()
    }

    @MainActor func testEveryRestoreWaiterRejectsSynchronousClosureAtPublication() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        var pending: CheckedContinuation<VegaJSON, Error>?
        transport.handle = { _, _, _ in try await withCheckedThrowingContinuation { pending = $0 } }
        let client = try make(transport, passkeys)
        let first = Task { try await client.restore() }
        while pending == nil { await Task.yield() }
        let second = Task { try await client.restore() }
        for _ in 0..<10 { await Task.yield() }
        let unsubscribe = client.subscribe {
            if client.getState().status == .signedIn { client.close() }
        }
        pending?.resume(returning: session())
        do { _ = try await first.value; XCTFail("Owner returned retired session") } catch {}
        do { _ = try await second.value; XCTFail("Joiner returned retired session") } catch {}
        XCTAssertEqual(client.getState().status, .closed)
        unsubscribe()
    }

    @MainActor func testCancelledRestoreJoinerCannotReturnSession() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        var pending: CheckedContinuation<VegaJSON, Error>?
        transport.handle = { _, _, _ in try await withCheckedThrowingContinuation { pending = $0 } }
        let client = try make(transport, passkeys)
        let first = Task { try await client.restore() }
        while pending == nil { await Task.yield() }
        let second = Task { try await client.restore() }
        for _ in 0..<10 { await Task.yield() }
        second.cancel()
        pending?.resume(returning: session())
        do { _ = try await second.value; XCTFail("Cancelled joiner returned session") } catch {}
        _ = try? await first.value
        XCTAssertNil(client.getState().session)
        client.close()
    }

    @MainActor func testCloseDuringFinalNotificationRetiresReturnedSession() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        transport.handle = { path, _, _ in
            path == "session" ? self.session() : .object(["verified": .bool(true)])
        }
        let client = try make(transport, passkeys)
        let unsubscribe = client.subscribe {
            let value = client.getState()
            if value.status == .signedIn && value.pendingOperations.isEmpty { client.close() }
        }
        do { _ = try await client.signIn(); XCTFail("Returned session retired by final notification") } catch {}
        XCTAssertEqual(client.getState().status, .closed)
        unsubscribe()
    }

    @MainActor func testExpiryDuringAutomaticWalletSetupReleasesAuthenticationOwnership() async throws {
        let transport = AccountTransportStub(), passkeys = AccountPasskeysStub()
        let configuration = try VegaAccountConfiguration(apiURL: URL(string: "https://api.example.test/api/v1/account")!,
            relyingPartyID: "example.test")
        let client = VegaAccountClient(configuration: configuration, transport: transport, passkeys: passkeys)
        var sessionCalls = 0
        var pending: CheckedContinuation<VegaJSON, Error>?
        let expiring = session(expires: Date().addingTimeInterval(0.04).timeIntervalSince1970 * 1000)
        transport.handle = { path, _, _ in
            if path == "session" {
                sessionCalls += 1
                if sessionCalls == 2 {
                    return try await withCheckedThrowingContinuation { pending = $0 }
                }
                return expiring
            }
            return .object(["verified": .bool(true)])
        }
        let login = Task { try await client.signIn() }
        while pending == nil { await Task.yield() }
        try await Task.sleep(nanoseconds: 80_000_000)
        pending?.resume(returning: expiring)
        do { _ = try await login.value; XCTFail("Accepted expired setup") } catch {}
        XCTAssertEqual(client.getState().status, .signedOut)
        transport.handle = { _, _, _ in throw VegaAccountError(code: "RETRY_REACHED_SERVER", message: "Retry reached server") }
        do { _ = try await client.signIn(); XCTFail("Expected fake server failure") }
        catch { XCTAssertEqual((error as? VegaAccountError)?.code, "RETRY_REACHED_SERVER") }
        client.close()
    }

    @MainActor func testSignOutCancelsEnrollmentPromptBeforeVerification() async throws {
        let transport = AccountTransportStub()
        let passkeys = CancellableEnrollmentPasskeys()
        let configuration = try VegaAccountConfiguration(apiURL: URL(string: "https://api.example.test/api/v1/account")!,
            relyingPartyID: "example.test", automaticallyConnectWallet: false)
        let client = VegaAccountClient(configuration: configuration, transport: transport, passkeys: passkeys)
        transport.handle = { path, _, _ in
            if path == "session" { return self.session() }
            if path == "sign-out" { return .object(["status": .bool(true)]) }
            return .object([:])
        }
        _ = try await client.restore()
        let enrollment = Task { try await client.createPasskey() }
        while !passkeys.started { await Task.yield() }
        try await client.signOut()
        do { _ = try await enrollment.value; XCTFail("Accepted cancelled enrollment") } catch {}
        XCTAssertTrue(passkeys.cancelled)
        XCTAssertFalse(transport.calls.contains("passkey/registration-verify"))
        client.close()
    }
}

@MainActor private final class CancellableEnrollmentPasskeys: VegaAccountPasskeys {
    var started = false
    var cancelled = false
    func register(_ options: VegaJSON) async throws -> VegaJSON {
        started = true
        do { try await Task.sleep(nanoseconds: 5_000_000_000) }
        catch { cancelled = true; throw error }
        return .null
    }
    func authenticate(_ options: VegaJSON) async throws -> VegaJSON { .null }
}
