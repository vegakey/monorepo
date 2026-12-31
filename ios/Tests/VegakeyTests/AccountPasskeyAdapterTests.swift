import CryptoKit
import Foundation
import XCTest
@testable import Vegakey

final class AccountPasskeyAdapterTests: XCTestCase {
    private let rp = "accounts.example.com"
    private let origin = "https://accounts.example.com"
    private let challenge = Data(repeating: 7, count: 32)
    private let credentialID = Data([1, 2, 3])

    @MainActor func testRegistrationMapsReservedIdentityExclusionsAndWebAuthnResponse() async throws {
        let provider = AccountAdapterProvider()
        provider.registration = VegaRegistration(credentialID: credentialID,
            clientDataJSON: try clientData("webauthn.create"), attestationObject: Data([0xa0]))
        let adapter = try adapter(provider)
        let result = try await adapter.register(registrationOptions())
        let options = try XCTUnwrap(provider.registrationOptions)
        XCTAssertEqual(options.relyingPartyID, rp)
        XCTAssertEqual(options.challenge, challenge)
        XCTAssertEqual(options.userID, Data([10, 11]))
        XCTAssertEqual(options.userName, "Reserved account")
        XCTAssertEqual(options.userDisplayName, "Account display")
        XCTAssertEqual(options.excludedCredentialIDs, [Data([4, 5])])
        XCTAssertEqual(result["id"]?.string, Base64URL.encode(credentialID))
        XCTAssertEqual(result["rawId"], result["id"])
        XCTAssertEqual(result["response"]?["attestationObject"]?.string, "oA")
        XCTAssertEqual(result["response"]?["transports"]?.array, [.string("internal")])
        XCTAssertEqual(result["clientExtensionResults"]?["credProps"]?["rk"], .bool(true))
    }

    @MainActor func testAuthenticationMapsAllowListAndOriginalResponseBytes() async throws {
        let provider = AccountAdapterProvider()
        let authData = Data(SHA256.hash(data: Data(rp.utf8))) + Data([5, 0, 0, 0, 1])
        provider.assertion = VegaAssertion(credentialID: credentialID,
            clientDataJSON: try clientData("webauthn.get"), authenticatorData: authData,
            signature: Data([0x30, 0x01]), userID: Data([10, 11]))
        let result = try await adapter(provider).authenticate(authenticationOptions())
        XCTAssertEqual(provider.authenticationOptions?.allowedCredentialIDs, [credentialID])
        XCTAssertEqual(provider.authenticationOptions?.challenge, challenge)
        XCTAssertEqual(result["response"]?["authenticatorData"]?.string, Base64URL.encode(authData))
        XCTAssertEqual(result["response"]?["signature"]?.string, "MAE")
        XCTAssertEqual(result["response"]?["userHandle"]?.string, "Cgs")
    }

    @MainActor func testHostileRegistrationOptionsFailBeforeProvider() async throws {
        let provider = AccountAdapterProvider()
        let adapter = try adapter(provider)
        let cases: [(String, VegaJSON, VegaError)] = [
            ("rp", .object(["id": .string("attacker.example")]), .relyingPartyMismatch),
            ("pubKeyCredParams", .array([.object(["type": .string("public-key"), "alg": .number(-8)])]), .unsupportedOptions),
            ("excludeCredentials", .array([.object(["type": .string("public-key"), "id": .string("AQ==")])]), .invalidOptions),
            ("excludeCredentials", .array([.object(["type": .string("public-key"), "id": .string("AB")])]), .invalidOptions),
            ("authenticatorSelection", .object(["residentKey": .string("discouraged")]), .unsupportedOptions),
            ("authenticatorSelection", .object(["userVerification": .string("discouraged")]), .unsupportedOptions),
            ("authenticatorSelection", .object(["authenticatorAttachment": .string("cross-platform")]), .unsupportedOptions),
            ("attestation", .string("direct"), .unsupportedOptions),
            ("origin", .string("https://attacker.example"), .unsupportedOptions),
            ("hints", .array([.string("security-key")]), .unsupportedOptions),
            ("extensions", .object(["largeBlob": .object(["support": .string("required")])]), .unsupportedOptions),
        ]
        for (key, value, expected) in cases {
            var object = try XCTUnwrap(registrationOptions().object)
            object[key] = value
            do { _ = try await adapter.register(.object(object)); XCTFail("Accepted \(key): \(value)") }
            catch { XCTAssertEqual(error as? VegaError, expected, key) }
        }
        XCTAssertEqual(provider.calls, 0)
    }

