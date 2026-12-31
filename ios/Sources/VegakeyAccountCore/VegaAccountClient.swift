import Foundation

/// Owns account transport, native passkey ceremonies and the program wallet lifecycle.
/// Construction has no network side effects. Call restore() when starting the application.
@MainActor public final class VegaAccountClient {
    public let configuration: VegaAccountConfiguration
    private let transport: any VegaAccountTransport
    private let passkeys: any VegaAccountPasskeys
    private var state = VegaAccountState()
    private var generation = UUID()
    private var listeners: [UUID: @MainActor () -> Void] = [:]
    private var authentication: Task<VegaAccountSession, Error>?
    private var authenticationID: UUID?
    private var restoration: Task<VegaAccountSession?, Error>?
    private var restorationID: UUID?
    private var enrollment: Task<String, Error>?
    private var enrollmentID: UUID?
    private var expiryTask: Task<Void, Never>?
    private var expiryUptime: Double?
    private var signingOut = false

    private var walletClient: VegaWalletClient?
    public var wallet: VegaWalletClient {
        if let walletClient { return walletClient }
        let client = VegaWalletClient(transport: transport, passkeys: passkeys,
            relyingPartyID: configuration.relyingPartyID, expectedOrigin: configuration.origin,
            validateSession: { [weak self] in
                guard let self else { throw CancellationError() }
                return try await self.confirmSession()
            })
        walletClient = client
        return client
    }

    /// Inject adapters for testing or alternate platforms. Apple applications use the native convenience initializer.
    public init(configuration: VegaAccountConfiguration, transport: any VegaAccountTransport,
                passkeys: any VegaAccountPasskeys) {
        self.configuration = configuration
        self.transport = transport
        self.passkeys = passkeys
    }

    public func getState() -> VegaAccountState {
        expireIfNeeded()
        return state
    }

    /// Equivalent to the TypeScript client's subscribe hook. The returned closure removes the listener.
    public func subscribe(_ listener: @escaping @MainActor () -> Void) -> @MainActor () -> Void {
        let id = UUID()
        listeners[id] = listener
        return { [weak self] in self?.listeners.removeValue(forKey: id) }
    }

    @discardableResult public func restore() async throws -> VegaAccountSession? {
        try requireOpen()
        if let restoration {
            let token = generation
            let result = try await withTaskCancellationHandler(operation: { try await restoration.value }, onCancel: { restoration.cancel() })
            try check(token)
            return result
        }
        try requireIdle()
        retireLocalSession()
        try requireOpen()
        let token = generation
        let operationID = UUID()
        let task = Task { @MainActor [self] () throws -> VegaAccountSession? in
            try check(token)
            let result = try await transport.request("session", method: "GET", body: nil)
            try check(token)
            let session = try decodeSession(result, contextID: token.uuidString)
            apply(session)
            return session
        }
        restoration = task; restorationID = operationID
        publish(pending: ["restore"], restoring: true)
        do {
            let result = try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
            try check(token)
            if restorationID == operationID { restoration = nil; restorationID = nil }
            publish(pending: [], restoring: false)
            try check(token)
            return result
        } catch {
            if restorationID == operationID {
                restoration = nil; restorationID = nil
            }
            if token == generation, state.status != .closed {
                publish(pending: [], restoring: false, error: accountError(error))
            }
            throw error
        }
    }

    @discardableResult public func createAccount() async throws -> VegaAccountSession {
        try await authenticate(create: true)
    }

    @discardableResult public func signIn() async throws -> VegaAccountSession {
        try await authenticate(create: false)
    }

    /// Local identity is cleared immediately. Revocation uses the SDK's cookie session.
    public func signOut() async throws {
        try requireOpen()
        guard !signingOut else { throw busy() }
        signingOut = true
        retireLocalSession()
        let token = generation
        publish(pending: ["signOut"])
        defer { signingOut = false }
        do {
            try check(token)
            let result = try await transport.request("sign-out", method: "POST", body: .object([:]))
            try check(token)
            guard result["status"] == .bool(true) else {
                throw VegaAccountError(code: "INVALID_PROVIDER_RESPONSE", message: "Account sign-out could not be confirmed.")
            }
            transport.reset()
            publish(pending: [])
        } catch {
            transport.reset()
            if token == generation { publish(pending: [], error: accountError(error)) }
            throw error
        }
    }

