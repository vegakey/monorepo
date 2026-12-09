import CryptoKit
import XCTest
@testable import Vegakey

final class VegaTests: XCTestCase {
    private let challenge = Data(repeating: 7, count: 32)
    private let credentialID = Data([0xfb, 0xff, 1])
    private let rp = "example.test"
    private let origin = "https://account.example.test"

    func testCanonicalBase64URL() throws {
        XCTAssertEqual(Base64URL.encode(credentialID), "-_8B")
        XCTAssertEqual(try Base64URL.decode("-_8B"), credentialID)
        for invalid in ["", "a", "ab", "abc=", "abc+", "abc/", "abc\n", "é"] {
            XCTAssertThrowsError(try Base64URL.decode(invalid))
        }
    }

    func testInvalidOptions() throws {
        for rp in ["", "https://example.test", "Example.test", "example.test/path", ".example.test"] {
            XCTAssertThrowsError(try VegaAuthenticationOptions(relyingPartyID: rp, challenge: challenge))
        }
        XCTAssertThrowsError(try VegaAuthenticationOptions(relyingPartyID: rp, challenge: Data([1])))
        XCTAssertThrowsError(try VegaRegistrationOptions(relyingPartyID: rp, challenge: challenge,
                                                       userID: Data(), userName: "Account"))
    }