    @MainActor func testHostileAuthenticationOptionsFailBeforeProvider() async throws {
        let provider = AccountAdapterProvider()
        let adapter = try adapter(provider)
        for (key, value, expected) in [
            ("rpId", VegaJSON.string("attacker.example"), VegaError.relyingPartyMismatch),
            ("allowCredentials", .array([.object(["type": .string("public-key"), "id": .string("")])]), .invalidOptions),
            ("allowCredentials", .array([.object(["type": .string("public-key"), "id": .string(Base64URL.encode(Data(repeating: 1, count: 1024)))])]), .invalidOptions),
            ("userVerification", .string("preferred"), .unsupportedOptions),
            ("origin", .string(origin), .unsupportedOptions),
        ] {
            var object = try XCTUnwrap(authenticationOptions().object)
            object[key] = value
            do { _ = try await adapter.authenticate(.object(object)); XCTFail("Accepted \(key)") }
            catch { XCTAssertEqual(error as? VegaError, expected, key) }
        }
        XCTAssertEqual(provider.calls, 0)
    }

    @MainActor func testNativeClientStillRejectsUntrustedReturnedOrigin() async throws {
        let provider = AccountAdapterProvider()
        provider.registration = VegaRegistration(credentialID: credentialID,
            clientDataJSON: try clientData("webauthn.create", origin: "https://attacker.example"), attestationObject: Data([0xa0]))
        do { _ = try await adapter(provider).register(registrationOptions()); XCTFail("Accepted foreign origin") }
        catch { XCTAssertEqual(error as? VegaError, .originMismatch) }
        XCTAssertEqual(provider.calls, 1)
    }

    @MainActor private func adapter(_ provider: AccountAdapterProvider) throws -> VegaAppleAccountPasskeys {
        VegaAppleAccountPasskeys(passkeyClient: try VegaPasskeyClient(relyingPartyID: rp,
            expectedOrigin: origin, provider: provider))
    }

    private func registrationOptions() -> VegaJSON {
        .object([
            "rp": .object(["id": .string(rp), "name": .string("Accounts")]),
            "challenge": .string(Base64URL.encode(challenge)),
            "user": .object(["id": .string("Cgs"), "name": .string("Reserved account"), "displayName": .string("Account display")]),
            "pubKeyCredParams": .array([.object(["type": .string("public-key"), "alg": .number(-7)])]),
            "authenticatorSelection": .object(["residentKey": .string("required"), "requireResidentKey": .bool(true),
                "userVerification": .string("required"), "authenticatorAttachment": .string("platform")]),
            "attestation": .string("none"),
            "hints": .array([.string("client-device")]),
            "excludeCredentials": .array([.object(["type": .string("public-key"), "id": .string("BAU")])]),
            "extensions": .object(["credProps": .bool(true)]),
        ])
    }

    private func authenticationOptions() -> VegaJSON {
        .object(["rpId": .string(rp), "challenge": .string(Base64URL.encode(challenge)),
            "userVerification": .string("required"),
            "allowCredentials": .array([.object(["type": .string("public-key"), "id": .string(Base64URL.encode(credentialID)),
                "transports": .array([.string("internal")])])])])
    }

    private func clientData(_ type: String, origin: String? = nil) throws -> Data {
        try JSONSerialization.data(withJSONObject: ["type": type, "origin": origin ?? self.origin,
            "challenge": Base64URL.encode(challenge)])
    }
}

// Uses the same injectable provider boundary as the native passkey client tests.
@MainActor private final class AccountAdapterProvider: VegaPasskeyProvider {
    var registration: VegaRegistration?
    var assertion: VegaAssertion?
    var registrationOptions: VegaRegistrationOptions?
    var authenticationOptions: VegaAuthenticationOptions?
    var calls = 0

    func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration {
        calls += 1
        registrationOptions = options
        return try XCTUnwrap(registration)
    }

    func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion {
        calls += 1
        authenticationOptions = options
        return try XCTUnwrap(assertion)
    }
}
