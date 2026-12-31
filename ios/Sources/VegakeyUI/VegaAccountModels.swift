import Foundation
import VegakeyAccountCore

/// JSON crossing the presentation boundary. Never include private keys, PRF output or bearer credentials.
/// Shares the account transport's JSON representation, preserving the UI-facing name.
public typealias VegaUIJSON = VegaJSON

public struct VegaModalAccount: Codable, Equatable, Sendable {
    public var id: String
    public var address: String
    public var chain: String
    public init(id: String, address: String, chain: String) {
        self.id = id; self.address = address; self.chain = chain
    }
}

public struct VegaModalSession: Codable, Equatable, Sendable {
    public var id: String
    public var account: VegaModalAccount
    /// Epoch milliseconds, matching the TypeScript account contract.
    public var expiresAt: Double
    public init(id: String, account: VegaModalAccount, expiresAt: Double) {
        self.id = id; self.account = account; self.expiresAt = expiresAt
    }
}

public enum VegaAgentScope: String, Codable, Sendable {
    case accountRead = "account:read", transactionsPrepare = "transactions:prepare"
    case transactionsSign = "transactions:sign", transactionsSend = "transactions:send"
}

public struct VegaModalAgentAccess: Codable, Equatable, Sendable {
    public var agentId: String
    public var scopes: [VegaAgentScope]
    public var expiresAt: Double
    public init(agentId: String, scopes: [VegaAgentScope], expiresAt: Double) {
        self.agentId = agentId; self.scopes = scopes; self.expiresAt = expiresAt
    }
}

public struct VegaModalAgentGrant: Codable, Equatable, Sendable {
    public var id: String
    public var accountId: String
    public var sessionId: String
    public var agentId: String
    public var scopes: [VegaAgentScope]
    public var expiresAt: Double
    public var createdAt: Double
    public var revokedAt: Double?
    public init(id: String, accountId: String, sessionId: String, agentId: String,
                scopes: [VegaAgentScope], expiresAt: Double, createdAt: Double, revokedAt: Double? = nil) {
        self.id = id; self.accountId = accountId; self.sessionId = sessionId; self.agentId = agentId
        self.scopes = scopes; self.expiresAt = expiresAt; self.createdAt = createdAt; self.revokedAt = revokedAt
    }
}

public enum VegaAccountOperation: String, Codable, Sendable {
    case createAccount, signIn, restore, signOut, grantAgentAccess, listAgentGrants, revokeAgentAccess
}

public struct VegaModalError: Error, Codable, Equatable, Sendable, LocalizedError {
    public var code: String
    public var message: String
    public var errorDescription: String? { message }
    public init(code: String, message: String) { self.code = code; self.message = message }
}

public struct VegaAccountSnapshot: Codable, Equatable, Sendable {
    public enum Status: String, Codable, Sendable { case signedOut = "signed-out", signedIn = "signed-in", closed }
    public var status: Status
    public var session: VegaModalSession?
    public var pendingOperations: [VegaAccountOperation]
    public var isRestoring: Bool
    public var error: VegaModalError?
    public init(status: Status = .signedOut, session: VegaModalSession? = nil,
                pendingOperations: [VegaAccountOperation] = [], isRestoring: Bool = false, error: VegaModalError? = nil) {
        self.status = status; self.session = session; self.pendingOperations = pendingOperations
        self.isRestoring = isRestoring; self.error = error
    }
    // JSON must contain session:null; TypeScript does not treat an omitted session as its contract.
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(status, forKey: .status)
        try container.encode(session, forKey: .session)
        try container.encode(pendingOperations, forKey: .pendingOperations)
        try container.encode(isRestoring, forKey: .isRestoring)
        try container.encodeIfPresent(error, forKey: .error)
    }
}

/// All authorization is performed by the host. Display metadata never grants authority.
public struct VegaAccountModalConfiguration: Codable, Equatable, Sendable {
    public enum Mode: String, Codable, Sendable { case signIn = "sign-in", agentAccess = "agent-access", account, paymentRequest = "payment-request" }
    public enum Appearance: String, Codable, Sendable { case light, dark }
    public enum Network: String, Codable, Sendable { case mainnet, testnet, devnet, localnet }
    public enum Action: String, Codable, Sendable { case approveSignIn, approvePayment, verifyPasskey, deposit }
    public var mode: Mode
    public var appearance: Appearance
    public var network: Network?
    public var requestingOrigin: String?
    public var requestingAppName: String?
    public var requestedPermissions: [String]?
    public var grantDetails: [VegaUIJSON]?
    public var signInRequestKind: String?
    /// Requested sign-in deadline in Unix epoch milliseconds. The presentation uses a fixed
    /// seven-day fallback when omitted and shows the provider's confirmed expiry when available.
    /// Display metadata never creates, renews or extends a provider session.
    public var signInExpiresAt: Double?
    public var signInReviewNotice: String?
    public var buttonStyle: VegaUIJSON?
    public var security: VegaUIJSON?
    public var agentAccess: VegaModalAgentAccess?
    public var passkeyDeviceName: String?
    /// Only enable callbacks the host actually implements.
    public var actions: [Action]
    /// When set, renders the actual shared approval review instead of the account surface.
    public var approvalReview: VegaApprovalReviewRequest?
    /// Trusted initial route, for native navigation/deep links. Authentication is still checked by the host.
    public var initialScreen: VegaNativeScreen?
    public var nativePaymentRequest: VegaNativePaymentRequest?
    /// Display-only recipient constraint; the host must bind it to the prepared transfer too.
    public var sendRecipient: String?
    public init(mode: Mode = .signIn, appearance: Appearance = .light, actions: [Action] = []) {
        self.mode = mode; self.appearance = appearance; self.actions = actions
    }
}

