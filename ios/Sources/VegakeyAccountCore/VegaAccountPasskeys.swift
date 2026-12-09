import Foundation

/// The credential boundary used by the account client. Vega's Apple adapter is supplied by default.
/// Responses use the same WebAuthn JSON representation as the TypeScript client.
@MainActor public protocol VegaAccountPasskeys: AnyObject {
    func register(_ options: VegaJSON) async throws -> VegaJSON
    func authenticate(_ options: VegaJSON) async throws -> VegaJSON
}

public struct VegaAccountConfiguration: Sendable {
    /// Account API root, for example https://api.example.com/api/v1/account.
    public let apiURL: URL
    public let relyingPartyID: String
    public let origin: String
    public let automaticallyConnectWallet: Bool

    public init(apiURL: URL, relyingPartyID: String, origin: String? = nil,
                automaticallyConnectWallet: Bool = true) throws {
        let origin = origin ?? "https://" + relyingPartyID
        guard !relyingPartyID.isEmpty, relyingPartyID == relyingPartyID.lowercased(),
              let url = URL(string: origin), url.scheme == "https", url.host == relyingPartyID,
              url.user == nil, url.password == nil, url.port == nil,
              url.query == nil, url.fragment == nil, url.path.isEmpty else {
            throw VegaAccountError(code: "INVALID_INPUT", message: "Pin the HTTPS origin of the passkey relying party.")
        }
        self.apiURL = apiURL
        self.relyingPartyID = relyingPartyID
        self.origin = origin
        self.automaticallyConnectWallet = automaticallyConnectWallet
    }
}
