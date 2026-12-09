import Foundation
import Combine
import Vegakey

/// Owns one native presentation. Host state is authoritative; commands never imply success by themselves.
@MainActor public final class VegaAccountPresenter: ObservableObject {
    @Published public private(set) var snapshot: VegaNativeSnapshot
    @Published public private(set) var configuration: VegaAccountModalConfiguration
    @Published public private(set) var screen: VegaNativeScreen
    @Published public private(set) var isBusy = false
    @Published public private(set) var error: String?
    public var onFailure: ((VegaModalError) -> Void)?
    private let host: any VegaAccountModalHost
    private var task: Task<Void, Never>?
    private var operation: UUID?
    private var activeAction: VegaAccountAction?
    private var closed = false
    private var defaultSignInExpiresAt: Double
    /// Provider-confirmed session expiry takes precedence over requested display metadata.
    /// The fallback belongs to this presentation's request, not to the provider session.
    public var signInExpiresAt: Double {
        snapshot.identity?.expiresAt ?? snapshot.account.session?.expiresAt ??
            configuration.signInExpiresAt ?? defaultSignInExpiresAt
    }
    public var isSignInExpired: Bool {
        invalidSignInDeadline(signInExpiresAt) ||
            configuration.signInExpiresAt.map(invalidSignInDeadline) == true
    }
    private let observations = VegaAccountObservations()
    private let clockStart = Date().timeIntervalSince1970 * 1000
    private let uptimeStart = ProcessInfo.processInfo.systemUptime
    private var now: Double { max(Date().timeIntervalSince1970 * 1000,
        clockStart + (ProcessInfo.processInfo.systemUptime - uptimeStart) * 1000) }
    public var hasIdentity: Bool {
        snapshot.account.status != .closed && !isExpired(snapshot.identity?.expiresAt) && (snapshot.identity != nil ||
            (snapshot.account.session != nil && !isExpired(snapshot.account.session?.expiresAt)))
    }
    public init(host: any VegaAccountModalHost, configuration: VegaAccountModalConfiguration = .init()) {
        self.host = host; self.configuration = configuration
        self.defaultSignInExpiresAt = Date().addingTimeInterval(7 * 24 * 60 * 60).timeIntervalSince1970 * 1000
        let state = host.getPresentation(); self.snapshot = state
        self.screen = Self.initialScreen(configuration, state)
        if let observed = host as? any VegaAccountModalObservingHost {
            observations.add(observed.subscribePresentation { [weak self] in self?.refresh() })
        }
    }
    public convenience init(client: VegaAccountClient, configuration: VegaAccountModalConfiguration = .init()) {
        let store = VegaAccountStore(client: client)
        self.init(host: store, configuration: configuration)
        observations.add { store.close() }
    }
    deinit {
        let observations = observations
        task?.cancel()
        Task { @MainActor in observations.cancel() }
    }
    private static func initialScreen(_ config: VegaAccountModalConfiguration, _ state: VegaNativeSnapshot) -> VegaNativeScreen {
        if state.isLoading || state.account.isRestoring { return .loading }
        if state.completion != nil { return .completion }
        if config.approvalReview != nil { return .approval }
        if let screen = config.initialScreen {
            let finishedAuth = state.auth?.step == .complete && [.email, .emailVerification, .password, .createPassword, .passkeySetup, .walletSetup, .loading].contains(screen)
            if !finishedAuth { return screen }
        }
        if let route = authScreen(state) { return route }
        switch config.mode {
        case .agentAccess: return .agentAccess
        case .paymentRequest: return .payment
        case .account: return .account
        case .signIn:
            if state.identity != nil || state.account.session != nil {
                return config.signInRequestKind == "grant" || !(config.grantDetails ?? []).isEmpty ? .signInReview : .account
            }
            return .signIn
        }
    }
    private static func authScreen(_ state: VegaNativeSnapshot) -> VegaNativeScreen? {
        guard let auth = state.auth else { return nil }
        if let screen = auth.screen { return screen }
        switch auth.step {
        case .password: return .password
        case .verification: return .emailVerification
        case .createPassword: return .createPassword
        case .createPasskey: return .passkeySetup
        case .finishWallet: return .walletSetup
        case .consent: return .oauthConsent
        case .callback: return .oauthCallback
        case .loading: return .loading
        case .identifier, .complete, .error: return nil
        }
    }
    public func isExpired(_ deadline: Double?) -> Bool { deadline.map { !$0.isFinite || $0 <= now } ?? false }
    private func invalidSignInDeadline(_ deadline: Double) -> Bool {
        isExpired(deadline) || deadline > 8_640_000_000_000_000
    }
    private func sameSignInRequest(_ a: VegaAccountModalConfiguration, _ b: VegaAccountModalConfiguration) -> Bool {
        a.mode == b.mode && a.requestingOrigin == b.requestingOrigin && a.requestingAppName == b.requestingAppName &&
        a.signInRequestKind == b.signInRequestKind && a.signInExpiresAt == b.signInExpiresAt &&
        a.requestedPermissions == b.requestedPermissions && a.grantDetails == b.grantDetails
    }
    public func supports(_ capability: VegaNativeCapability) -> Bool {
        guard !closed, snapshot.account.status != .closed else { return false }
        if snapshot.capabilities.contains(capability) { return true }
        switch capability {
        case .approveSignIn: return configuration.actions.contains(.approveSignIn)
        case .approvePayment: return configuration.actions.contains(.approvePayment)
        case .verifyPasskey: return configuration.actions.contains(.verifyPasskey)
        case .deposit: return configuration.actions.contains(.deposit)
        default: return false
        }
    }
    public func activate() { guard !closed else { return }; refresh() }
    /// Call immediately when the host changes identity, operation or trusted request data.
    public func refresh(configuration: VegaAccountModalConfiguration? = nil) {
        guard !closed else { return }
        let state = host.getPresentation()
        let changedConfig = configuration.map { $0 != self.configuration } ?? false
        let changedOwner = !sameOwner(snapshot, state)
        let expectedTransition = activeAction.map {
            (host as? any VegaAccountModalObservingHost)?.preservesAction($0, from: snapshot, to: state) == true
        } ?? false
        if changedConfig || (changedOwner && !expectedTransition) || activeAction.map({ !reviewMatches($0, state) }) == true { cancel() }
        if let configuration {
            if !sameSignInRequest(self.configuration, configuration) {
                defaultSignInExpiresAt = now + 7 * 24 * 60 * 60 * 1000
            }
            self.configuration = configuration
        }
        let wasLoading = snapshot.isLoading || snapshot.account.isRestoring
        let changedAuthStep = Self.authScreen(snapshot) != Self.authScreen(state)
        let completed = snapshot.completion != nil && state.completion == nil
        snapshot = state
        if changedConfig || changedOwner || wasLoading || completed { screen = Self.initialScreen(self.configuration, state) }
        if changedAuthStep { screen = Self.authScreen(state) ?? Self.initialScreen(self.configuration, state) }
        if state.isLoading || state.account.isRestoring { screen = .loading }
        if state.completion != nil { screen = .completion }
        if let activeAction, !validDeadline(activeAction) { cancel() }
        if !hasIdentity && (protectedScreens.contains(screen) || (screen == .account && (state.identity != nil || state.account.session != nil))) { screen = .signIn }
    }
    public func navigate(_ destination: VegaNativeScreen) {
        guard !closed else { return }
        cancel(); refresh()
        guard !closed else { return }
        error = nil
        screen = protectedScreens.contains(destination) && !hasIdentity ? .signIn : destination
    }
    public func cancel() {
        operation = nil; activeAction = nil; task?.cancel(); task = nil; isBusy = false
    }
    public func close() {
        guard !closed else { return }
        cancel(); closed = true
        observations.cancel()
    }
    private var protectedScreens: Set<VegaNativeScreen> {
        [.signInReview, .connections, .send, .walletSession, .profile, .passkeys, .grants, .grantDetails,
         .history, .historyDetails, .agents]
    }
    private func sameOwner(_ a: VegaNativeSnapshot, _ b: VegaNativeSnapshot) -> Bool {
        a.contextId == b.contextId && a.account.session == b.account.session && a.identity == b.identity &&
        a.wallet?.id == b.wallet?.id && a.wallet?.address == b.wallet?.address && a.wallet?.network == b.wallet?.network
    }
    public func perform(_ action: VegaAccountAction, next: VegaNativeScreen? = nil) {
        guard !closed, !isBusy else { return }
        refresh()
        guard validate(action) else { report("This action is unavailable or its review has changed."); return }
        let owner = snapshot
        let config = configuration
        let id = UUID(); operation = id; activeAction = action; isBusy = true; error = nil
        task = Task { [weak self] in
            guard let self else { return }
            do {
                let result = try await self.host.handle(action)
                try Task.checkCancellation()
                guard self.operation == id, !self.closed, self.configuration == config else { return }
                guard self.validDeadline(action) else { self.cancel(); self.refresh(); return }
                let current = self.host.getPresentation()
                guard self.reviewMatches(action, current) else { self.cancel(); self.refresh(); return }
                self.operation = nil; self.activeAction = nil; self.task = nil; self.isBusy = false
                let same = self.sameOwner(owner, current)
                self.snapshot = current
                if !same { self.screen = Self.initialScreen(self.configuration, current); return }
                if case .grants(let grants) = result { self.snapshot.grants = grants }
                // Presentation results are transport conveniences. A host must also publish them via getPresentation.
                if current.completion != nil { self.screen = .completion }
                else if Self.authScreen(owner) != Self.authScreen(current) { self.screen = Self.authScreen(current) ?? Self.initialScreen(self.configuration, current) }
                else if let next { self.screen = next }
                else if case .signOut = action { self.screen = .signIn }
            } catch {
                guard self.operation == id, !self.closed else { return }
                self.operation = nil; self.activeAction = nil; self.task = nil; self.isBusy = false
                if error is CancellationError { return }
                let current = self.host.getPresentation()
                guard self.sameOwner(owner, current), self.configuration == config, self.reviewMatches(action, current) else {
                    self.snapshot = current; self.screen = Self.initialScreen(self.configuration, current); return
                }
                self.snapshot = current
                self.report((error as? VegaModalError)?.message ?? error.localizedDescription)
            }
        }
    }
    private func report(_ message: String) {
        error = message; onFailure?(VegaModalError(code: "NATIVE_ACTION_FAILED", message: message))
    }
    private func reviewMatches(_ action: VegaAccountAction, _ state: VegaNativeSnapshot) -> Bool {
        switch action {
        case .native(.agent(.approve(let review, _))), .native(.agent(.edit(let review))):
            return review == (state.agent?.review ?? state.agent?.operation?.review ?? state.agent?.artifact?.review)
        case .native(.agent(.deny(let device))):
            return state.agent?.device?.requestId == device.requestId && state.agent?.device?.identityId == device.identityId && state.agent?.device?.userCode == device.userCode
        case .native(.portal(.revokeGrant(let review))):
            guard state.portal?.identity?.accountId == review.accountId, state.portal?.grants?.wallet == review.wallet else { return false }
            return state.portal?.grants?.grants.first(where: { $0.id == review.grant.id }).map { $0.revision == review.grant.revision } ?? true
        case .native(.portal(.removePasskey(let review))), .native(.portal(.verifyPasskey(let review))):
            return state.portal?.identity == review.identity
        case .native(.auth(.approveOAuth(let id))), .native(.auth(.denyOAuth(let id))), .native(.auth(.finishOAuth(let id))):
            return state.auth?.oauth?.requestId == id
        case .native(.verifyEmail(let id, _)):
            return state.emailChallenge == nil || state.emailChallenge?.id == id
        default: return true
        }
    }
    private func validDeadline(_ action: VegaAccountAction) -> Bool {
        if snapshot.identity != nil || snapshot.account.session != nil {
            guard hasIdentity else { return false }
        }
        switch action {
        case .approveRequest(let review): return !isExpired(review.expiresAt)
        case .approveSignIn: return !isSignInExpired
        case .native(.approvePayment(let request)): return !isExpired(request.expiresAt)
        case .native(.agent(.approve(let review, _))): return !isExpired(review.expiresAt) && !isExpired(review.device?.expiresAt)
        case .native(.auth(.approveOAuth)): return !isExpired(snapshot.auth?.oauth?.expiresAt)
        default: return true
        }
    }
    private func validate(_ action: VegaAccountAction) -> Bool {
        if snapshot.account.status == .closed || snapshot.isLoading || snapshot.account.isRestoring {
            switch action {
            case .close, .dismiss, .deny, .resetError: return true
            default: return false
            }
        }
        switch action {
        case .createAccount: return supports(.createAccount)
        case .signIn: return supports(.signIn)
        case .restore: return supports(.restore)
        case .signOut: return hasIdentity && supports(.signOut)
        case .verifyPasskey: return hasIdentity && supports(.verifyPasskey)
        case .deposit: return supports(.deposit)
        case .grantAgentAccess(let access): return hasIdentity && supports(.grantAgentAccess) && access == configuration.agentAccess && !isExpired(access.expiresAt) && snapshot.transaction == nil
        case .listAgentGrants: return hasIdentity && supports(.listAgentGrants)
        case .revokeAgentAccess(let id): return hasIdentity && supports(.revokeAgentAccess) && snapshot.grants.contains { $0.id == id && $0.revokedAt == nil }
        case .approveSignIn(let identity): return hasIdentity && supports(.approveSignIn) && !isSignInExpired && snapshot.identity.flatMap { try? VegaUIJSON.encoded($0) } == identity
        case .approveRequest(let request): return hasIdentity && supports(.approveRequest) && request == configuration.approvalReview && !isExpired(request.expiresAt) && snapshot.transaction == nil
        case .denyRequest(let request): return supports(.denyRequest) && request == configuration.approvalReview
        case .approvePayment: return false // Native presentation requires a typed immutable request.
        case .native(let action): return validateNative(action)
        case .resetError, .close, .dismiss, .deny: return true
        }
    }
    private func validateNative(_ action: VegaNativeAction) -> Bool {
        switch action {
        case .auth(let action): return validateAuth(action)
        case .portal(let action): return validatePortal(action)
        case .agent(let action): return validateAgent(action)
        case .sendEmail: return supports(.sendEmail)
        case .verifyEmail(let id, _): return supports(.verifyEmail) && snapshot.emailChallenge?.id == id && !isExpired(snapshot.emailChallenge?.expiresAt)
        case .resendEmail(let id): return supports(.resendEmail) && snapshot.emailChallenge?.id == id && (snapshot.emailChallenge?.resendAllowedAt ?? 0) <= now
        case .setupPasskey: return supports(.setupPasskey)
        case .setupWallet: return supports(.setupWallet)
        case .approvePayment(let request): return hasIdentity && supports(.approvePayment) && request == configuration.nativePaymentRequest && !request.fundingRequired && !isExpired(request.expiresAt) && snapshot.transaction == nil
        case .refreshWallet(let id): return snapshot.wallet?.id == id && supports(.refreshWallet)
        case .send(let id, let recipient, let amount, let currency):
            return hasIdentity && supports(.send) && snapshot.wallet?.id == id && snapshot.wallet?.currency == currency && !recipient.isEmpty && !amount.isEmpty && snapshot.transaction == nil && (configuration.sendRecipient == nil || recipient == configuration.sendRecipient)
        case .requestAirdrop(let id): return hasIdentity && supports(.requestAirdrop) && snapshot.wallet?.id == id && snapshot.wallet?.network != .mainnet && snapshot.transaction == nil
        case .refreshWalletSession(let id): return snapshot.wallet?.id == id && supports(.refreshWalletSession)
        case .activateWalletSession(let id): return hasIdentity && supports(.activateWalletSession) && snapshot.wallet?.id == id && snapshot.transaction == nil
        case .revokeWalletSession(let id, let session): return hasIdentity && supports(.revokeWalletSession) && snapshot.wallet?.id == id && snapshot.walletSession?.id == session && snapshot.transaction == nil
        case .refreshTransaction(let id): return supports(.refreshTransaction) && snapshot.transaction?.operationId == id
        case .resumeTransaction(let id): return hasIdentity && supports(.resumeTransaction) && snapshot.transaction?.operationId == id && snapshot.transaction?.canResume == true && [.pending, .unknown].contains(snapshot.transaction?.status)
        case .acknowledgeTransaction(let id, let signature): return supports(.acknowledgeTransaction) && snapshot.transaction?.operationId == id && snapshot.transaction?.signature == signature && [.confirmed, .failed].contains(snapshot.transaction?.status)
        }
    }

