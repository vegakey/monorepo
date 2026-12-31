import Foundation

/// Native counterparts of the shared account widget's pages. No page establishes authority.
public enum VegaNativeScreen: String, Codable, CaseIterable, Sendable {
    case signIn, email, emailVerification, passkeySetup, walletSetup, signInReview
    case account, connections, agentAccess, agentConnect
    case password, createPassword, signOut, oauthConsent, oauthCallback
    case profile, passkeys, grants, grantDetails, history, historyDetails, agents
    case deposit, receive, send, activity, walletSession, payment, approval, completion, loading
}

public enum VegaNativeCapability: String, Codable, CaseIterable, Sendable {
    case createAccount, signIn, restore, signOut, approveSignIn, approvePayment, verifyPasskey, deposit
    case grantAgentAccess, listAgentGrants, revokeAgentAccess, approveRequest, denyRequest
    case sendEmail, verifyEmail, resendEmail, setupPasskey, setupWallet
    case refreshWallet, send, requestAirdrop, refreshWalletSession, activateWalletSession, revokeWalletSession
    case refreshTransaction, resumeTransaction, acknowledgeTransaction
}

public struct VegaNativeDetail: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var value: String
    public var explanation: String?
    public init(id: String, title: String, value: String, explanation: String? = nil) {
        self.id = id; self.title = title; self.value = value; self.explanation = explanation
    }
}

public struct VegaNativeIdentity: Codable, Equatable, Sendable {
    public enum Method: String, Codable, Sendable { case email, passkey, account }
    public var id: String
    public var label: String
    public var method: Method
    public var email: String?
    public var expiresAt: Double?
    public var hasPasskey: Bool
    public init(id: String, label: String, method: Method, email: String? = nil,
                expiresAt: Double? = nil, hasPasskey: Bool = false) {
        self.id = id; self.label = label; self.method = method; self.email = email
        self.expiresAt = expiresAt; self.hasPasskey = hasPasskey
    }
}

/// Verification status is supplied by the provider; linked metadata alone does not prove a ceremony.
public struct VegaNativeConnectionState: Codable, Equatable, Sendable {
    public enum PasskeyStatus: String, Codable, Sendable {
        case checking, unverified, verified, usedForSignIn, notLinked
    }
    public var passkeyStatus: PasskeyStatus
    public var deviceName: String?
    public init(passkeyStatus: PasskeyStatus, deviceName: String? = nil) {
        self.passkeyStatus = passkeyStatus; self.deviceName = deviceName
    }
}

public struct VegaNativeEmailChallenge: Codable, Equatable, Sendable {
    public var id: String
    public var email: String
    public var expiresAt: Double
    public var resendAllowedAt: Double?
    public var codeLength: Int
    public init(id: String, email: String, expiresAt: Double, resendAllowedAt: Double? = nil, codeLength: Int = 6) {
        self.id = id; self.email = email; self.expiresAt = expiresAt
        self.resendAllowedAt = resendAllowedAt; self.codeLength = codeLength
    }
}

public struct VegaNativeWallet: Codable, Equatable, Sendable {
    public var id: String
    public var address: String
    public var network: VegaAccountModalConfiguration.Network
    /// Exact decimal display values supplied by the wallet adapter, never floating-point money.
    public var balance: String?
    public var availableBalance: String?
    public var currency: String
    public var isLoading: Bool
    public var error: String?
    public init(id: String, address: String, network: VegaAccountModalConfiguration.Network,
                balance: String? = nil, availableBalance: String? = nil, currency: String = "SOL",
                isLoading: Bool = false, error: String? = nil) {
        self.id = id; self.address = address; self.network = network; self.balance = balance
        self.availableBalance = availableBalance; self.currency = currency
        self.isLoading = isLoading; self.error = error
    }
}

public struct VegaNativeWalletSession: Codable, Equatable, Sendable {
    public enum Status: String, Codable, Sendable { case inactive, active, expired, revoked, exhausted, unavailable }
    public var id: String
    public var status: Status
    public var expiresAt: Double?
    public var remainingUses: Int?
    public var details: [VegaNativeDetail]
    public init(id: String, status: Status, expiresAt: Double? = nil, remainingUses: Int? = nil, details: [VegaNativeDetail] = []) {
        self.id = id; self.status = status; self.expiresAt = expiresAt
        self.remainingUses = remainingUses; self.details = details
    }
}

