import Foundation

/// Provider/cookie identity. This is distinct from a wallet address or a provider account session.
public struct VegaNativePortalIdentity: Codable, Equatable, Sendable {
    public var accountId: String
    public var name: String
    public var email: String?
    public init(accountId: String, name: String, email: String? = nil) {
        self.accountId = accountId; self.name = name; self.email = email
    }
}

public enum VegaNativePortalPhase: String, Codable, Sendable {
    case loading, available, unavailable, unbound, pending, error
}

public struct VegaNativePortalPasskey: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var createdAt: Double
    public var lastUsedAt: Double?
    public var authenticatorName: String?
    public var aaguid: String?
    public var deviceType: String?
    public var backedUp: Bool?
    public var transports: [String]
    public var isMain: Bool
    public var isCurrent: Bool
    public var canManage: Bool
    public var removable: Bool
    public var lastVerifiedAt: Double?
    public init(id: String, name: String, createdAt: Double, lastUsedAt: Double? = nil,
                authenticatorName: String? = nil, aaguid: String? = nil, deviceType: String? = nil,
                backedUp: Bool? = nil, transports: [String] = [], isMain: Bool = false,
                isCurrent: Bool = false, canManage: Bool = false, removable: Bool = false,
                lastVerifiedAt: Double? = nil) {
        self.id = id; self.name = name; self.createdAt = createdAt; self.lastUsedAt = lastUsedAt
        self.authenticatorName = authenticatorName; self.aaguid = aaguid; self.deviceType = deviceType
        self.backedUp = backedUp; self.transports = transports; self.isMain = isMain
        self.isCurrent = isCurrent; self.canManage = canManage; self.removable = removable
        self.lastVerifiedAt = lastVerifiedAt
    }
}

/// Retained enrollment recovery identity, never a replacement enrollment request.
public struct VegaNativePortalPasskeyRecovery: Codable, Equatable, Sendable {
    public var operationId: String
    public var credentialId: String
    public var message: String
    public init(operationId: String, credentialId: String, message: String) {
        self.operationId = operationId; self.credentialId = credentialId; self.message = message
    }
}

public struct VegaNativePortalPasskeys: Codable, Equatable, Sendable {
    public var phase: VegaNativePortalPhase
    public var keys: [VegaNativePortalPasskey]
    /// Server-confirmed management authority, never inferred from possession of public grant data.
    public var canManage: Bool
    public var recovery: VegaNativePortalPasskeyRecovery?
    public var error: String?
    public init(phase: VegaNativePortalPhase = .unavailable, keys: [VegaNativePortalPasskey] = [],
                canManage: Bool = false, recovery: VegaNativePortalPasskeyRecovery? = nil, error: String? = nil) {
        self.phase = phase; self.keys = keys; self.canManage = canManage; self.recovery = recovery; self.error = error
    }
}

public struct VegaNativePortalWalletBinding: Codable, Equatable, Sendable {
    public var walletAddress: String
    public var vaultAddress: String
    public var programAddress: String
    public var genesisHash: String
    public var network: VegaAccountModalConfiguration.Network
    public init(walletAddress: String, vaultAddress: String, programAddress: String, genesisHash: String,
                network: VegaAccountModalConfiguration.Network) {
        self.walletAddress = walletAddress; self.vaultAddress = vaultAddress; self.programAddress = programAddress
        self.genesisHash = genesisHash; self.network = network
    }
}

public enum VegaNativePortalGrantStatus: String, Codable, CaseIterable, Sendable {
    case active, pending, notStarted = "not-started", expired, revoked, exhausted, unavailable
}

/// Every field identifying the exact chain revision approved for revocation.
public struct VegaNativePortalGrantRevision: Codable, Equatable, Sendable {
    public enum Authority: Codable, Equatable, Sendable {
        case cryptographic(algorithm: String)
        case native(address: String)
    }
    public var grantId: String
    public var signerAddress: String
    public var policyAddress: String
    public var controlAddress: String
    public var policyVersion: String
    public var policyHash: String
    /// Canonical bytes supplied and verified by the host. UI never reconstructs a binary policy.
    public var policyBase64: String
    public var sequence: String
    public var enrollmentEpoch: String
    public var controlEpoch: String
    public var walletNonce: String
    public var authority: Authority
    public init(grantId: String, signerAddress: String, policyAddress: String, controlAddress: String,
                policyVersion: String, policyHash: String, policyBase64: String, sequence: String,
                enrollmentEpoch: String, controlEpoch: String, walletNonce: String, authority: Authority) {
        self.grantId = grantId; self.signerAddress = signerAddress; self.policyAddress = policyAddress
        self.controlAddress = controlAddress; self.policyVersion = policyVersion; self.policyHash = policyHash
        self.policyBase64 = policyBase64; self.sequence = sequence; self.enrollmentEpoch = enrollmentEpoch
        self.controlEpoch = controlEpoch; self.walletNonce = walletNonce; self.authority = authority
    }
}

