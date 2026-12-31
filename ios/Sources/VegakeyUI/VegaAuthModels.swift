import Foundation

/// Public display state for the host's authentication lifecycle. Never store passwords,
/// verification codes, OAuth codes, signed queries, or bearer credentials here.
public struct VegaNativeAuthState: Codable, Equatable, Sendable {
    public enum Step: String, Codable, Sendable {
        case identifier, password, verification
        case createPassword = "create-password", createPasskey = "create-passkey", finishWallet = "finish-wallet"
        case complete, consent, callback, error, loading
    }
    public enum Mode: String, Codable, CaseIterable, Sendable {
        case signIn = "sign-in", create
    }
    public var step: Step
    public var mode: Mode
    /// Trusted native route for this host-owned phase; the presenter prioritizes it after refresh.
    public var screen: VegaNativeScreen?
    public var email: String?
    public var passkeyRequired: Bool
    public var passwordMinimumLength: Int
    public var passwordMaximumLength: Int
    public var message: String?
    public var error: String?
    public var oauth: VegaNativeOAuthContext?
    /// Explicit command names implemented by the host. Absence never implies support.
    public var supportedActions: Set<String>
    public init(step: Step, mode: Mode, screen: VegaNativeScreen? = nil, email: String? = nil, passkeyRequired: Bool = false,
                passwordMinimumLength: Int = 8, passwordMaximumLength: Int = 128,
                message: String? = nil, error: String? = nil, oauth: VegaNativeOAuthContext? = nil,
                supportedActions: Set<String> = []) {
        self.step = step; self.mode = mode; self.screen = screen; self.email = email; self.passkeyRequired = passkeyRequired
        self.passwordMinimumLength = passwordMinimumLength; self.passwordMaximumLength = passwordMaximumLength
        self.message = message; self.error = error; self.oauth = oauth; self.supportedActions = supportedActions
    }
}

/// Trusted display facts only. The host retains and validates the OAuth request and callback.
public struct VegaNativeOAuthContext: Codable, Equatable, Sendable {
    public enum Status: String, Codable, Sendable { case pending, completed, cancelled, failed }
    public var requestId: String
    public var clientName: String
    public var origin: String?
    public var permissions: [String]
    public var accountLabel: String?
    public var expiresAt: Double?
    public var status: Status
    public init(requestId: String, clientName: String, origin: String? = nil, permissions: [String] = [],
                accountLabel: String? = nil, expiresAt: Double? = nil, status: Status = .pending) {
        self.requestId = requestId; self.clientName = clientName; self.origin = origin
        self.permissions = permissions; self.accountLabel = accountLabel; self.expiresAt = expiresAt; self.status = status
    }
}

/// Transient commands. Hosts must never persist or log secret arguments, and must validate
/// the active identity, challenge, and OAuth request before performing an operation.
public enum VegaNativeAuthAction: Codable, Equatable, Sendable {
    case selectMode(VegaNativeAuthState.Mode)
    case password(email: String, password: String, mode: VegaNativeAuthState.Mode)
    case signInWithPasskey, createAccountWithPasskey, signInWithPhone, skipPasskey
    case approveOAuth(requestId: String), denyOAuth(requestId: String)
    case finishOAuth(requestId: String), retryOAuth(requestId: String)
    public var name: String {
        switch self {
        case .selectMode: return "selectMode"
        case .password: return "password"
        case .signInWithPasskey: return "signInWithPasskey"
        case .createAccountWithPasskey: return "createAccountWithPasskey"
        case .signInWithPhone: return "signInWithPhone"
        case .skipPasskey: return "skipPasskey"
        case .approveOAuth: return "approveOAuth"
        case .denyOAuth: return "denyOAuth"
        case .finishOAuth: return "finishOAuth"
        case .retryOAuth: return "retryOAuth"
        }
    }
}
