import Foundation

/// Cookie identity locates a wallet; the exact enrolled native passkey authorizes mutations.
@MainActor public final class VegaWalletClient {
    private struct Context { let epoch: UInt64; let accountId: String }
    private struct Connection {
        let operationId: String
        let accountId: String
        let passkeyId: String
        let credentialId: String
        let binding: VegaProgramWallet?
    }
    private let transport: any VegaAccountTransport
    private let passkeys: any VegaAccountPasskeys
    private let relyingPartyID: String
    private let expectedOrigin: String
    private let validateSession: @MainActor () async throws -> String
    private let polling: VegaWalletPolling
    private let sleep: @MainActor (UInt64) async throws -> Void
    private let now: @MainActor () -> Date
    private var epoch: UInt64 = 0
    private var busy: UUID?
    private var cancelActive: (@MainActor () -> Void)?
    private var state = VegaWalletState()
    private var connection: Connection?
    private var transferBinding: VegaProgramWallet?
    private var acknowledged = Set<String>()
    private var listeners: [UUID: @MainActor (VegaWalletState) -> Void] = [:]

    public init(transport: any VegaAccountTransport, passkeys: any VegaAccountPasskeys,
                relyingPartyID: String, expectedOrigin: String,
                validateSession: @escaping @MainActor () async throws -> String,
                polling: VegaWalletPolling = .init(),
                sleep: @escaping @MainActor (UInt64) async throws -> Void = { try await Task.sleep(nanoseconds: $0) },
                now: @escaping @MainActor () -> Date = { Date() }) {
        self.transport = transport; self.passkeys = passkeys
        self.relyingPartyID = relyingPartyID; self.expectedOrigin = expectedOrigin
        self.validateSession = validateSession; self.polling = polling
        self.sleep = sleep; self.now = now
    }

    public func getState() -> VegaWalletState { state }

    /// Clear the observable error without retrying the operation or discarding its recovery state.
    public func resetError() { state.error = nil; publish() }

    @discardableResult public func subscribe(_ listener: @escaping @MainActor (VegaWalletState) -> Void) -> @MainActor () -> Void {
        let id = UUID(); listeners[id] = listener; listener(state)
        return { [weak self] in self?.listeners.removeValue(forKey: id) }
    }

    public func invalidate() {
        cancelActive?(); cancelActive = nil
        epoch &+= 1; busy = nil; connection = nil; transferBinding = nil
        acknowledged.removeAll(); state = .init(); publish()
    }

    public func getWallet() async throws -> VegaProgramWallet? {
        try await perform { context in
            let value = try await self.readWallet(context)
            return value.status == .ready ? value.wallet : nil
        }
    }