public struct VegaNativePortalGrant: Codable, Equatable, Sendable, Identifiable {
    public var id: String { revision.policyAddress }
    public var revision: VegaNativePortalGrantRevision
    public var status: VegaNativePortalGrantStatus
    public var signerStatus: String
    public var grantStatus: String
    public var mode: String
    public var createdAt: Double?
    /// Exact Unix seconds, including values outside Foundation Date's supported range.
    public var validFrom: String
    public var validUntil: String
    public var remainingTransactions: String?
    public var remainingNative: String
    public var remainingTokens: [String]
    public var tokenDecimals: [Int?]
    /// Host-decoded policy, including all rules. Encode large integers and money as strings.
    public var policy: VegaUIJSON
    public var details: [VegaNativeDetail]
    public init(revision: VegaNativePortalGrantRevision, status: VegaNativePortalGrantStatus,
                signerStatus: String, grantStatus: String, mode: String, createdAt: Double? = nil,
                validFrom: String, validUntil: String, remainingTransactions: String? = nil,
                remainingNative: String, remainingTokens: [String] = [], tokenDecimals: [Int?] = [],
                policy: VegaUIJSON, details: [VegaNativeDetail] = []) {
        self.revision = revision; self.status = status; self.signerStatus = signerStatus
        self.grantStatus = grantStatus; self.mode = mode; self.createdAt = createdAt
        self.validFrom = validFrom; self.validUntil = validUntil; self.remainingTransactions = remainingTransactions
        self.remainingNative = remainingNative; self.remainingTokens = remainingTokens
        self.tokenDecimals = tokenDecimals; self.policy = policy; self.details = details
    }
}

public struct VegaNativePortalGrants: Codable, Equatable, Sendable {
    public var phase: VegaNativePortalPhase
    public var accountId: String
    public var checkedAt: Double?
    public var wallet: VegaNativePortalWalletBinding?
    public var permissionVersion: String?
    public var policyEnrollment: Bool
    public var observedSlot: String?
    public var chainTime: String?
    public var grants: [VegaNativePortalGrant]
    public var pendingOperationId: String?
    public var error: String?
    public init(phase: VegaNativePortalPhase = .unavailable, accountId: String, checkedAt: Double? = nil,
                wallet: VegaNativePortalWalletBinding? = nil, permissionVersion: String? = nil,
                policyEnrollment: Bool = false, observedSlot: String? = nil, chainTime: String? = nil,
                grants: [VegaNativePortalGrant] = [], pendingOperationId: String? = nil, error: String? = nil) {
        self.phase = phase; self.accountId = accountId; self.checkedAt = checkedAt; self.wallet = wallet
        self.permissionVersion = permissionVersion; self.policyEnrollment = policyEnrollment
        self.observedSlot = observedSlot; self.chainTime = chainTime; self.grants = grants
        self.pendingOperationId = pendingOperationId; self.error = error
    }
}

/// A value captured when details open. Hosts must revalidate this exact revision and identity before signing.
public struct VegaNativePortalGrantReview: Codable, Equatable, Sendable {
    public let contextId: String
    public let accountId: String
    public let wallet: VegaNativePortalWalletBinding
    public let observedSlot: String?
    public let grant: VegaNativePortalGrant
    public init(contextId: String, accountId: String, wallet: VegaNativePortalWalletBinding,
                observedSlot: String? = nil, grant: VegaNativePortalGrant) {
        self.contextId = contextId; self.accountId = accountId; self.wallet = wallet
        self.observedSlot = observedSlot; self.grant = grant
    }
}

public struct VegaNativePortalPasskeyReview: Codable, Equatable, Sendable {
    public let contextId: String
    public let identity: VegaNativePortalIdentity
    public let passkey: VegaNativePortalPasskey
    public init(contextId: String, identity: VegaNativePortalIdentity, passkey: VegaNativePortalPasskey) {
        self.contextId = contextId; self.identity = identity; self.passkey = passkey
    }
}