    /// Add a passkey to the live account; never creates a replacement wallet root.
    @discardableResult public func createPasskey(name: String? = nil) async throws -> String {
        try requireIdle()
        let token = generation
        let operationID = UUID()
        let task = Task { @MainActor [self] () throws -> String in
            try check(token)
            let accountID = try await confirmSession()
            try check(token)
            let options = try await transport.request("passkey/registration-options?algorithm=es256", method: "GET", body: nil)
            try check(token)
            let credential = try await passkeys.register(options)
            try check(token)
            guard try await confirmSession() == accountID else { throw stale() }
            try check(token)
            var body: [String: VegaJSON] = ["response": credential]
            if let name { body["name"] = .string(name) }
            let result = try await transport.request("passkey/registration-verify", method: "POST", body: .object(body))
            try check(token)
            guard result["verified"] == .bool(true), let id = result["credentialId"]?.string, !id.isEmpty else {
                throw VegaAccountError(code: "INVALID_PROVIDER_RESPONSE", message: "Passkey enrollment could not be confirmed.")
            }
            _ = try await confirmSession()
            try check(token)
            return id
        }
        enrollment = task; enrollmentID = operationID
        publish(pending: ["createPasskey"])
        do {
            let result = try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
            try check(token)
            if enrollmentID == operationID { enrollment = nil; enrollmentID = nil }
            publish(pending: [])
            try check(token)
            return result
        } catch {
            if enrollmentID == operationID { enrollment = nil; enrollmentID = nil }
            if token == generation, state.status != .closed { publish(pending: [], error: accountError(error)) }
            throw error
        }
    }

    @discardableResult public func connectWallet() async throws -> VegaProgramWallet {
        try requireOpen()
        return try await wallet.connect()
    }

    public func resetError() {
        guard state.status != .closed else { return }
        publish(pending: state.pendingOperations)
        wallet.resetError()
    }

    /// Stops local work without revoking the server session. A new client may restore it later.
    public func close() {
        guard state.status != .closed else { return }
        retireLocalSession(status: .closed)
        listeners.removeAll()
    }

    private func authenticate(create: Bool) async throws -> VegaAccountSession {
        try requireIdle()
        guard state.session == nil else {
            throw VegaAccountError(code: "INVALID_INPUT", message: "Sign out before starting another sign-in.")
        }
        let token = generation
        let operation = create ? "createAccount" : "signIn"
        let operationID = UUID()
        let task = Task { @MainActor [self] () throws -> VegaAccountSession in
            try check(token)
            let path = create ? "passkey/signup-options?algorithm=es256" : "passkey/authentication-options"
            let options = try await transport.request(path, method: "GET", body: nil)
            try check(token)
            let credential = try await (create ? passkeys.register(options) : passkeys.authenticate(options))
            try check(token)
            let verifyPath = create ? "passkey/signup-verify" : "passkey/authentication-verify"
            let verified = try await transport.request(verifyPath, method: "POST", body: .object(["response": credential]))
            try check(token)
            guard verified["verified"] == .bool(true) else {
                throw VegaAccountError(code: "INVALID_PROVIDER_RESPONSE", message: "Passkey authentication could not be confirmed.")
            }
            let result = try await transport.request("session", method: "GET", body: nil)
            try check(token)
            guard let session = try decodeSession(result, contextID: token.uuidString) else {
                throw VegaAccountError(code: "SESSION_REQUIRED", message: "The account service did not establish a live session.")
            }
            apply(session)
            if configuration.automaticallyConnectWallet {
                _ = try await wallet.connect(credentialId: create ? credential["id"]?.string : nil)
                try check(token)
            }
            return session
        }
        authentication = task; authenticationID = operationID
        publish(pending: [operation])
        do {
            let result = try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
            try check(token)
            if authenticationID == operationID { authentication = nil; authenticationID = nil }
            publish(pending: [])
            try check(token)
            return result
        } catch {
            if authenticationID == operationID { authentication = nil; authenticationID = nil }
            if token == generation, state.status != .closed {
                publish(pending: [], error: accountError(error))
            }
            throw error
        }
    }