    public func connect(credentialId: String? = nil) async throws -> VegaProgramWallet {
        try await perform { context in
            guard self.state.pendingTransaction == nil else { throw self.pending() }
            guard self.state.pendingTransaction == nil else { throw self.pending() }
            let retained = self.connection
            var current = try await self.readWallet(context)
            if let credentialId, let wallet = current.wallet, wallet.credentialId != credentialId {
                throw self.failure("wallet_root_mismatch", "Use the passkey that owns this wallet.")
            }
            if let retained {
                guard retained.accountId == context.accountId, let wallet = current.wallet,
                      wallet.passkeyId == retained.passkeyId, wallet.credentialId == retained.credentialId else {
                    throw self.failure("wallet_submission_uncertain", "Check the existing wallet approval before approving setup again.")
                }
                if let bound = retained.binding { try self.requireBinding(bound, wallet) }
                current = try await self.settleWallet(current, context)
                self.clearConnectionIfApprovalRequired(current)
                let readyWallet = try self.ready(current)
                self.connection = nil; self.updateOperations(); return readyWallet
            }
            if current.status == .pending {
                current = try await self.settleWallet(current, context)
                return try self.ready(current)
            }
            let existing = current.wallet
            var passkeyId = existing?.passkeyId
            var selectedCredential = existing?.credentialId ?? credentialId
            if passkeyId == nil {
                let inventory = try await self.request("passkeys", context)
                guard let keys = inventory.array else { throw self.invalid() }
                let key = keys.first { key in
                    let supported = ["ml-dsa-44", "es256"].contains(key["algorithm"]?.string ?? "")
                    return supported && !(key["id"]?.string ?? "").isEmpty
                        && !(key["credentialId"]?.string ?? "").isEmpty
                        && (credentialId == nil || key["credentialId"]?.string == credentialId)
                }
                passkeyId = key?["id"]?.string; selectedCredential = key?["credentialId"]?.string
            }
            guard let passkeyId, let selectedCredential else {
                throw self.failure("wallet_passkey_required", "Add a supported device passkey to your account.")
            }
            let options = try await self.request("wallet/connect-options", context, body: .object([
                "expectedAccountId": .string(context.accountId), "passkeyId": .string(passkeyId)]))
            let operationId = try self.operationID(options)
            let publicKey = try self.assertionOptions(options, credentialId: selectedCredential)
            let response = try await self.passkeys.authenticate(publicKey)
            try await self.check(context)
            try self.assertionResponse(response, credentialId: selectedCredential, challenge: publicKey["challenge"]?.string)
            // Save before the request: an error may mean the backend accepted the proof.
            self.connection = Connection(operationId: operationId, accountId: context.accountId,
                passkeyId: passkeyId, credentialId: selectedCredential, binding: existing)
            self.updateOperations()
            let result = try await self.request("wallet/connect", context, body: .object([
                "expectedAccountId": .string(context.accountId), "operationId": .string(operationId), "response": response]))
            let approved = try self.decodeWallet(result, context)
            guard let wallet = approved.wallet, wallet.passkeyId == passkeyId,
                  wallet.credentialId == selectedCredential else { throw self.invalid() }
            if let existing { try self.requireBinding(existing, wallet) }
            self.apply(approved)
            let settled = try await self.settleWallet(approved, context)
            self.clearConnectionIfApprovalRequired(settled)
            let ready = try self.ready(settled)
            self.connection = nil; self.updateOperations(); return ready
        }
    }

