@_exported import VegakeyAccountCore
import AuthenticationServices
import CryptoKit
import Foundation
import Security

extension VegaAccountClient {
    /// Creates an isolated HTTP session with credentials persisted only in this device's Keychain.
    @available(iOS 18.0, macOS 15.0, *)
    public convenience init(configuration: VegaAccountConfiguration,
                            presentationAnchor: @escaping @MainActor () -> ASPresentationAnchor) throws {
        let passkeys = try VegaAppleAccountPasskeys(configuration: configuration,
                                                   presentationAnchor: presentationAnchor)
        let store = try VegaKeychainAccountCredentialStore(configuration: configuration)
        let transport = try VegaHTTPAccountTransport(baseURL: configuration.apiURL,
                                                     origin: configuration.origin, credentialStore: store)
        self.init(configuration: configuration, transport: transport, passkeys: passkeys)
    }
}

/// Maps WebAuthn JSON to Apple's platform passkeys. Trusted RP and origin come from construction.
@MainActor public final class VegaAppleAccountPasskeys: VegaAccountPasskeys {
    private let client: VegaPasskeyClient

    /// Inject a native client to use a custom provider or deterministic test provider.
    public init(passkeyClient: VegaPasskeyClient) {
        client = passkeyClient
    }

    @available(iOS 18.0, macOS 15.0, *)
    public convenience init(configuration: VegaAccountConfiguration,
                            presentationAnchor: @escaping @MainActor () -> ASPresentationAnchor) throws {
        try self.init(passkeyClient: VegaPasskeyClient(relyingPartyID: configuration.relyingPartyID,
            expectedOrigin: configuration.origin, provider: ApplePasskeyProvider(presentationAnchor: presentationAnchor)))
    }

    public func register(_ options: VegaJSON) async throws -> VegaJSON {
        try validateCommon(options)
        guard let rp = options["rp"], rp.object != nil,
              let rpID = rp["id"]?.string else { throw VegaError.invalidOptions }
        guard rpID == client.relyingPartyID else { throw VegaError.relyingPartyMismatch }
        guard let algorithms = options["pubKeyCredParams"]?.array,
              !algorithms.isEmpty,
              algorithms.allSatisfy({ $0["type"]?.string == "public-key" && $0["alg"]?.double != nil }) else {
            throw VegaError.invalidOptions
        }
        guard algorithms.contains(where: { $0["alg"]?.double == -7 }) else { throw VegaError.unsupportedOptions }
        try requireString(options["attestation"], allowed: ["none"])
        if let selection = options["authenticatorSelection"] {
            guard selection.object != nil else { throw VegaError.invalidOptions }
            try requireString(selection["authenticatorAttachment"], allowed: ["platform"])
            try requireString(selection["residentKey"], allowed: ["required", "preferred"])
            try requireString(selection["userVerification"], allowed: ["required"])
            if let resident = selection["requireResidentKey"], resident != .bool(true) {
                throw VegaError.unsupportedOptions
            }
        }
        guard let user = options["user"], user.object != nil,
              let name = user["name"]?.string else { throw VegaError.invalidOptions }
        if let displayName = user["displayName"], displayName.string == nil { throw VegaError.invalidOptions }
        let request = try VegaRegistrationOptions(relyingPartyID: rpID,
            challenge: decode(options["challenge"]), userID: decode(user["id"]), userName: name,
            userDisplayName: user["displayName"]?.string,
            excludedCredentialIDs: credentialIDs(options["excludeCredentials"]))
        let result = try await client.register(request)
        var json = try VegaJSON.encoded(result)
        if options["extensions"]?["credProps"] == .bool(true), var object = json.object {
            // Apple's platform passkeys are discoverable credentials.
            object["clientExtensionResults"] = .object(["credProps": .object(["rk": .bool(true)])])
            json = .object(object)
        }
        return json
    }

    public func authenticate(_ options: VegaJSON) async throws -> VegaJSON {
        try validateCommon(options)
        guard let rpID = options["rpId"]?.string else { throw VegaError.invalidOptions }
        guard rpID == client.relyingPartyID else { throw VegaError.relyingPartyMismatch }
        try requireString(options["userVerification"], allowed: ["required"])
        // Credential-property discovery is a registration-only extension.
        if let extensions = options["extensions"]?.object, !extensions.isEmpty {
            throw VegaError.unsupportedOptions
        }
        let request = try VegaAuthenticationOptions(relyingPartyID: rpID,
            challenge: decode(options["challenge"]), allowedCredentialIDs: credentialIDs(options["allowCredentials"]))
        return try VegaJSON.encoded(await client.authenticate(request))
    }

    private func validateCommon(_ options: VegaJSON) throws {
        guard options.object != nil else { throw VegaError.invalidOptions }
        // Origin is never an option: it is pinned in VegaPasskeyClient.
        if options["origin"] != nil { throw VegaError.unsupportedOptions }
        if let timeout = options["timeout"] {
            guard let value = timeout.double, value.isFinite, value > 0 else { throw VegaError.invalidOptions }
        }
        if let extensions = options["extensions"] {
            guard let object = extensions.object else { throw VegaError.invalidOptions }
            guard object.allSatisfy({ $0.key == "credProps" && $0.value == .bool(true) }) else {
                throw VegaError.unsupportedOptions
            }
        }
        if let hints = options["hints"] {
            guard let values = hints.array, values.allSatisfy({ $0 == .string("client-device") }) else {
                throw VegaError.unsupportedOptions
            }
        }
        for key in ["mediation", "attestationFormats"] where options[key] != nil {
            throw VegaError.unsupportedOptions
        }
    }

    private func requireString(_ value: VegaJSON?, allowed: [String]) throws {
        guard let value else { return }
        guard let string = value.string else { throw VegaError.invalidOptions }
        guard allowed.contains(string) else { throw VegaError.unsupportedOptions }
    }

    private func decode(_ value: VegaJSON?) throws -> Data {
        guard let string = value?.string else { throw VegaError.invalidOptions }
        return try Base64URL.decode(string)
    }

    private func credentialIDs(_ value: VegaJSON?) throws -> [Data] {
        guard let value else { return [] }
        guard let descriptors = value.array else { throw VegaError.invalidOptions }
        return try descriptors.map { descriptor in
            guard descriptor["type"]?.string == "public-key" else { throw VegaError.unsupportedOptions }
            if let transports = descriptor["transports"] {
                guard let values = transports.array, values.allSatisfy({ $0.string != nil }) else {
                    throw VegaError.invalidOptions
                }
            }
            return try decode(descriptor["id"])
        }
    }
}

/// Persists only the transport's opaque credentials, never account or wallet snapshots.
@MainActor private final class VegaKeychainAccountCredentialStore: VegaAccountCredentialStore {
    private let service: String

    init(configuration: VegaAccountConfiguration) throws {
        let namespace = try JSONEncoder().encode([
            configuration.apiURL.absoluteString, configuration.origin, configuration.relyingPartyID
        ])
        service = "com.vega.account.credentials." + SHA256.hash(data: namespace).map { String(format: "%02x", $0) }.joined()
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service, kSecAttrAccount as String: "http-session",
         kSecAttrSynchronizable as String: false]
    }

    func load() throws -> Data? {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        try check(status)
        guard let data = result as? Data else { throw VegaError.invalidResponse }
        return data
    }

    func save(_ data: Data) throws {
        let values: [String: Any] = [kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            values.forEach { item[$0.key] = $0.value }
            try check(SecItemAdd(item as CFDictionary, nil))
        } else { try check(status) }
    }

    func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
    }

    private func check(_ status: OSStatus) throws {
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }
}
