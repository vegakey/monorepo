import Foundation
import Combine
import Vegakey

/// Optional observation for native hosts. Existing application hosts can continue to call refresh().
@MainActor public protocol VegaAccountModalObservingHost: VegaAccountModalHost {
    func subscribePresentation(_ listener: @escaping @MainActor () -> Void) -> @MainActor () -> Void
    /// Only return true for an ownership transition caused by the currently executing command.
    func preservesAction(_ action: VegaAccountAction, from: VegaNativeSnapshot, to: VegaNativeSnapshot) -> Bool
}

public extension VegaAccountModalObservingHost {
    func preservesAction(_ action: VegaAccountAction, from: VegaNativeSnapshot, to: VegaNativeSnapshot) -> Bool { false }
}

/// Keep non-Sendable unsubscribe closures on the main actor, including cleanup after deinit.
@MainActor final class VegaAccountObservations {
    private var callbacks: [@MainActor () -> Void] = []
    func add(_ callback: @escaping @MainActor () -> Void) { callbacks.append(callback) }
    func cancel() {
        let pending = callbacks; callbacks.removeAll()
        for callback in pending { callback() }
    }
}

/// SDK-owned SwiftUI hooks and native UI adapter. The client owns credentials and network work.
/// Keep one store for the desired observation lifetime, then call close() to detach it.
@MainActor public final class VegaAccountStore: ObservableObject, VegaAccountModalObservingHost {
    public let client: VegaAccountClient
    @Published public private(set) var state: VegaAccountState
    @Published public private(set) var walletState: VegaWalletState
    /// Exact decimal SOL, available after refreshWallet or wallet setup.
    @Published public private(set) var balance: String?
    private let observations = VegaAccountObservations()
    private var listeners: [UUID: @MainActor () -> Void] = [:]
    private var pending: Task<VegaAccountActionResult, Error>?
    private var activeAction: VegaAccountAction?
    private var transition: (VegaAccountAction, VegaNativeSnapshot, VegaNativeSnapshot)?
    private var updating = false
    private var updateRequested = false
    private var closed = false
    private var mode: VegaNativeAuthState.Mode = .signIn
    private var balanceLoading = false
    private var balanceError: String?

    public init(client: VegaAccountClient) {
        self.client = client
        state = client.getState(); walletState = client.wallet.getState()
        observations.add(client.subscribe { [weak self] in self?.receive() })
        observations.add(client.wallet.subscribe { [weak self] _ in self?.receive() })
    }

    deinit {
        let observations = observations
        pending?.cancel()
        Task { @MainActor in observations.cancel() }
    }

    @discardableResult public func subscribePresentation(_ listener: @escaping @MainActor () -> Void) -> @MainActor () -> Void {
        guard !closed else { return {} }
        let id = UUID(); listeners[id] = listener
        return { [weak self] in self?.listeners.removeValue(forKey: id) }
    }

    /// Detaches hooks and cancels work started through this store. The shared client remains usable.
    public func close() {
        guard !closed else { return }
        closed = true; pending?.cancel(); pending = nil; activeAction = nil
        observations.cancel()
        publish(); listeners.removeAll()
    }

    public func getState() -> VegaAccountSnapshot {
        let status: VegaAccountSnapshot.Status = closed || state.status == .closed ? .closed : state.status == .signedIn ? .signedIn : .signedOut
        // Cookie identity is not an onchain account or a server session identifier.
        return .init(status: status, session: nil,
            pendingOperations: closed ? [] : state.pendingOperations.compactMap(VegaAccountOperation.init(rawValue:)),
            isRestoring: !closed && state.isRestoring,
            error: (state.error ?? walletState.error).map { .init(code: $0.code, message: $0.message) })
    }

    public func getPresentation() -> VegaNativeSnapshot {
        let account = getState()
        let identity = closed ? nil : state.session.map {
            VegaNativeIdentity(id: $0.identity.id, label: $0.identity.name.isEmpty ? ($0.identity.email ?? $0.identity.id) : $0.identity.name,
                method: .passkey, email: $0.identity.email, expiresAt: $0.expiresAt, hasPasskey: true)
        }
        var capabilities: Set<VegaNativeCapability> = []
        if !closed && state.status != .closed {
            if state.session == nil { capabilities = [.createAccount, .signIn, .restore] }
            else {
                capabilities = [.signOut, .setupPasskey, .setupWallet]
                if walletState.wallet != nil {
                    capabilities.insert(.refreshWallet)
                    if walletState.status == .ready {
                        capabilities.insert(.refreshTransaction)
                        capabilities.insert(.send)
                    }
                }
                if walletState.pendingTransaction?.canResume == true { capabilities.insert(.resumeTransaction) }
                if let transaction = walletState.pendingTransaction, [.confirmed, .failed].contains(transaction.status) {
                    capabilities.insert(.acknowledgeTransaction)
                }
            }
        }
        let wallet = closed ? nil : walletState.wallet.flatMap { wallet -> VegaNativeWallet? in
            guard wallet.accountId == state.session?.identity.id,
                  let network = VegaAccountModalConfiguration.Network(rawValue: wallet.network) else { return nil }
            return .init(id: wallet.address, address: wallet.address, network: network,
                balance: balance, availableBalance: balance, isLoading: balanceLoading,
                error: balanceError ?? walletState.error?.message)
        }
        let transaction = closed ? nil : walletState.pendingTransaction.map { transaction in
            let status: VegaNativeTransaction.Status
            switch transaction.status {
            case .confirmed: status = .confirmed
            case .failed: status = .failed
            case .pending: status = .pending
            case .uncertain, .awaiting: status = .unknown
            }
            return VegaNativeTransaction(operationId: transaction.operationId,
                signature: transaction.signature.isEmpty ? nil : transaction.signature,
                kind: .transfer, status: status, canResume: transaction.canResume)
        }
        let auth = VegaNativeAuthState(step: identity == nil ? .identifier : .complete, mode: mode,
            error: state.error?.message, supportedActions: identity == nil && !closed ?
                ["selectMode", "signInWithPasskey", "createAccountWithPasskey"] : [])
        return .init(contextId: state.session?.contextID ?? "signed-out", account: account,
            identity: identity, capabilities: capabilities, auth: auth, wallet: wallet, transaction: transaction)
    }

