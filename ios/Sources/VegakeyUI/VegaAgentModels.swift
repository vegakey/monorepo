import Foundation

/// Public request only. The agent's private key never crosses the presentation boundary.
public struct VegaNativeAgentRequest: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let version: Int
    public let name: String
    public let publicKey: String
    /// Preserve a supplied policy byte-for-byte; preparation must not rebuild it from editor defaults.
    public let policyBase64: String?
    public init(id: String, version: Int = 1, name: String, publicKey: String, policyBase64: String? = nil) {
        self.id = id; self.version = version; self.name = name; self.publicKey = publicKey
        self.policyBase64 = policyBase64
    }
}

public struct VegaNativeAgentOption: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let command: String
    public init(id: String, name: String, command: String) {
        self.id = id; self.name = name; self.command = command
    }
}

/// Editor strings are input to the host's policy compiler, never authorization or serialized policy.
public struct VegaNativeAgentSettings: Codable, Equatable, Sendable {
    public enum Mode: String, Codable, CaseIterable, Sendable { case transfers, programs }
    public var mode: Mode
    public var amount: String
    public var recipient: String
    public var program: String
    public var prefix: String
    public var duration: String
    public var transactions: String
    public init(mode: Mode = .transfers, amount: String = "", recipient: String = "", program: String = "",
                prefix: String = "", duration: String = "3600", transactions: String = "1") {
        self.mode = mode; self.amount = amount; self.recipient = recipient; self.program = program
        self.prefix = prefix; self.duration = duration; self.transactions = transactions
    }
}

/// The host validates the exact device request and identity before every lookup/deny/prepare action.
public struct VegaNativeAgentDevice: Codable, Equatable, Sendable {
    public enum Status: String, Codable, Sendable { case awaiting, approved, confirmed, denied, expired, ended }
    public let requestId: String
    public let identityId: String
    public let userCode: String
    public let sourceOrigin: String?
    public let expiresAt: Double
    public let status: Status
    public let operationId: String?
    public init(requestId: String, identityId: String, userCode: String, sourceOrigin: String? = nil,
                expiresAt: Double, status: Status = .awaiting, operationId: String? = nil) {
        self.requestId = requestId; self.identityId = identityId; self.userCode = userCode
        self.sourceOrigin = sourceOrigin; self.expiresAt = expiresAt; self.status = status
        self.operationId = operationId
    }
}

/// Immutable, host-verified review. Approve executes exactly these bytes and owner facts.
/// The host checks policy validity against chain time, scoped enrollment support, finite transaction
/// limits, current identity/device ownership and expiry, then binds the result to network and vault.
public struct VegaNativeAgentReview: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let identityId: String
    public let requestId: String
    public let agent: VegaNativeAgentRequest
    public let policyBase64: String
    public let network: String
    public let vault: String
    public let expiresAt: Double?
    public let device: VegaNativeAgentDevice?
    /// Complete decoded policy, with all integer/decimal quantities represented as strings.
    public let policy: VegaUIJSON
    public let summary: [VegaNativeDetail]
    public let requiresUncappedAcknowledgement: Bool
    public init(id: String, identityId: String, requestId: String, agent: VegaNativeAgentRequest,
                policyBase64: String, network: String, vault: String, expiresAt: Double? = nil,
                device: VegaNativeAgentDevice? = nil, policy: VegaUIJSON, summary: [VegaNativeDetail] = [],
                requiresUncappedAcknowledgement: Bool = false) {
        self.id = id; self.identityId = identityId; self.requestId = requestId; self.agent = agent
        self.policyBase64 = policyBase64; self.network = network; self.vault = vault
        self.expiresAt = expiresAt; self.device = device; self.policy = policy; self.summary = summary
        self.requiresUncappedAcknowledgement = requiresUncappedAcknowledgement
    }
}

public struct VegaNativeConnectedAgent: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let publicKey: String
    public let policyAddress: String
    public let permissions: String
    public let status: String
    /// Exact expiry supplied by the provider, including Unix seconds outside Date's range.
    public let expiry: String
    public init(id: String, publicKey: String, policyAddress: String, permissions: String, status: String, expiry: String) {
        self.id = id; self.publicKey = publicKey; self.policyAddress = policyAddress
        self.permissions = permissions; self.status = status; self.expiry = expiry
    }
}

public struct VegaNativeAgentOperation: Codable, Equatable, Sendable {
    public let id: String
    public let status: String
    public let canResume: Bool
    public let review: VegaNativeAgentReview?
    public init(id: String, status: String, canResume: Bool = false, review: VegaNativeAgentReview? = nil) {
        self.id = id; self.status = status; self.canResume = canResume; self.review = review
    }
}

public struct VegaNativeAgentGrantArtifact: Codable, Equatable, Sendable {
    public let review: VegaNativeAgentReview
    /// Exact public grant JSON returned by the host, for transfer to the agent. Never private keys.
    public let json: String
    public init(review: VegaNativeAgentReview, json: String) { self.review = review; self.json = json }
}

