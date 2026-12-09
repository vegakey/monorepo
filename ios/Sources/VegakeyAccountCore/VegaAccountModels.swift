import Foundation

public struct VegaAccountError: Error, LocalizedError, Sendable, Equatable {
    public let code: String
    public let message: String
    public let status: Int?

    public init(code: String, message: String, status: Int? = nil) {
        self.code = code
        self.message = message
        self.status = status
    }

    public var errorDescription: String? { message }
}

public struct VegaAccountIdentity: Codable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let email: String?

    public init(id: String, name: String = "", email: String? = nil) {
        self.id = id
        self.name = name
        self.email = email
    }
}

public struct VegaAccountSession: Codable, Sendable, Equatable {
    public let identity: VegaAccountIdentity
    /// Unix epoch milliseconds, matching the account API.
    public let expiresAt: Double
    /// A local login generation. The cookie session API does not expose its server identifier.
    public let contextID: String

    public init(identity: VegaAccountIdentity, expiresAt: Double, contextID: String) {
        self.identity = identity
        self.expiresAt = expiresAt
        self.contextID = contextID
    }
}

public struct VegaAccountState: Sendable, Equatable {
    public enum Status: String, Codable, Sendable {
        case signedOut
        case signedIn
        case closed
    }

    public let status: Status
    public let session: VegaAccountSession?
    public let pendingOperations: [String]
    public let isRestoring: Bool
    public let error: VegaAccountError?

    public init(
        status: Status = .signedOut,
        session: VegaAccountSession? = nil,
        pendingOperations: [String] = [],
        isRestoring: Bool = false,
        error: VegaAccountError? = nil
    ) {
        self.status = status
        self.session = session
        self.pendingOperations = pendingOperations
        self.isRestoring = isRestoring
        self.error = error
    }
}
