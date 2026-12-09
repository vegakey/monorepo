import Foundation
@preconcurrency import XCTest
@testable import VegakeyAccountCore

final class TransportTests: XCTestCase {
    private let baseURL = URL(string: "https://accounts.example.test/api/v1/account")!

    override func tearDown() {
        AccountURLProtocol.handler = nil
        super.tearDown()
    }

    func testJSONRoundTripAndModelDefaults() throws {
        let value: VegaJSON = .object(["null": .null, "bool": .bool(true), "number": .number(42.5), "list": .array([.string("value")])])
        XCTAssertEqual(try JSONDecoder().decode(VegaJSON.self, from: JSONEncoder().encode(value)), value)
        XCTAssertEqual(value["number"]?.double, 42.5)
        XCTAssertEqual(value["list"]?.array?.first?.string, "value")
        XCTAssertNil(value["number"]?.string)
        XCTAssertEqual(try VegaJSON.encoded(["name": "Ada"]), .object(["name": .string("Ada")]))
        XCTAssertEqual(VegaAccountState().status, .signedOut)
        XCTAssertEqual(VegaAccountState().pendingOperations, [])
        XCTAssertNil(VegaAccountIdentity(id: "identity").email)
    }

    @MainActor func testRequestHeadersPrefixQueryAndBody() async throws {
        AccountURLProtocol.handler = { stub in
            XCTAssertEqual(stub.request.url?.absoluteString, "https://accounts.example.test/api/v1/account/session?fresh=true")
            XCTAssertEqual(stub.request.httpMethod, "POST")
            XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Origin"), "https://example.test")
            XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Accept"), "application/json")
            XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Content-Type"), "application/json")
            XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Cache-Control"), "no-store")
            stub.respond(body: "{\"ok\":true}")
        }
        let transport = try makeTransport()
        let result = try await transport.request("/session?fresh=true", method: "POST", body: .object(["a": .number(1)]))
        XCTAssertEqual(result["ok"]?.bool, true)
    }

    @MainActor func testRejectsEscapingPathsBeforeNetwork() async throws {
        AccountURLProtocol.handler = { _ in XCTFail("An invalid path reached the network") }
        let transport = try makeTransport()
        for path in ["../logout", "/../logout", "%2e%2e/logout", "%252e%252e/logout", "session%2f..%2flogout", "//evil.test/session", "https://evil.test/session", "session#fragment", "session\\..\\logout"] {
            do {
                _ = try await transport.request(path)
                XCTFail("Accepted escaping path: \(path)")
            } catch let error as VegaAccountError {
                XCTAssertEqual(error.code, "invalid_path")
            }
        }
    }

    @MainActor func testValidatesHTTPSConfiguration() throws {
        XCTAssertThrowsError(try VegaHTTPAccountTransport(baseURL: URL(string: "http://example.test/api")!, origin: "https://example.test"))
        XCTAssertThrowsError(try VegaHTTPAccountTransport(baseURL: baseURL, origin: "https://example.test/path"))
        XCTAssertThrowsError(try VegaHTTPAccountTransport(baseURL: baseURL, origin: "http://example.test"))
    }

    @MainActor func testHTTPIsAllowedOnlyForStrictLoopbackHostsWithHTTPSOrigin() async throws {
        for host in ["localhost", "127.0.0.1", "[::1]"] {
            let url = URL(string: "http://\(host):8787/api/v1/account")!
            AccountURLProtocol.handler = { stub in
                XCTAssertEqual(stub.request.url?.scheme, "http")
                XCTAssertEqual(stub.request.url?.port, 8787)
                XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Origin"), "https://example.test")
                stub.respond(body: "{}")
            }
            _ = try await makeTransport(baseURL: url).request("session")
            XCTAssertThrowsError(try VegaHTTPAccountTransport(baseURL: url, origin: "http://localhost:8787"))
        }
        for host in ["example.test", "localhost.example.test", "127.0.0.2", "127.0.0.1.example.test"] {
            XCTAssertThrowsError(try makeTransport(baseURL: URL(string: "http://\(host):8787/api/v1/account")!))
        }
    }