public struct VegaNativeAgentState: Codable, Equatable, Sendable {
    public enum Phase: String, Codable, Sendable { case list, start, settings, review, pending, complete, denied, ended }
    public enum Availability: String, Codable, Sendable { case available, loading, unbound, pending, unavailable }
    public var phase: Phase
    public var availability: Availability
    public var supportedActions: Set<String>
    public var agents: [VegaNativeConnectedAgent]
    public var options: [VegaNativeAgentOption]
    public var selectedOptionId: String?
    public var requests: [VegaNativeAgentRequest]
    public var selectedRequest: VegaNativeAgentRequest?
    public var settings: VegaNativeAgentSettings
    public var device: VegaNativeAgentDevice?
    public var review: VegaNativeAgentReview?
    public var operation: VegaNativeAgentOperation?
    public var artifact: VegaNativeAgentGrantArtifact?
    public var error: String?
    public init(phase: Phase = .list, availability: Availability = .available, supportedActions: Set<String> = [],
                agents: [VegaNativeConnectedAgent] = [], options: [VegaNativeAgentOption] = [],
                selectedOptionId: String? = nil, requests: [VegaNativeAgentRequest] = [],
                selectedRequest: VegaNativeAgentRequest? = nil, settings: VegaNativeAgentSettings = .init(),
                device: VegaNativeAgentDevice? = nil, review: VegaNativeAgentReview? = nil,
                operation: VegaNativeAgentOperation? = nil, artifact: VegaNativeAgentGrantArtifact? = nil, error: String? = nil) {
        self.phase = phase; self.availability = availability; self.supportedActions = supportedActions
        self.agents = agents; self.options = options; self.selectedOptionId = selectedOptionId
        self.requests = requests; self.selectedRequest = selectedRequest; self.settings = settings
        self.device = device; self.review = review; self.operation = operation; self.artifact = artifact; self.error = error
    }
}

public enum VegaNativeAgentAction: Codable, Equatable, Sendable {
    case refresh, start
    case selectOption(id: String)
    case lookupDevice(code: String)
    case selectRequest(VegaNativeAgentRequest)
    case prepare(request: VegaNativeAgentRequest, settings: VegaNativeAgentSettings?, device: VegaNativeAgentDevice?)
    case edit(VegaNativeAgentReview)
    case approve(review: VegaNativeAgentReview, uncappedAcknowledged: Bool)
    case deny(VegaNativeAgentDevice)
    /// Reconcile retained operations only. Neither action may create a replacement grant.
    case checkOperation(VegaNativeAgentOperation), resumeOperation(VegaNativeAgentOperation)
    public var name: String {
        switch self {
        case .refresh: return "refresh"
        case .start: return "start"
        case .selectOption: return "selectOption"
        case .lookupDevice: return "lookupDevice"
        case .selectRequest: return "selectRequest"
        case .prepare: return "prepare"
        case .edit: return "edit"
        case .approve: return "approve"
        case .deny: return "deny"
        case .checkOperation: return "checkOperation"
        case .resumeOperation: return "resumeOperation"
        }
    }

    /// Presenter-side stale-owner check, repeated after refreshing host state and before dispatch.
    /// This supplements the host's cryptographic/service validation; it cannot authorize a grant.
    func isCurrent(in state: VegaNativeAgentState, identityId: String,
                   isExpired: (Double?) -> Bool) -> Bool {
        guard state.supportedActions.contains(name) else { return false }
        func live(_ deadline: Double?) -> Bool {
            deadline.map { $0.isFinite && !isExpired($0) } ?? true
        }
        let retained = state.operation != nil || state.device?.status == .approved || state.device?.status == .confirmed
        func validDevice(_ device: VegaNativeAgentDevice?) -> Bool {
            guard let device else { return state.device == nil }
            return device == state.device && device.identityId == identityId &&
                device.status == .awaiting && live(device.expiresAt)
        }
        func validReview(_ review: VegaNativeAgentReview) -> Bool {
            review == state.review && review.identityId == identityId &&
                review.agent == state.selectedRequest && review.requestId == review.agent.id &&
                (review.agent.policyBase64 == nil || review.agent.policyBase64 == review.policyBase64) &&
                !review.policyBase64.isEmpty && !review.vault.isEmpty && !review.network.isEmpty &&
                live(review.expiresAt) && validDevice(review.device) &&
                (review.device == nil || review.device?.requestId == review.requestId)
        }
        switch self {
        case .refresh: return true
        case .start: return !retained
        case .selectOption(let id): return !retained && state.options.contains { $0.id == id }
        case .lookupDevice(let code):
            let raw = code.replacingOccurrences(of: "-", with: "")
            return !retained && raw.count == 8 && raw.allSatisfy { "0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains($0) }
        case .selectRequest(let request): return !retained && state.requests.contains(request)
        case .prepare(let request, let settings, let device):
            return !retained && request == state.selectedRequest && validDevice(device) &&
                (device == nil || device?.requestId == request.id) &&
                (request.policyBase64 == nil ? settings != nil : settings == nil)
        case .edit(let review): return !retained && validReview(review)
        case .approve(let review, let acknowledged):
            return !retained && validReview(review) && (!review.requiresUncappedAcknowledgement || acknowledged)
        case .deny(let device): return !retained && validDevice(device)
        case .checkOperation(let operation):
            let ownerMatches = operation.review.map { $0.identityId == identityId } ?? (state.device?.identityId == identityId)
            return (operation == state.operation && ownerMatches) || (state.operation == nil && operation.review == nil &&
                operation.id == state.device?.operationId && operation.status == state.device?.status.rawValue &&
                state.device?.identityId == identityId && [.approved, .confirmed].contains(state.device?.status))
        case .resumeOperation(let operation):
            let ownerMatches = operation.review.map { $0.identityId == identityId } ?? (state.device?.identityId == identityId)
            return operation == state.operation && operation.canResume && ownerMatches
        }
    }
}