    private func confirmSession() async throws -> String {
        try requireOpen()
        expireIfNeeded()
        guard let expected = state.session, !signingOut else {
            throw VegaAccountError(code: "SESSION_REQUIRED", message: "Sign in before opening your wallet.")
        }
        let token = generation
        let value = try await transport.request("session", method: "GET", body: nil)
        try check(token)
        let current = try decodeSession(value, contextID: expected.contextID)
        guard let current, current.identity.id == expected.identity.id, current.expiresAt == expected.expiresAt else {
            retireLocalSession()
            throw stale()
        }
        return expected.identity.id
    }

    private func decodeSession(_ value: VegaJSON, contextID: String) throws -> VegaAccountSession? {
        if value["user"] == .null { return nil }
        guard let user = value["user"], let id = user["id"]?.string, !id.isEmpty,
              let name = user["name"]?.string,
              user["email"] == .null || user["email"]?.string != nil,
              let expires = value["expiresAt"]?.double, expires.isFinite,
              expires > 0, expires.rounded() == expires, expires <= 8_640_000_000_000_000 else {
            throw VegaAccountError(code: "INVALID_PROVIDER_RESPONSE", message: "The account service returned an invalid session.")
        }
        guard expires > now else { return nil }
        return VegaAccountSession(identity: VegaAccountIdentity(id: id, name: name, email: user["email"]?.string),
                                  expiresAt: expires, contextID: contextID)
    }

    private var now: Double { Date().timeIntervalSince1970 * 1000 }

    private func apply(_ session: VegaAccountSession?) {
        state = VegaAccountState(status: session == nil ? .signedOut : .signedIn, session: session,
                                 pendingOperations: state.pendingOperations, isRestoring: state.isRestoring)
        expiryUptime = session.map { ProcessInfo.processInfo.systemUptime + max(0, ($0.expiresAt - now) / 1000) }
        scheduleExpiry()
        notify()
    }

    private func scheduleExpiry() {
        expiryTask?.cancel()
        guard let session = state.session, let expiryUptime else { return }
        let token = generation
        let remaining = min((session.expiresAt - now) / 1000, expiryUptime - ProcessInfo.processInfo.systemUptime)
        let delay = max(0, min(remaining, 86_400))
        expiryTask = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) } catch { return }
            guard let self, self.generation == token else { return }
            self.expireIfNeeded()
            if self.generation == token { self.scheduleExpiry() }
        }
    }

    private func retireLocalSession(status: VegaAccountState.Status = .signedOut) {
        generation = UUID()
        authentication?.cancel(); restoration?.cancel(); enrollment?.cancel()
        authentication = nil; authenticationID = nil
        restoration = nil; restorationID = nil
        enrollment = nil; enrollmentID = nil
        expiryTask?.cancel(); expiryTask = nil
        expiryUptime = nil
        state = VegaAccountState(status: state.status == .closed ? .closed : status)
        transport.cancelPendingRequests()
        wallet.invalidate()
        notify()
    }

    private func expireIfNeeded() {
        if let session = state.session,
           session.expiresAt <= now || (expiryUptime.map { $0 <= ProcessInfo.processInfo.systemUptime } ?? false) {
            retireLocalSession()
        }
    }

    private func requireOpen() throws {
        guard state.status != .closed else {
            throw VegaAccountError(code: "CLIENT_CLOSED", message: "The account client is closed.")
        }
        try Task.checkCancellation()
    }

    private func requireIdle() throws {
        try requireOpen()
        guard authentication == nil, restoration == nil, enrollment == nil, !signingOut, state.pendingOperations.isEmpty else { throw busy() }
    }

    private func check(_ token: UUID) throws {
        try requireOpen()
        guard generation == token else { throw stale() }
    }

    private func publish(pending: [String], restoring: Bool = false, error: VegaAccountError? = nil) {
        state = VegaAccountState(status: state.status, session: state.session, pendingOperations: pending,
                                 isRestoring: restoring, error: error)
        notify()
    }

    private func notify() { for listener in Array(listeners.values) { listener() } }
    private func busy() -> VegaAccountError { VegaAccountError(code: "OPERATION_IN_PROGRESS", message: "An account operation is already in progress.") }
    private func stale() -> VegaAccountError { VegaAccountError(code: "STALE_OPERATION", message: "Your account session changed. Sign in again.") }
    private func accountError(_ error: Error) -> VegaAccountError {
        error as? VegaAccountError ?? VegaAccountError(code: error is CancellationError ? "CANCELLED" : "PROVIDER_ERROR", message: error.localizedDescription)
    }
}