    private func validateAuth(_ action: VegaNativeAuthAction) -> Bool {
        guard let auth = snapshot.auth, auth.supportedActions.contains(action.name) else { return false }
        switch action {
        case .approveOAuth(let id):
            return hasIdentity && auth.oauth?.requestId == id && auth.oauth?.status == .pending && !isExpired(auth.oauth?.expiresAt)
        case .denyOAuth(let id), .finishOAuth(let id), .retryOAuth(let id): return auth.oauth?.requestId == id
        case .skipPasskey: return hasIdentity && !auth.passkeyRequired && auth.step == .createPasskey
        case .password(let email, let password, _):
            return email == (auth.email ?? snapshot.emailChallenge?.email) && password.count >= auth.passwordMinimumLength && password.count <= auth.passwordMaximumLength
        default: return true
        }
    }
    private func validatePortal(_ action: VegaNativePortalAction) -> Bool {
        guard hasIdentity, let portal = snapshot.portal,
              let identityId = snapshot.identity?.id ?? snapshot.account.session?.account.id else { return false }
        if case .revokeGrant = action, snapshot.transaction != nil { return false }
        return action.isCurrent(in: portal, contextId: snapshot.contextId, identityId: identityId, isExpired: isExpired)
    }
    private func validateAgent(_ action: VegaNativeAgentAction) -> Bool {
        guard hasIdentity, let agent = snapshot.agent,
              let identityId = snapshot.identity?.id ?? snapshot.account.session?.account.id else { return false }
        switch action {
        case .approve, .prepare: if snapshot.transaction != nil { return false }
        default: break
        }
        return action.isCurrent(in: agent, identityId: identityId, isExpired: isExpired)
    }
}