    /// Decimal lamports are kept as a string to avoid loss above Double's exact range.
    public func getBalance() async throws -> String {
        try await perform { context in
            let wallet = try self.boundWallet(context)
            let value = try await self.request("wallet/balance?expectedAccountId=\(self.query(context.accountId))", context)
            guard value["address"]?.string == wallet.address, value["network"]?.string == wallet.network,
                  let amount = value["lamports"]?.string, !amount.isEmpty,
                  amount.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }) else { throw self.invalid() }
            return amount
        }
    }

    /// `amount` is decimal SOL (up to nine fractional digits), matching send-options.
    public func sendSol(recipient: String, amount: String) async throws -> String {
        try await perform { context in
            let bound = try self.boundWallet(context)
            guard self.connection == nil, self.state.pendingTransaction == nil else { throw self.pending() }
            // Discover retained backend approvals before preparing a new transaction.
            if try await self.recover(context, bound: bound) != nil { throw self.pending() }
            let options = try await self.request("wallet/send-options", context, body: .object([
                "expectedAccountId": .string(context.accountId), "recipient": .string(recipient), "amount": .string(amount)]))
            let operationId = try self.operationID(options)
            let publicKey = try self.assertionOptions(options, credentialId: bound.credentialId)
            let response = try await self.passkeys.authenticate(publicKey)
            try await self.check(context)
            try self.assertionResponse(response, credentialId: bound.credentialId, challenge: publicKey["challenge"]?.string)
            self.transferBinding = bound
            self.setTransaction(.init(operationId: operationId, status: .uncertain, signature: ""))
            let value = try await self.request("wallet/send", context, body: .object([
                "expectedAccountId": .string(context.accountId), "operationId": .string(operationId), "response": response]))
            let result = try self.transaction(value, operationId: operationId)
            self.setTransaction(result)
            let final = try await self.settleTransfer(result, context, bound: bound)
            guard final.status == .confirmed, !final.signature.isEmpty else { throw self.transferFailed() }
            return final.signature
        }
    }

    public func getPendingTransaction() async throws -> VegaWalletTransaction? {
        try await perform { context in
            try await self.recover(context, bound: self.boundWallet(context))
        }
    }

    @discardableResult public func resumeTransaction(_ operationId: String) async throws -> VegaWalletTransaction {
        try await perform { context in
            let bound = try self.boundWallet(context)
            if let retained = self.state.pendingTransaction, retained.operationId != operationId { throw self.pending() }
            let value = try await self.readTransfer(context, operationId: operationId)
            var result = try self.transaction(value, operationId: operationId, allowAwaiting: true)
            self.transferBinding = self.transferBinding ?? bound; self.setTransaction(result)
            if result.status == .awaiting { throw self.failure("wallet_submission_uncertain", "The saved approval has not been accepted. Check this transfer before sending again.") }
            if result.status == .pending || result.status == .uncertain { result = try await self.reconcile(context, operationId: operationId) }
            return try await self.settleTransfer(result, context, bound: bound)
        }
    }

    public func acknowledgeTransaction(_ operationId: String) async throws {
        try await perform { context in
            _ = try self.boundWallet(context)
            if let retained = self.state.pendingTransaction, retained.operationId != operationId { throw self.pending() }
            let value = try await self.readTransfer(context, operationId: operationId)
            let result = try self.transaction(value, operationId: operationId)
            guard result.status == .confirmed || result.status == .failed else { throw self.pending() }
            let acknowledgement = try await self.request("wallet/send/acknowledge", context, body: .object([
                "expectedAccountId": .string(context.accountId), "operationId": .string(operationId)]))
            guard acknowledgement["status"]?.string == "acknowledged",
                  acknowledgement["operationId"]?.string == operationId else { throw self.invalid() }
            self.acknowledged.insert(operationId); self.transferBinding = nil; self.setTransaction(nil)
        }
    }

    private func perform<T: Sendable>(_ body: @escaping @MainActor (Context) async throws -> T) async throws -> T {
        guard busy == nil else { throw failure("wallet_busy", "A wallet action is already in progress.") }
        let token = UUID(), capturedEpoch = epoch
        busy = token
        let task = Task { @MainActor [self] in
            do {
                try Task.checkCancellation()
                let id = try await validateSession()
                guard capturedEpoch == epoch, !id.isEmpty else { throw stale() }
                try Task.checkCancellation()
                let context = Context(epoch: capturedEpoch, accountId: id)
                if let wallet = state.wallet, wallet.accountId != id { invalidate(); throw stale() }
                state.error = nil; publish()
                let result = try await body(context)
                try await check(context)
                return result
            } catch {
                if capturedEpoch == epoch {
                    state.error = (error as? VegaAccountError) ?? failure(
                        error is CancellationError ? "cancelled" : "wallet_unavailable",
                        error is CancellationError ? "Wallet action cancelled." : "The account wallet is unavailable. Try again.")
                    publish()
                }
                throw error
            }
        }
        cancelActive = { task.cancel() }
        defer { if busy == token { busy = nil; cancelActive = nil } }
        return try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
    }

    private func check(_ context: Context) async throws {
        guard context.epoch == epoch else { throw stale() }
        try Task.checkCancellation()
        let id = try await validateSession()
        guard context.epoch == epoch else { throw stale() }
        guard id == context.accountId else { invalidate(); throw stale() }
        try Task.checkCancellation()
    }

    private func request(_ path: String, _ context: Context, body: VegaJSON? = nil) async throws -> VegaJSON {
        try await check(context)
        let result = try await transport.request(path, method: body == nil ? "GET" : "POST", body: body)
        try await check(context)
        return result
    }

    private struct WalletResult { let status: VegaWalletStatus; let wallet: VegaProgramWallet? }
    private func decodeWallet(_ value: VegaJSON, _ context: Context) throws -> WalletResult {
        guard let raw = value["status"]?.string, let status = VegaWalletStatus(rawValue: raw), status != .idle else { throw invalid() }
        if status == .unbound { return .init(status: status, wallet: nil) }
        guard let json = value["wallet"], let wallet = try? JSONDecoder().decode(VegaProgramWallet.self, from: JSONEncoder().encode(json)),
              wallet.accountId == context.accountId,
              [wallet.passkeyId, wallet.credentialId, wallet.programAddress, wallet.walletAddress, wallet.address, wallet.genesisHash, wallet.rpId].allSatisfy({ !$0.isEmpty }),
              ["localnet", "devnet", "testnet"].contains(wallet.network),
              wallet.rpId == relyingPartyID, !wallet.origins.isEmpty, wallet.origins.contains(expectedOrigin),
              wallet.credentialTransports?.allSatisfy({ ["ble", "hybrid", "internal", "nfc", "usb"].contains($0) }) ?? true else { throw invalid() }
        return .init(status: status, wallet: wallet)
    }
    private func readWallet(_ context: Context) async throws -> WalletResult {
        let value = try await request("wallet?expectedAccountId=\(query(context.accountId))", context)
        let result = try decodeWallet(value, context)
        if let bound = state.wallet {
            guard let actual = result.wallet else { throw failure("wallet_binding_changed", "Your wallet binding changed. Reload your account.") }
            try requireBinding(bound, actual)
        }
        apply(result); return result
    }
    private func apply(_ result: WalletResult) { state.wallet = result.wallet; state.status = result.status; publish() }
    private func ready(_ result: WalletResult) throws -> VegaProgramWallet {
        guard result.status == .ready, let wallet = result.wallet else {
            throw failure("wallet_approval_required", "Your wallet needs another approval with its original passkey.")
        }
        return wallet
    }
    private func clearConnectionIfApprovalRequired(_ result: WalletResult) {
        // A definitive backend request for fresh proof ends uncertainty. Keep the
        // immutable root, and let the next explicit connect approve it again.
        if result.status == .approvalRequired { connection = nil; updateOperations() }
    }
    private func boundWallet(_ context: Context) throws -> VegaProgramWallet {
        guard let wallet = state.wallet, state.status == .ready, wallet.accountId == context.accountId else {
            throw failure("wallet_not_ready", "Connect your wallet before continuing.")
        }
        if let transferBinding { try requireBinding(transferBinding, wallet) }
        return wallet
    }
    private func requireBinding(_ bound: VegaProgramWallet, _ actual: VegaProgramWallet) throws {
        guard bound.hasSameBinding(as: actual) else { throw failure("wallet_binding_changed", "Your wallet binding changed. Reload your account.") }
    }
    private func settleWallet(_ initial: WalletResult, _ context: Context) async throws -> WalletResult {
        var result = initial
        guard result.status == .pending, let bound = result.wallet else { return result }
        let deadline = now().addingTimeInterval(polling.timeout)
        for _ in 0..<polling.maximumAttempts {
            try await pause(context, deadline: deadline)
            result = try await readWallet(context)
            guard now() < deadline else { throw pending() }
            guard let wallet = result.wallet else { throw invalid() }
            try requireBinding(bound, wallet)
            if result.status != .pending { return result }
        }
        throw pending()
    }
    private func pause(_ context: Context, deadline: Date) async throws {
        guard now() < deadline else { throw pending() }
        try await sleep(polling.intervalNanoseconds)
        try await check(context)
        guard now() < deadline else { throw pending() }
    }
    private func readTransfer(_ context: Context, operationId: String? = nil) async throws -> VegaJSON {
        try await request("wallet/send?expectedAccountId=\(query(context.accountId))" + (operationId.map { "&operationId=\(query($0))" } ?? ""), context)
    }
    private func recover(_ context: Context, bound: VegaProgramWallet) async throws -> VegaWalletTransaction? {
        let retained = state.pendingTransaction
        let value = try await readTransfer(context, operationId: retained?.operationId)
        let raw = value["status"]?.string
        if raw == "none" || raw == "awaiting" {
            // An awaiting/absent row cannot prove a lost submission will never arrive.
            if retained != nil { throw failure("wallet_submission_uncertain", "Check the saved transfer before sending again.") }
            return nil
        }
        let id = try operationID(value)
        if let retained, id != retained.operationId { throw invalid() }
        var result = try transaction(value, operationId: id)
        if acknowledged.contains(id), result.status != .pending { return nil }
        transferBinding = transferBinding ?? bound
        setTransaction(result)
        if result.status == .pending { result = try await reconcile(context, operationId: id) }
        return result
    }
    private func reconcile(_ context: Context, operationId: String) async throws -> VegaWalletTransaction {
        _ = try boundWallet(context)
        let value = try await request("wallet/send/reconcile", context, body: .object([
            "expectedAccountId": .string(context.accountId), "operationId": .string(operationId)]))
        let result = try transaction(value, operationId: operationId); setTransaction(result); return result
    }
    private func settleTransfer(_ initial: VegaWalletTransaction, _ context: Context, bound: VegaProgramWallet) async throws -> VegaWalletTransaction {
        var result = initial
        let deadline = now().addingTimeInterval(polling.timeout)
        if result.status == .pending || result.status == .uncertain {
            for _ in 0..<polling.maximumAttempts {
                try await pause(context, deadline: deadline)
                try requireBinding(bound, boundWallet(context))
                result = try transaction(try await readTransfer(context, operationId: result.operationId), operationId: result.operationId)
                setTransaction(result)
                guard now() < deadline else { throw pending() }
                if result.status == .pending { result = try await reconcile(context, operationId: result.operationId) }
                guard now() < deadline else { throw pending() }
                if result.status != .pending && result.status != .uncertain { break }
            }
        }
        if result.status == .pending || result.status == .uncertain { throw pending() }
        if result.status == .failed { throw transferFailed() }
        guard result.status == .confirmed, !result.signature.isEmpty else { throw invalid() }
        return result
    }
    private func transaction(_ value: VegaJSON, operationId: String, allowAwaiting: Bool = false) throws -> VegaWalletTransaction {
        guard value["operationId"]?.string == operationId, let raw = value["status"]?.string,
              let status = VegaWalletTransaction.Status(rawValue: raw),
              status == .pending || status == .confirmed || status == .failed || (allowAwaiting && status == .awaiting) else { throw invalid() }
        let signature = value["signature"]?.string ?? ""
        if status == .confirmed && signature.isEmpty { throw invalid() }
        return .init(operationId: operationId, status: status, signature: signature)
    }
    private func assertionOptions(_ options: VegaJSON, credentialId: String) throws -> VegaJSON {
        guard let key = options["publicKey"], key["rpId"]?.string == relyingPartyID,
              !(key["challenge"]?.string ?? "").isEmpty, key["userVerification"]?.string == "required",
              let allowed = key["allowCredentials"]?.array, allowed.count == 1,
              allowed[0]["id"]?.string == credentialId, allowed[0]["type"]?.string == "public-key" else {
            throw failure("wallet_root_mismatch", "Use the exact passkey that owns this wallet.")
        }
        return key
    }
    private func assertionResponse(_ response: VegaJSON, credentialId: String, challenge: String?) throws {
        guard response["id"]?.string == credentialId, response["rawId"]?.string == credentialId,
              response["type"]?.string == "public-key", let assertion = response["response"],
              ["authenticatorData", "clientDataJSON", "signature"].allSatisfy({ !(assertion[$0]?.string ?? "").isEmpty }),
              let clientString = assertion["clientDataJSON"]?.string,
              let data = decodeBase64URL(clientString),
              let client = try? JSONDecoder().decode(VegaJSON.self, from: data),
              client["type"]?.string == "webauthn.get", client["origin"]?.string == expectedOrigin,
              client["challenge"]?.string == challenge,
              client["crossOrigin"] == nil || client["crossOrigin"] == .bool(false) else {
            throw failure("wallet_root_mismatch", "The wallet passkey approval was not accepted.")
        }
    }
    private func decodeBase64URL(_ value: String) -> Data? {
        let string = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: string + String(repeating: "=", count: (4 - string.count % 4) % 4))
    }
    private func operationID(_ value: VegaJSON) throws -> String {
        guard let id = value["operationId"]?.string, !id.isEmpty else { throw invalid() }; return id
    }
    private func setTransaction(_ value: VegaWalletTransaction?) { state.pendingTransaction = value; updateOperations() }
    private func updateOperations() {
        state.pendingOperations = connection.map { [.init(operationId: $0.operationId, accountId: $0.accountId, kind: .connect)] } ?? []
        if let transaction = state.pendingTransaction, let bound = transferBinding {
            state.pendingOperations.append(.init(operationId: transaction.operationId, accountId: bound.accountId, kind: .transfer))
        }
        publish()
    }
    private func publish() { for listener in Array(listeners.values) { listener(state) } }
    private func query(_ value: String) -> String { value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "" }
    private func failure(_ code: String, _ message: String) -> VegaAccountError { .init(code: code, message: message) }
    private func stale() -> VegaAccountError { failure("account_changed", "Your account changed. Sign in again.") }
    private func invalid() -> VegaAccountError { failure("invalid_wallet_response", "The account service returned an invalid wallet response.") }
    private func pending() -> VegaAccountError { failure("wallet_action_pending", "Check the existing wallet action before approving another.") }
    private func transferFailed() -> VegaAccountError { failure("wallet_transfer_failed", "Your transfer failed. Review it before approving another.") }
}