public struct VegaNativePortalHistoryEntry: Codable, Equatable, Sendable, Identifiable {
    public enum Kind: String, Codable, Sendable { case walletConnection = "wallet-connection", solTransfer = "sol-transfer" }
    public enum Status: String, Codable, Sendable { case pending, confirmed, failed }
    public var id: String
    public var kind: Kind
    public var origin: String
    public var approvedAt: Double
    public var status: Status
    public var walletAddress: String
    public var network: VegaAccountModalConfiguration.Network
    public var recipient: String?
    public var amountLamports: String?
    public var signature: String?
    public var explorerURL: URL?
    public var details: [VegaNativeDetail]
    public init(id: String, kind: Kind, origin: String, approvedAt: Double, status: Status,
                walletAddress: String, network: VegaAccountModalConfiguration.Network, recipient: String? = nil,
                amountLamports: String? = nil, signature: String? = nil, explorerURL: URL? = nil,
                details: [VegaNativeDetail] = []) {
        self.id = id; self.kind = kind; self.origin = origin; self.approvedAt = approvedAt
        self.status = status; self.walletAddress = walletAddress; self.network = network
        self.recipient = recipient; self.amountLamports = amountLamports; self.signature = signature
        self.explorerURL = explorerURL; self.details = details
    }
}

public struct VegaNativePortalHistory: Codable, Equatable, Sendable {
    public var phase: VegaNativePortalPhase
    public var accountId: String
    public var checkedAt: Double?
    public var entries: [VegaNativePortalHistoryEntry]
    public var error: String?
    public init(phase: VegaNativePortalPhase = .unavailable, accountId: String, checkedAt: Double? = nil,
                entries: [VegaNativePortalHistoryEntry] = [], error: String? = nil) {
        self.phase = phase; self.accountId = accountId; self.checkedAt = checkedAt
        self.entries = entries; self.error = error
    }
}

/// Host-owned portal state. No password, OTP or private credential material belongs in this snapshot.
public struct VegaNativePortalState: Codable, Equatable, Sendable {
    public var phase: VegaNativePortalPhase
    public var identity: VegaNativePortalIdentity?
    public var supportedActions: Set<String>
    public var emailChallenge: VegaNativeEmailChallenge?
    public var passkeys: VegaNativePortalPasskeys
    public var grants: VegaNativePortalGrants?
    public var history: VegaNativePortalHistory?
    /// Only provider-confirmed status messages, never optimistic success.
    public var notice: String?
    public var error: String?
    public init(phase: VegaNativePortalPhase = .unavailable, identity: VegaNativePortalIdentity? = nil,
                supportedActions: Set<String> = [], emailChallenge: VegaNativeEmailChallenge? = nil,
                passkeys: VegaNativePortalPasskeys = .init(), grants: VegaNativePortalGrants? = nil,
                history: VegaNativePortalHistory? = nil, notice: String? = nil, error: String? = nil) {
        self.phase = phase; self.identity = identity; self.supportedActions = supportedActions
        self.emailChallenge = emailChallenge; self.passkeys = passkeys; self.grants = grants
        self.history = history; self.notice = notice; self.error = error
    }
}

/// Dispatch once; the host owns authentication, fresh main-key approval, durable operations and validation.
/// Password/code arguments are transient command inputs and must never be logged or stored in snapshots.
public enum VegaNativePortalAction: Codable, Equatable, Sendable {
    public enum Name: String, Codable, CaseIterable, Sendable {
        case refreshProfile, updateProfile, startEmailLink, verifyEmailLink, changePassword
        case refreshPasskeys, addPasskey, addHybridPasskey, verifyPasskey, removePasskey, resumePasskeySetup
        case refreshGrants, revokeGrant, refreshHistory
    }
    case refreshProfile(expectedAccountId: String)
    case updateProfile(expectedAccountId: String, name: String)
    case startEmailLink(expectedAccountId: String, email: String)
    case verifyEmailLink(expectedAccountId: String, challengeId: String, email: String, code: String)
    case changePassword(expectedAccountId: String, currentPassword: String, newPassword: String)
    case refreshPasskeys(expectedAccountId: String)
    case addPasskey(expectedAccountId: String)
    case addHybridPasskey(expectedAccountId: String)
    case verifyPasskey(VegaNativePortalPasskeyReview)
    case removePasskey(VegaNativePortalPasskeyReview)
    case resumePasskeySetup(expectedAccountId: String, operationId: String, credentialId: String)
    case refreshGrants(expectedAccountId: String)
    case revokeGrant(VegaNativePortalGrantReview)
    case refreshHistory(expectedAccountId: String)
    public var name: String {
        switch self {
        case .refreshProfile: return Name.refreshProfile.rawValue
        case .updateProfile: return Name.updateProfile.rawValue
        case .startEmailLink: return Name.startEmailLink.rawValue
        case .verifyEmailLink: return Name.verifyEmailLink.rawValue
        case .changePassword: return Name.changePassword.rawValue
        case .refreshPasskeys: return Name.refreshPasskeys.rawValue
        case .addPasskey: return Name.addPasskey.rawValue
        case .addHybridPasskey: return Name.addHybridPasskey.rawValue
        case .verifyPasskey: return Name.verifyPasskey.rawValue
        case .removePasskey: return Name.removePasskey.rawValue
        case .resumePasskeySetup: return Name.resumePasskeySetup.rawValue
        case .refreshGrants: return Name.refreshGrants.rawValue
        case .revokeGrant: return Name.revokeGrant.rawValue
        case .refreshHistory: return Name.refreshHistory.rawValue
        }
    }