    @MainActor func testLoopbackRedirectPinsSchemeAndPort() async throws {
        let url = URL(string: "http://localhost:8787/api/v1/account")!
        for target in ["http://localhost:8788/api/v1/account/finish", "https://localhost:8787/api/v1/account/finish", "http://example.test:8787/api/v1/account/finish"] {
            let calls = LockedAccountCounter()
            AccountURLProtocol.handler = { stub in
                calls.increment()
                stub.redirect(to: URL(string: target)!)
            }
            do {
                _ = try await makeTransport(baseURL: url).request("start")
                XCTFail("Loopback redirect changed origin")
            } catch let error as VegaAccountError { XCTAssertEqual(error.code, "redirect_rejected") }
            XCTAssertEqual(calls.value, 1)
        }
    }

    @MainActor func testCookiesPersistHydrateAndStayOutOfSnapshots() async throws {
        let store = MemoryAccountCredentials()
        AccountURLProtocol.handler = { $0.respond(headers: ["Set-Cookie": "session=secret; Path=/api/v1/account; Secure; HttpOnly"], body: "{}") }
        let transport = try makeTransport(store: store)
        _ = try await transport.request("login", method: "POST")
        XCTAssertNotNil(store.data)

        AccountURLProtocol.handler = { stub in
            XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Cookie"), "session=secret")
            stub.respond(body: "{}")
        }
        let restored = try makeTransport(store: store)
        _ = try await restored.request("session")
        let snapshot = VegaAccountState(session: VegaAccountSession(identity: VegaAccountIdentity(id: "id"), expiresAt: 1, contextID: "test-generation"))
        XCTAssertFalse(String(describing: snapshot).contains("secret"))
    }

    @MainActor func testCookieStoresAreIsolatedAndPersistenceIsScoped() async throws {
        let store = MemoryAccountCredentials()
        AccountURLProtocol.handler = { $0.respond(headers: ["Set-Cookie": "session=secret; Path=/; Secure"], body: "{}") }
        let original = try makeTransport(store: store)
        _ = try await original.request("login")
        AccountURLProtocol.handler = { stub in
            XCTAssertNil(stub.request.value(forHTTPHeaderField: "Cookie"))
            stub.respond(body: "{}")
        }
        let isolated = try makeTransport()
        _ = try await isolated.request("session")
        let otherHost = try makeTransport(baseURL: URL(string: "https://other.example.test/api/v1/account")!, store: store)
        _ = try await otherHost.request("session")
    }

    @MainActor func testResetRejectsCompletedOldResponseAndClearsCookies() async throws {
        let store = MemoryAccountCredentials()
        let received = expectation(description: "old request arrived")
        let pending = PendingAccountResponse()
        AccountURLProtocol.handler = { stub in
            pending.set(stub)
            received.fulfill()
        }
        let transport = try makeTransport(store: store)
        let old = Task { try await transport.request("session") }
        await fulfillment(of: [received], timeout: 2)
        // Deliver Set-Cookie immediately before reset, while the old completion
        // is still waiting to resume on the main actor.
        pending.get()?.respond(headers: ["Set-Cookie": "session=stale; Path=/; Secure"], body: "{}")
        transport.reset()
        do {
            _ = try await old.value
            XCTFail("An old epoch returned a result after reset")
        } catch is CancellationError { }
        XCTAssertNil(store.data)
        XCTAssertEqual(store.saves, 0)
        XCTAssertEqual(store.clears, 1)
        AccountURLProtocol.handler = { stub in
            XCTAssertNil(stub.request.value(forHTTPHeaderField: "Cookie"))
            stub.respond(body: "{}")
        }
        _ = try await transport.request("session")
    }

    @MainActor func testResetCancelsInFlightMutationWithoutRetry() async throws {
        let received = expectation(description: "mutation arrived")
        let stopped = expectation(description: "mutation canceled")
        AccountURLProtocol.handler = { stub in
            XCTAssertEqual(stub.request.httpMethod, "POST")
            stub.onStop = { stopped.fulfill() }
            received.fulfill()
        }
        let transport = try makeTransport()
        let operation = Task { try await transport.request("wallet/connect", method: "POST", body: .object([:])) }
        await fulfillment(of: [received], timeout: 2)
        transport.reset()
        do {
            _ = try await operation.value
            XCTFail("Canceled mutation succeeded")
        } catch is CancellationError { }
        await fulfillment(of: [stopped], timeout: 2)
    }