public enum VegaAccountAction: Equatable, Sendable {
    case createAccount, signIn, restore, signOut
    case grantAgentAccess(VegaModalAgentAccess), listAgentGrants, revokeAgentAccess(grantId: String)
    case resetError, close, dismiss, deny, verifyPasskey, deposit
    /// The host must revalidate this identity against its current authenticated session.
    case approveSignIn(identity: VegaUIJSON)
    /// The host must authorize and execute the immutable prepared payment, not trust display fields.
    case approvePayment(request: VegaUIJSON)
    /// Revalidate and sign the exact request in the native host after this explicit approval.
    case approveRequest(VegaApprovalReviewRequest)
    case denyRequest(VegaApprovalReviewRequest)
    case native(VegaNativeAction)
}

/// Typed results returned by a native account host.
public enum VegaAccountActionResult: Equatable, Sendable {
    case none, session(VegaModalSession?), grant(VegaModalAgentGrant), grants([VegaModalAgentGrant])
    case presentation(VegaNativeSnapshot)
}

@MainActor public protocol VegaAccountModalHost: AnyObject {
    /// A public view of the real provider's current state. This does not initiate authentication.
    func getState() -> VegaAccountSnapshot
    func getPresentation() -> VegaNativeSnapshot
    /// Cancel underlying native work when this task is cancelled. Do not automatically retry mutations.
    func handle(_ action: VegaAccountAction) async throws -> VegaAccountActionResult
}

public extension VegaAccountModalHost {
    /// Compatibility for basic account-only hosts. Rich native flows provide a full snapshot.
    func getPresentation() -> VegaNativeSnapshot {
        let account = getState()
        let identity = account.session.map {
            VegaNativeIdentity(id: $0.account.id, label: $0.account.address, method: .account,
                               expiresAt: $0.expiresAt, hasPasskey: true)
        }
        return VegaNativeSnapshot(contextId: account.session?.id ?? "signed-out", account: account,
            identity: identity, capabilities: [.createAccount, .signIn, .restore, .signOut,
                .grantAgentAccess, .listAgentGrants, .revokeAgentAccess, .approveRequest, .denyRequest])
    }
}

public struct VegaApprovalReviewAgent: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var publicKey: VegaUIJSON
    public init(id: String, name: String, publicKey: VegaUIJSON) {
        self.id = id; self.name = name; self.publicKey = publicKey
    }
}

public enum VegaApprovalReviewContent: Codable, Equatable, Sendable {
    case message(message: String, purpose: String)
    case action(type: String, resource: String, parameters: VegaUIJSON, description: String? = nil)
    case grant(agent: VegaApprovalReviewAgent, policy: VegaUIJSON)
    private enum Keys: String, CodingKey { case kind, message, purpose, type, resource, parameters, description, agent, policy }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "message": self = .message(message: try c.decode(String.self, forKey: .message), purpose: try c.decode(String.self, forKey: .purpose))
        case "action": self = .action(type: try c.decode(String.self, forKey: .type), resource: try c.decode(String.self, forKey: .resource), parameters: try c.decode(VegaUIJSON.self, forKey: .parameters), description: try c.decodeIfPresent(String.self, forKey: .description))
        case "grant": self = .grant(agent: try c.decode(VegaApprovalReviewAgent.self, forKey: .agent), policy: try c.decode(VegaUIJSON.self, forKey: .policy))
        default: throw VegaModalError(code: "INVALID_INPUT", message: "Unsupported approval review.")
        }
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .message(let message, let purpose):
            try c.encode("message", forKey: .kind); try c.encode(message, forKey: .message); try c.encode(purpose, forKey: .purpose)
        case .action(let type, let resource, let parameters, let description):
            try c.encode("action", forKey: .kind); try c.encode(type, forKey: .type); try c.encode(resource, forKey: .resource)
            try c.encode(parameters, forKey: .parameters); try c.encodeIfPresent(description, forKey: .description)
        case .grant(let agent, let policy):
            try c.encode("grant", forKey: .kind); try c.encode(agent, forKey: .agent); try c.encode(policy, forKey: .policy)
        }
    }
}

/// Immutable review facts from the trusted host; never populate these from arbitrary URL parameters.
public struct VegaApprovalReviewRequest: Codable, Equatable, Sendable {
    public struct Context: Codable, Equatable, Sendable {
        public var wallet: String
        public var network: String
        public init(wallet: String, network: String) { self.wallet = wallet; self.network = network }
    }
    public var requestId: String
    public var appName: String
    public var requestingOrigin: String
    public var subject: String
    public var expiresAt: Double
    public var context: Context?
    public var content: VegaApprovalReviewContent
    public var signedRequest: VegaUIJSON?
    public init(requestId: String, appName: String, requestingOrigin: String, subject: String,
                expiresAt: Double, content: VegaApprovalReviewContent, context: Context? = nil, signedRequest: VegaUIJSON? = nil) {
        self.requestId = requestId; self.appName = appName; self.requestingOrigin = requestingOrigin
        self.subject = subject; self.expiresAt = expiresAt; self.content = content
        self.context = context; self.signedRequest = signedRequest
    }
}