    /// Presentation guard only. The host still verifies current cookie identity, main-key approval,
    /// wallet deployment and finalized chain state immediately before performing the command.
    /// `identityId` must be the authenticated portal identity, never a public wallet address.
    public func isCurrent(in state: VegaNativePortalState, contextId: String, identityId: String,
                          isExpired: (Double?) -> Bool) -> Bool {
        guard state.supportedActions.contains(name), let identity = state.identity,
              !identity.accountId.isEmpty, identity.accountId == identityId else { return false }
        switch self {
        case .refreshProfile(let id), .refreshPasskeys(let id), .refreshGrants(let id), .refreshHistory(let id):
            return id == identity.accountId
        case .updateProfile(let id, let name):
            return state.phase == .available && id == identity.accountId &&
                !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .startEmailLink(let id, let email):
            return state.phase == .available && id == identity.accountId && identity.email == nil &&
                email.contains("@") && !email.contains(where: \.isWhitespace) &&
                (state.emailChallenge?.resendAllowedAt.map { $0.isFinite && isExpired($0) } ?? true)
        case .verifyEmailLink(let id, let challengeId, let email, let code):
            guard state.phase == .available, id == identity.accountId, identity.email == nil,
                  let challenge = state.emailChallenge, challenge.id == challengeId,
                  challenge.email == email, challenge.expiresAt.isFinite, !isExpired(challenge.expiresAt)
            else { return false }
            return challenge.codeLength > 0 && code.utf8.count == challenge.codeLength &&
                code.utf8.allSatisfy { $0 >= 48 && $0 <= 57 }
        case .changePassword(let id, let currentPassword, let newPassword):
            return state.phase == .available && id == identity.accountId && identity.email != nil &&
                !currentPassword.isEmpty && (8...128).contains(newPassword.count)
        case .addPasskey(let id), .addHybridPasskey(let id):
            return state.phase == .available && id == identity.accountId && state.passkeys.phase == .available &&
                state.passkeys.canManage && state.passkeys.recovery == nil
        case .verifyPasskey(let review):
            return state.phase == .available && review.contextId == contextId && review.identity == identity &&
                state.passkeys.phase == .available && state.passkeys.recovery == nil &&
                state.passkeys.keys.contains(review.passkey)
        case .removePasskey(let review):
            return state.phase == .available && review.contextId == contextId && review.identity == identity &&
                state.passkeys.phase == .available && state.passkeys.recovery == nil && state.passkeys.canManage &&
                review.passkey.removable && !review.passkey.isMain && state.passkeys.keys.contains(review.passkey)
        case .resumePasskeySetup(let id, let operationId, let credentialId):
            return id == identity.accountId && !operationId.isEmpty && !credentialId.isEmpty &&
                state.passkeys.recovery?.operationId == operationId && state.passkeys.recovery?.credentialId == credentialId
        case .revokeGrant(let review):
            return review.isCurrent(in: state, contextId: contextId) && state.grants?.pendingOperationId == nil
        }
    }
}

public extension VegaNativePortalGrantReview {
    /// An immutable review never silently follows a replacement policy, even at the same address.
    func isCurrent(in state: VegaNativePortalState, contextId: String) -> Bool {
        guard self.contextId == contextId, state.phase == .available, state.identity?.accountId == accountId,
              let grants = state.grants, grants.phase == .available, grants.error == nil,
              grants.accountId == accountId, grants.wallet == wallet,
              !grant.revision.grantId.isEmpty, !grant.revision.policyAddress.isEmpty,
              !grant.revision.signerAddress.isEmpty, !grant.revision.policyHash.isEmpty,
              !grant.revision.policyVersion.isEmpty, !grant.revision.policyBase64.isEmpty,
              grant.status != .revoked, grant.signerStatus != "revoked", grant.grantStatus != "revoked",
              grants.grants.filter({ $0.id == grant.id }).count == 1
        else { return false }
        return grants.grants.contains(grant)
    }
}