    @MainActor func testHTTPErrorPreservesServerCodeAndStatus() async throws {
        AccountURLProtocol.handler = { $0.respond(status: 403, body: "{\"error\":{\"code\":\"origin_denied\",\"message\":\"Origin denied\"}}") }
        do {
            _ = try await makeTransport().request("session")
            XCTFail("HTTP error succeeded")
        } catch let error as VegaAccountError {
            XCTAssertEqual(error, VegaAccountError(code: "origin_denied", message: "Origin denied", status: 403))
            XCTAssertEqual(error.localizedDescription, "Origin denied")
        }
    }

    @MainActor func testNetworkFailureDoesNotRetryMutation() async throws {
        let calls = LockedAccountCounter()
        AccountURLProtocol.handler = { stub in
            calls.increment()
            stub.client?.urlProtocol(stub, didFailWithError: URLError(.networkConnectionLost))
        }
        do {
            _ = try await makeTransport().request("wallet/connect", method: "POST", body: .object([:]))
            XCTFail("Failed mutation succeeded")
        } catch let error as VegaAccountError { XCTAssertEqual(error.code, "transport_error") }
        XCTAssertEqual(calls.value, 1)
    }

    @MainActor func testRedirectCannotLeakCookiesAcrossOriginsOrOutsidePrefix() async throws {
        for target in ["https://evil.example.test/stolen", "https://accounts.example.test/outside"] {
            AccountURLProtocol.handler = { $0.respond(headers: ["Set-Cookie": "session=secret; Path=/; Secure"], body: "{}") }
            let transport = try makeTransport()
            _ = try await transport.request("login")
            let calls = LockedAccountCounter()
            AccountURLProtocol.handler = { stub in
                calls.increment()
                XCTAssertEqual(stub.request.url?.path, "/api/v1/account/redirect")
                XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Cookie"), "session=secret")
                stub.redirect(to: URL(string: target)!)
            }
            do {
                _ = try await transport.request("redirect")
                XCTFail("Unsafe redirect succeeded")
            } catch let error as VegaAccountError { XCTAssertEqual(error.code, "redirect_rejected") }
            XCTAssertEqual(calls.value, 1)
        }
    }

    @MainActor func testSameOriginGETRedirectFollowsWithCookiesAndHeaders() async throws {
        let calls = LockedAccountCounter()
        AccountURLProtocol.handler = { stub in
            calls.increment()
            if stub.request.url?.path.hasSuffix("/start") == true {
                stub.redirect(to: URL(string: "https://accounts.example.test/api/v1/account/finish")!)
            } else {
                XCTAssertEqual(stub.request.url?.path, "/api/v1/account/finish")
                XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Origin"), "https://example.test")
                XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Cache-Control"), "no-store")
                stub.respond(body: "{\"redirected\":true}")
            }
        }
        let result = try await makeTransport().request("start")
        XCTAssertEqual(result["redirected"]?.bool, true)
        XCTAssertEqual(calls.value, 2)
    }

    @MainActor func testMutationIsNotReplayedThroughRedirect() async throws {
        let calls = LockedAccountCounter()
        AccountURLProtocol.handler = { stub in
            calls.increment()
            stub.redirect(to: URL(string: "https://accounts.example.test/api/v1/account/finish")!)
        }
        do {
            _ = try await makeTransport().request("start", method: "POST", body: .object([:]))
            XCTFail("Mutation followed a redirect")
        } catch let error as VegaAccountError { XCTAssertEqual(error.code, "redirect_rejected") }
        XCTAssertEqual(calls.value, 1)
    }