    @MainActor func testWalletApprovalPinsCredentialAndPreservesSignedBytes() async throws {
        let provider = StubProvider()
        let assertion = try makeAssertion()
        provider.assertion = assertion
        let client = try makeClient(provider)
        let approved = try await client.approveWalletChallenge(challenge, credentialID: credentialID)
        XCTAssertEqual(approved, assertion)
        XCTAssertEqual(provider.options?.allowedCredentialIDs, [credentialID])
        XCTAssertEqual(provider.options?.challenge, challenge)

        // Independently verify the original DER signature; reserializing client data breaks this.
        let key = try P256.Signing.PublicKey(x963Representation: providerPublicKey)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: approved.signature)
        let message = approved.authenticatorData + Data(SHA256.hash(data: approved.clientDataJSON))
        XCTAssertTrue(key.isValidSignature(signature, for: message))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(approved)) as? [String: Any])
        XCTAssertEqual(json["id"] as? String, "-_8B")
        XCTAssertEqual(json["rawId"] as? String, "-_8B")
        XCTAssertEqual(json["type"] as? String, "public-key")
        let response = try XCTUnwrap(json["response"] as? [String: Any])
        XCTAssertEqual(try Base64URL.decode(XCTUnwrap(response["signature"] as? String)), approved.signature)
        XCTAssertEqual(try Base64URL.decode(XCTUnwrap(response["clientDataJSON"] as? String)), approved.clientDataJSON)

        // Optional cross-language check: feed the actual Swift encoder output to the server verifier.
        if let path = ProcessInfo.processInfo.environment["VEGA_INTEROP_FIXTURE_PATH"] {
            let point = providerPublicKey
            let cose = Data([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20])
                + point.subdata(in: 1..<33) + Data([0x22, 0x58, 0x20]) + point.subdata(in: 33..<65)
            let fixture: [String: Any] = ["response": json, "expectedChallenge": Base64URL.encode(challenge),
                "expectedRPID": rp, "expectedOrigin": origin,
                "credential": ["id": Base64URL.encode(credentialID), "publicKey": cose.base64EncodedString(), "counter": 0]]
            try JSONSerialization.data(withJSONObject: fixture, options: [.sortedKeys]).write(to: URL(fileURLWithPath: path))
        }
    }

    @MainActor func testRejectsWrongCredentialOriginChallengeAndAuthFlags() async throws {
        let provider = StubProvider()
        let client = try makeClient(provider)
        let variants: [(VegaAssertion, VegaError)] = [
            (try makeAssertion(credentialID: Data([2])), .credentialMismatch),
            (try makeAssertion(origin: "https://evil.example.test"), .originMismatch),
            (try makeAssertion(challenge: Data(repeating: 8, count: 32)), .challengeMismatch),
            (try makeAssertion(flags: 1), .invalidResponse),
            (try makeAssertion(flags: 4), .invalidResponse),
            (try makeAssertion(rp: "other.test"), .invalidResponse),
            (try makeAssertion(crossOrigin: true), .invalidResponse),
        ]
        for (assertion, expected) in variants {
            provider.assertion = assertion
            do {
                _ = try await client.approveWalletChallenge(challenge, credentialID: credentialID)
                XCTFail("Accepted \(expected)")
            } catch { XCTAssertEqual(error as? VegaError, expected) }
        }
        XCTAssertEqual(provider.calls, variants.count)
    }

    @MainActor func testRefusesChangedRPAndNonWalletChallengesBeforePrompt() async throws {
        let provider = StubProvider()
        let client = try makeClient(provider)
        do {
            _ = try await client.authenticate(VegaAuthenticationOptions(relyingPartyID: "other.test", challenge: challenge))
            XCTFail("Accepted changed RP")
        } catch { XCTAssertEqual(error as? VegaError, .relyingPartyMismatch) }
        do {
            _ = try await client.approveWalletChallenge(Data(repeating: 1, count: 31), credentialID: credentialID)
            XCTFail("Accepted non-wallet challenge")
        } catch { XCTAssertEqual(error as? VegaError, .invalidOptions) }
        XCTAssertEqual(provider.calls, 0)
    }

    @MainActor func testRegistrationUsesReservedHandleAndEncodesWebAuthn() async throws {
        let provider = StubProvider()
        let client = try makeClient(provider)
        provider.registration = VegaRegistration(credentialID: credentialID,
            clientDataJSON: try clientData(type: "webauthn.create"), attestationObject: Data([0xa0]))
        let options = try VegaRegistrationOptions(relyingPartyID: rp, challenge: challenge,
            userID: Data([10, 11]), userName: "ReservedAccount")
        let result = try await client.register(options)
        XCTAssertEqual(provider.registrationOptions?.userID, options.userID)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(result)) as? [String: Any])
        let response = try XCTUnwrap(json["response"] as? [String: Any])
        XCTAssertEqual(response["attestationObject"] as? String, "oA")
        XCTAssertEqual(response["transports"] as? [String], ["internal"])
    }

    @MainActor func testConcurrentRequestRejectedAndCancellationDiscardsLateSuccess() async throws {
        let provider = StubProvider()
        provider.suspend = true
        let client = try makeClient(provider)
        let first = Task { try await client.approveWalletChallenge(challenge, credentialID: credentialID) }
        // Wait for an explicit start event rather than a time-based sleep.
        await provider.waitForStart()
        do {
            _ = try await client.approveWalletChallenge(challenge, credentialID: credentialID)
            XCTFail("Accepted concurrent request")
        } catch { XCTAssertEqual(error as? VegaError, .busy) }
        first.cancel()
        provider.complete(try makeAssertion())
        do {
            _ = try await first.value
            XCTFail("Published success after cancellation")
        } catch { XCTAssertTrue(error is CancellationError) }
        provider.suspend = false
        provider.assertion = try makeAssertion()
        _ = try await client.approveWalletChallenge(challenge, credentialID: credentialID)
    }

    @MainActor private func makeClient(_ provider: StubProvider) throws -> VegaPasskeyClient {
        try VegaPasskeyClient(relyingPartyID: rp, expectedOrigin: origin, provider: provider)
    }

    // A public deterministic test key; never used outside tests.
    private var testKey: P256.Signing.PrivateKey {
        try! P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 0, count: 31) + Data([1]))
    }
    private var providerPublicKey: Data { testKey.publicKey.x963Representation }

    private func clientData(type: String = "webauthn.get", challenge: Data? = nil,
                            origin: String? = nil, crossOrigin: Bool = false) throws -> Data {
        try JSONSerialization.data(withJSONObject: ["type": type,
            "challenge": Base64URL.encode(challenge ?? self.challenge),
            "origin": origin ?? self.origin, "crossOrigin": crossOrigin], options: [.sortedKeys])
    }

    private func makeAssertion(credentialID: Data? = nil, challenge: Data? = nil, origin: String? = nil,
                               flags: UInt8 = 5, rp: String? = nil, crossOrigin: Bool = false) throws -> VegaAssertion {
        let data = try clientData(challenge: challenge, origin: origin, crossOrigin: crossOrigin)
        let auth = Data(SHA256.hash(data: Data((rp ?? self.rp).utf8))) + Data([flags, 0, 0, 0, 1])
        let signature = try testKey.signature(for: auth + Data(SHA256.hash(data: data))).derRepresentation
        return VegaAssertion(credentialID: credentialID ?? self.credentialID, clientDataJSON: data,
                             authenticatorData: auth, signature: signature, userID: Data([10, 11]))
    }
}

@MainActor private final class StubProvider: VegaPasskeyProvider {
    var assertion: VegaAssertion?
    var registration: VegaRegistration?
    var options: VegaAuthenticationOptions?
    var registrationOptions: VegaRegistrationOptions?
    var calls = 0
    var suspend = false
    private var continuation: CheckedContinuation<VegaAssertion, Error>?
    private var started: CheckedContinuation<Void, Never>?

    func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration {
        calls += 1
        registrationOptions = options
        return try XCTUnwrap(registration)
    }
    func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion {
        calls += 1
        self.options = options
        if suspend {
            return try await withCheckedThrowingContinuation {
                continuation = $0
                started?.resume()
                started = nil
            }
        }
        return try XCTUnwrap(assertion)
    }
    func waitForStart() async {
        if continuation != nil { return }
        await withCheckedContinuation { started = $0 }
    }
    func complete(_ assertion: VegaAssertion) {
        continuation?.resume(returning: assertion)
        continuation = nil
    }
}