    public func preservesAction(_ action: VegaAccountAction, from: VegaNativeSnapshot, to: VegaNativeSnapshot) -> Bool {
        guard let transition else { return false }
        return transition.0 == action && transition.1 == from && transition.2 == to
    }

    public func handle(_ action: VegaAccountAction) async throws -> VegaAccountActionResult {
        guard !closed else { throw VegaModalError(code: "CLIENT_CLOSED", message: "The account store is closed.") }
        guard pending == nil else { throw VegaModalError(code: "OPERATION_IN_PROGRESS", message: "An account action is already in progress.") }
        activeAction = action
        let task = Task { @MainActor [self] in try await route(action) }
        pending = task
        defer { pending = nil; activeAction = nil }
        return try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
    }

    private func route(_ action: VegaAccountAction) async throws -> VegaAccountActionResult {
        try Task.checkCancellation()
        switch action {
        case .createAccount, .native(.auth(.createAccountWithPasskey)):
            _ = try await client.createAccount()
            try await loadWallet()
        case .signIn, .native(.auth(.signInWithPasskey)):
            _ = try await client.signIn()
            try await loadWallet()
        case .restore:
            if try await client.restore() != nil {
                try await loadWallet()
            }
        case .signOut: try await client.signOut()
        case .resetError: balanceError = nil; client.resetError()
        case .close: close()
        case .dismiss, .deny: break
        case .native(.auth(.selectMode(let selected))): mode = selected; publish()
        case .native(.setupPasskey): _ = try await client.createPasskey()
        case .native(.setupWallet):
            _ = try await client.connectWallet()
            try await refreshBalance()
            _ = try await client.wallet.getPendingTransaction()
        case .native(.refreshWallet(let id)):
            try requireWallet(id)
            _ = try await client.wallet.getWallet()
            try await refreshBalance()
            _ = try await client.wallet.getPendingTransaction()
        case .native(.send(let id, let recipient, let amount, let currency)):
            try requireWallet(id)
            guard currency == "SOL" else { throw invalidAmount() }
            let lamports = try Self.lamports(fromSOL: amount)
            // The account API accepts decimal SOL. Normalize through exact integer units.
            _ = try await client.wallet.sendSol(recipient: recipient, amount: try Self.sol(fromLamports: lamports))
            // Sending has succeeded. A later balance refresh is a separate user command.
            balance = nil; publish()
        case .native(.refreshTransaction(let id)):
            guard walletState.pendingTransaction?.operationId == id else { throw staleReview() }
            let transaction = try await client.wallet.getPendingTransaction()
            guard transaction?.operationId == id else { throw staleReview() }
        case .native(.resumeTransaction(let id)):
            guard walletState.pendingTransaction?.operationId == id else { throw staleReview() }
            _ = try await client.wallet.resumeTransaction(id)
        case .native(.acknowledgeTransaction(let id, let signature)):
            guard let transaction = walletState.pendingTransaction, transaction.operationId == id,
                  (transaction.signature.isEmpty ? nil : transaction.signature) == signature else { throw staleReview() }
            try await client.wallet.acknowledgeTransaction(id)
        default:
            throw VegaModalError(code: "UNSUPPORTED_CAPABILITY", message: "This action is unavailable from the SDK account client.")
        }
        try Task.checkCancellation()
        receive()
        return .presentation(getPresentation())
    }

    private func requireWallet(_ id: String) throws {
        guard state.session != nil, walletState.wallet?.address == id else { throw staleReview() }
    }
    private func staleReview() -> VegaModalError { .init(code: "STALE_OPERATION", message: "Your account or wallet changed. Review it again.") }
    private func invalidAmount() -> VegaModalError { Self.invalidAmount() }
    private static func invalidAmount() -> VegaModalError { .init(code: "INVALID_INPUT", message: "Enter a positive SOL amount with at most nine decimal places.") }