public struct VegaNativeTransaction: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case grant, revoke, transfer, activate }
    public enum Status: String, Codable, Sendable { case pending, confirmed, failed, unknown }
    public var operationId: String
    public var signature: String?
    public var kind: Kind
    public var status: Status
    public var canResume: Bool
    public var explorerURL: URL?
    public init(operationId: String, signature: String? = nil, kind: Kind, status: Status,
                canResume: Bool = false, explorerURL: URL? = nil) {
        self.operationId = operationId; self.signature = signature; self.kind = kind
        self.status = status; self.canResume = canResume; self.explorerURL = explorerURL
    }
}

public struct VegaNativePaymentRequest: Codable, Equatable, Sendable {
    public var id: String
    public var amount: String
    public var currency: String
    public var recipient: String
    public var note: String?
    public var accountLabel: String
    public var networkLabel: String
    public var fundingRequired: Bool
    public var shortfall: String?
    public var expiresAt: Double?
    public init(id: String, amount: String, currency: String, recipient: String, note: String? = nil,
                accountLabel: String, networkLabel: String, fundingRequired: Bool = false,
                shortfall: String? = nil, expiresAt: Double? = nil) {
        self.id = id; self.amount = amount; self.currency = currency; self.recipient = recipient
        self.note = note; self.accountLabel = accountLabel; self.networkLabel = networkLabel
        self.fundingRequired = fundingRequired; self.shortfall = shortfall; self.expiresAt = expiresAt
    }
}

public struct VegaNativeCompletion: Codable, Equatable, Sendable {
    public enum Phase: String, Codable, Sendable { case loading, success, closing, denied }
    public var phase: Phase
    public var title: String
    public var message: String?
    public init(phase: Phase, title: String, message: String? = nil) {
        self.phase = phase; self.title = title; self.message = message
    }
}

/// Public presentation data from the native provider. Never include secrets, OTP codes or bearer tokens.
public struct VegaNativeSnapshot: Codable, Equatable, Sendable {
    /// Replace on logout/account replacement, including same-account relogin. Refresh the presenter immediately.
    public var contextId: String
    public var account: VegaAccountSnapshot
    public var identity: VegaNativeIdentity?
    public var auth: VegaNativeAuthState?
    public var portal: VegaNativePortalState?
    public var agent: VegaNativeAgentState?
    public var capabilities: Set<VegaNativeCapability>
    public var connection: VegaNativeConnectionState?
    public var emailChallenge: VegaNativeEmailChallenge?
    public var wallet: VegaNativeWallet?
    public var walletSession: VegaNativeWalletSession?
    public var transaction: VegaNativeTransaction?
    public var grants: [VegaModalAgentGrant]
    public var permissions: [VegaNativeDetail]
    public var completion: VegaNativeCompletion?
    public var isLoading: Bool
    public init(contextId: String, account: VegaAccountSnapshot = .init(), identity: VegaNativeIdentity? = nil,
                capabilities: Set<VegaNativeCapability> = [], auth: VegaNativeAuthState? = nil,
                portal: VegaNativePortalState? = nil, agent: VegaNativeAgentState? = nil, connection: VegaNativeConnectionState? = nil, emailChallenge: VegaNativeEmailChallenge? = nil,
                wallet: VegaNativeWallet? = nil, walletSession: VegaNativeWalletSession? = nil,
                transaction: VegaNativeTransaction? = nil,
                grants: [VegaModalAgentGrant] = [], permissions: [VegaNativeDetail] = [],
                completion: VegaNativeCompletion? = nil, isLoading: Bool = false) {
        self.contextId = contextId; self.account = account; self.identity = identity; self.capabilities = capabilities
        self.auth = auth; self.portal = portal; self.agent = agent; self.connection = connection
        self.emailChallenge = emailChallenge; self.wallet = wallet; self.walletSession = walletSession
        self.transaction = transaction; self.grants = grants
        self.permissions = permissions; self.completion = completion; self.isLoading = isLoading
    }
}

/// Commands carry the exact reviewed identity/request, not display-only permission to spend.
/// The host validates deployment, session, current chain state and durable operation identity before mutations.
public enum VegaNativeAction: Equatable, Sendable {
    case auth(VegaNativeAuthAction), portal(VegaNativePortalAction), agent(VegaNativeAgentAction)
    case sendEmail(email: String)
    case verifyEmail(challengeId: String, code: String)
    case resendEmail(challengeId: String)
    case setupPasskey, setupWallet
    case refreshWallet(walletId: String)
    case send(walletId: String, recipient: String, amount: String, currency: String)
    case requestAirdrop(walletId: String)
    case refreshWalletSession(walletId: String)
    case activateWalletSession(walletId: String), revokeWalletSession(walletId: String, sessionId: String)
    case refreshTransaction(operationId: String), resumeTransaction(operationId: String)
    case acknowledgeTransaction(operationId: String, signature: String?)
    case approvePayment(VegaNativePaymentRequest)
}