    @MainActor func testCookieDeletionIsPersisted() async throws {
        let store = MemoryAccountCredentials()
        let transport = try makeTransport(store: store)
        AccountURLProtocol.handler = { $0.respond(headers: ["Set-Cookie": "session=secret; Path=/; Secure"], body: "{}") }
        _ = try await transport.request("login")
        AccountURLProtocol.handler = { $0.respond(headers: ["Set-Cookie": "session=; Path=/; Secure; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"], body: "{}") }
        _ = try await transport.request("sign-out", method: "POST")
        AccountURLProtocol.handler = { stub in
            XCTAssertNil(stub.request.value(forHTTPHeaderField: "Cookie"))
            stub.respond(body: "{}")
        }
        let restored = try makeTransport(store: store)
        _ = try await restored.request("session")
    }

    @MainActor func testCancellationRetainsCookieSnapshotForSignOut() async throws {
        let store = MemoryAccountCredentials()
        let transport = try makeTransport(store: store)
        AccountURLProtocol.handler = { $0.respond(headers: ["Set-Cookie": "session=current; Path=/; Secure"], body: "{}") }
        _ = try await transport.request("login")
        let received = expectation(description: "old auth request arrived")
        let pending = PendingAccountResponse()
        AccountURLProtocol.handler = { stub in pending.set(stub); received.fulfill() }
        let old = Task { try await transport.request("old-auth") }
        await fulfillment(of: [received], timeout: 2)
        transport.cancelPendingRequests()
        do {
            _ = try await old.value
            XCTFail("Old auth returned after cancellation")
        } catch is CancellationError { }
        AccountURLProtocol.handler = { stub in
            XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Cookie"), "session=current")
            stub.respond(body: "{}")
        }
        _ = try await transport.request("sign-out", method: "POST")
        XCTAssertEqual(store.clears, 0)
        transport.reset()
        XCTAssertNil(store.data)
    }

    @MainActor private func makeTransport(baseURL: URL? = nil, store: MemoryAccountCredentials? = nil) throws -> VegaHTTPAccountTransport {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AccountURLProtocol.self]
        return try VegaHTTPAccountTransport(baseURL: baseURL ?? self.baseURL, origin: "https://example.test", credentialStore: store, configuration: configuration)
    }
}

@MainActor
private final class MemoryAccountCredentials: VegaAccountCredentialStore {
    var data: Data?
    var saves = 0
    var clears = 0
    func load() throws -> Data? { data }
    func save(_ data: Data) throws { self.data = data; saves += 1 }
    func clear() throws { data = nil; clears += 1 }
}

private final class PendingAccountResponse: @unchecked Sendable {
    private let lock = NSLock()
    private var stub: AccountURLProtocol?
    func set(_ stub: AccountURLProtocol) { lock.lock(); defer { lock.unlock() }; self.stub = stub }
    func get() -> AccountURLProtocol? { lock.lock(); defer { lock.unlock() }; return stub }
}

private final class LockedAccountCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    func increment() { lock.lock(); defer { lock.unlock() }; count += 1 }
    var value: Int { lock.lock(); defer { lock.unlock() }; return count }
}

private final class AccountURLProtocol: URLProtocol {
    private static let handlers = AccountProtocolHandlers()
    static var handler: ((AccountURLProtocol) -> Void)? {
        get { handlers.get() }
        set { handlers.set(newValue) }
    }
    var onStop: (() -> Void)?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { Self.handler?(self) }
    override func stopLoading() { onStop?() }
    func respond(status: Int = 200, headers: [String: String] = [:], body: String) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    func redirect(to url: URL) {
        let response = HTTPURLResponse(url: request.url!, statusCode: 302, httpVersion: "HTTP/1.1", headerFields: ["Location": url.absoluteString])!
        client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: url), redirectResponse: response)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// Access to the mutable callback is always protected by the lock.
private final class AccountProtocolHandlers: @unchecked Sendable {
    private let lock = NSLock()
    private var handler: ((AccountURLProtocol) -> Void)?
    func get() -> ((AccountURLProtocol) -> Void)? {
        lock.lock(); defer { lock.unlock() }; return handler
    }
    func set(_ handler: ((AccountURLProtocol) -> Void)?) {
        lock.lock(); defer { lock.unlock() }; self.handler = handler
    }
}