    private func refreshBalance() async throws {
        balanceLoading = true; balanceError = nil; publish()
        defer { balanceLoading = false; publish() }
        do { balance = try Self.sol(fromLamports: await client.wallet.getBalance()) }
        catch { balanceError = (error as? VegaAccountError)?.message ?? error.localizedDescription; throw error }
    }

    private func loadWallet() async throws {
        // Discover the existing binding without starting another passkey approval.
        if try await client.wallet.getWallet() != nil {
            try await refreshBalance()
            _ = try await client.wallet.getPendingTransaction()
        }
    }

    private func receive() {
        guard !closed else { return }
        guard !updating else { updateRequested = true; return }
        updating = true
        defer { updating = false; transition = nil }
        var previous = getPresentation()
        repeat {
            updateRequested = false
            let account = client.getState(), wallet = client.wallet.getState()
            if account.session?.contextID != state.session?.contextID || wallet.wallet?.address != walletState.wallet?.address {
                balance = nil; balanceError = nil
            }
            if state != account { state = account }
            guard !closed else { return }
            walletState = wallet
            // Published observers may synchronously close or replace the client.
            // Drain that notification before presenting a superseded owner.
            guard !closed else { return }
            if updateRequested { continue }
            let next = getPresentation()
            if let action = activeAction, expectedTransition(action, previous, next) { transition = (action, previous, next) }
            publish()
            transition = nil; previous = next
        } while updateRequested && !closed
    }

    private func expectedTransition(_ action: VegaAccountAction, _ from: VegaNativeSnapshot, _ to: VegaNativeSnapshot) -> Bool {
        guard to.account.status != .closed else { return false }
        switch action {
        case .createAccount, .native(.auth(.createAccountWithPasskey)):
            return acquiredIdentity(from, to, operation: "createAccount") || acquiredWallet(from, to)
        case .signIn, .native(.auth(.signInWithPasskey)):
            return acquiredIdentity(from, to, operation: "signIn") || acquiredWallet(from, to)
        case .restore: return acquiredIdentity(from, to, operation: "restore") || acquiredWallet(from, to)
        case .signOut: return from.identity != nil && to.identity == nil && to.account.status == .signedOut
        case .native(.setupWallet): return acquiredWallet(from, to)
        default: return false
        }
    }
    private func acquiredIdentity(_ from: VegaNativeSnapshot, _ to: VegaNativeSnapshot, operation: String) -> Bool {
        from.identity == nil && to.identity != nil && state.pendingOperations.contains(operation)
    }
    private func acquiredWallet(_ from: VegaNativeSnapshot, _ to: VegaNativeSnapshot) -> Bool {
        from.contextId == to.contextId && from.account.session == to.account.session && from.identity == to.identity &&
            from.wallet == nil && to.wallet != nil
    }
    private func publish() { for listener in Array(listeners.values) { listener() } }

    /// Convert text without floating point, rounding, exponent syntax, or locale-dependent parsing.
    static func lamports(fromSOL amount: String) throws -> String {
        let pieces = amount.split(separator: ".", omittingEmptySubsequences: false)
        guard pieces.count <= 2, let whole = pieces.first, !whole.isEmpty,
              whole.utf8.allSatisfy({ (48...57).contains($0) }) else { throw invalidAmount() }
        let fraction = pieces.count == 2 ? String(pieces[1]) : ""
        guard fraction.count <= 9, (pieces.count == 1 || !fraction.isEmpty),
              fraction.utf8.allSatisfy({ (48...57).contains($0) }) else { throw invalidAmount() }
        let digits = String(whole) + fraction + String(repeating: "0", count: 9 - fraction.count)
        let normalized = String(digits.drop(while: { $0 == "0" }))
        guard let value = UInt64(normalized), value > 0 else { throw invalidAmount() }
        return String(value)
    }

    static func sol(fromLamports amount: String) throws -> String {
        guard !amount.isEmpty, amount.utf8.allSatisfy({ (48...57).contains($0) }), UInt64(amount) != nil else { throw invalidAmount() }
        let digits = String(repeating: "0", count: max(0, 10 - amount.count)) + amount
        let cut = digits.index(digits.endIndex, offsetBy: -9)
        let whole = String(digits[..<cut].drop(while: { $0 == "0" }))
        let fraction = String(digits[cut...].reversed().drop(while: { $0 == "0" }).reversed())
        return (whole.isEmpty ? "0" : whole) + (fraction.isEmpty ? "" : "." + fraction)
    }
}

#if canImport(UIKit)
import UIKit

public extension VegaAccountViewController {
    convenience init(client: VegaAccountClient, configuration: VegaAccountModalConfiguration = .init(),
                     trayStyle: VegaAccountTrayStyle = .compact, isNested: Bool = false) {
        self.init(host: VegaAccountStore(client: client), configuration: configuration, trayStyle: trayStyle, isNested: isNested)
    }
}
#endif
