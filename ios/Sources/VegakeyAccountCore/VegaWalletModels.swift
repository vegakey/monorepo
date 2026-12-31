import Foundation

public struct VegaProgramWallet: Codable, Equatable, Sendable {
    public let accountId: String
    public let passkeyId: String
    public let credentialId: String
    public let credentialTransports: [String]?
    public let programAddress: String
    public let walletAddress: String
    public let address: String
    public let genesisHash: String
    public let network: String
    public let origins: [String]
    public let rpId: String
    public let algorithm: String?
    public let publicKey: String?
    public let domain: String?

    // Transport hints are routing metadata, not part of the immutable root.
    func hasSameBinding(as other: Self) -> Bool {
        accountId == other.accountId && passkeyId == other.passkeyId
            && credentialId == other.credentialId && programAddress == other.programAddress
            && walletAddress == other.walletAddress && address == other.address
            && genesisHash == other.genesisHash && network == other.network
            && origins == other.origins && rpId == other.rpId
            && algorithm == other.algorithm && publicKey == other.publicKey && domain == other.domain
    }
}

public enum VegaWalletStatus: String, Sendable {
    case idle, unbound, pending, ready
    case approvalRequired = "approval_required"
}

public struct VegaWalletTransaction: Equatable, Sendable {
    public enum Status: String, Sendable { case uncertain, awaiting, pending, confirmed, failed }
    public let operationId: String
    public let status: Status
    public let signature: String
    public var kind: String { "transfer" }
    public var canResume: Bool { status == .pending || status == .uncertain }
}

public struct VegaWalletOperation: Equatable, Sendable {
    public enum Kind: String, Sendable { case connect, transfer }
    public let operationId: String
    public let accountId: String
    public let kind: Kind
}

public struct VegaWalletState: Sendable {
    public var wallet: VegaProgramWallet?
    public var status: VegaWalletStatus = .idle
    public var pendingTransaction: VegaWalletTransaction?
    public var error: VegaAccountError?
    public var pendingOperations: [VegaWalletOperation] = []
    public init() {}
}

/// Polling is bounded by both elapsed time and count, including with an injected clock.
public struct VegaWalletPolling: Sendable {
    public var intervalNanoseconds: UInt64
    public var maximumAttempts: Int
    public var timeout: TimeInterval
    public init(intervalNanoseconds: UInt64 = 1_000_000_000,
                maximumAttempts: Int = 120, timeout: TimeInterval = 120) {
        self.intervalNanoseconds = intervalNanoseconds
        self.maximumAttempts = max(0, maximumAttempts)
        self.timeout = max(0, timeout)
    }
}
