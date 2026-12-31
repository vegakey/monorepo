import CryptoKit
import XCTest
@testable import Vegakey

final class PasskeyPRFTests: XCTestCase {
    private let credentialID = Data([1, 2, 3])
    private let input = Data(repeating: 9, count: 32)

    @MainActor func testUnlockPinsCredentialPassesInputAndUsesFreshChallenges() async throws {
        let provider = PRFTestProvider()
        let client = try makeClient(provider)
        let first = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
        provider.key = SymmetricKey(data: Data(repeating: 22, count: 32))
        let second = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
        XCTAssertEqual(first, SymmetricKey(data: Data(repeating: 11, count: 32)))
        XCTAssertEqual(second, provider.key)
        XCTAssertEqual(provider.requests.count, 2)
        XCTAssertEqual(provider.inputs, [input, input])
        XCTAssertEqual(provider.normalCalls, 0)
        for request in provider.requests {
            XCTAssertEqual(request.relyingPartyID, "example.test")
            XCTAssertEqual(request.allowedCredentialIDs, [credentialID])
            XCTAssertEqual(request.challenge.count, 32)
        }
        XCTAssertNotEqual(provider.requests[0].challenge, provider.requests[1].challenge)
    }

    @MainActor func testUnlockRejectsWrongAssertionBindingsAndFlags() async throws {
        let provider = PRFTestProvider()
        let client = try makeClient(provider)
        let variants: [((VegaAuthenticationOptions) throws -> VegaAssertion, VegaError)] = [
            ({ try prfAssertion($0, credentialID: Data([4])) }, .credentialMismatch),
            ({ try prfAssertion($0, origin: "https://evil.example.test") }, .originMismatch),
            ({ try prfAssertion($0, rp: "other.test") }, .invalidResponse),
            ({ try prfAssertion($0, challenge: Data(repeating: 0, count: 32)) }, .challengeMismatch),
            ({ try prfAssertion($0, flags: 1) }, .invalidResponse),
            ({ try prfAssertion($0, flags: 4) }, .invalidResponse),
            ({ try prfAssertion($0, flags: 0) }, .invalidResponse),
            ({ try prfAssertion($0, crossOrigin: true) }, .invalidResponse),
            ({ try prfAssertion($0, type: "webauthn.create") }, .invalidResponse),
            ({ try prfAssertion($0, topOrigin: "https://example.test") }, .invalidResponse),
            ({ try prfAssertion($0, signature: Data()) }, .invalidResponse),
            ({ try prfAssertion($0, authenticatorData: Data(repeating: 0, count: 36)) }, .invalidResponse),
        ]
        for (makeAssertion, expected) in variants {
            provider.makeAssertion = makeAssertion
            do {
                _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
                XCTFail("Accepted invalid assertion for \(expected)")
            } catch { XCTAssertEqual(error as? VegaError, expected) }
        }
        // A validation failure releases the client's busy slot.
        provider.makeAssertion = { try prfAssertion($0) }
        _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
    }

    @MainActor func testMissingOrInvalidPRFOutputIsRejected() async throws {
        let provider = PRFTestProvider()
        let client = try makeClient(provider)
        provider.failure = VegaPasskeyPRFError.missingOutput
        do {
            _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
            XCTFail("Accepted missing PRF output")
        } catch { XCTAssertEqual(error as? VegaPasskeyPRFError, .missingOutput) }
        provider.failure = nil
        for byteCount in [0, 16, 31, 33, 64] {
            provider.key = SymmetricKey(data: Data(repeating: 11, count: byteCount))
            do {
                _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
                XCTFail("Accepted \(byteCount)-byte PRF key")
            } catch { XCTAssertEqual(error as? VegaPasskeyPRFError, .missingOutput) }
        }
        provider.key = SymmetricKey(size: .bits256)
        _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
    }

    @MainActor func testMissingPRFProviderFailsWithoutOrdinaryAuthentication() async throws {
        let provider = OrdinaryTestProvider()
        let client = try makeClient(provider)
        do {
            _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
            XCTFail("Accepted provider without PRF")
        } catch { XCTAssertEqual(error as? VegaPasskeyPRFError, .unavailable) }
        XCTAssertEqual(provider.calls, 0)
        let options = try VegaAuthenticationOptions(relyingPartyID: "example.test",
            challenge: Data(repeating: 3, count: 32), allowedCredentialIDs: [credentialID])
        _ = try await client.authenticate(options)
        XCTAssertEqual(provider.calls, 1)
    }

    @MainActor func testConcurrentRequestsAreBusyAndCancellationDiscardsLateKey() async throws {
        let provider = PRFTestProvider()
        provider.suspend = true
        let client = try makeClient(provider)
        let pending = Task<Void, Error> {
            _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
        }
        await provider.waitForStart()
        do {
            _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
            XCTFail("Accepted concurrent unlock")
        } catch { XCTAssertEqual(error as? VegaError, .busy) }
        do {
            _ = try await client.approveWalletChallenge(Data(repeating: 3, count: 32), credentialID: credentialID)
            XCTFail("Accepted ordinary authentication during unlock")
        } catch { XCTAssertEqual(error as? VegaError, .busy) }
        pending.cancel()
        try provider.complete()
        do {
            _ = try await pending.value
            XCTFail("Published key after cancellation")
        } catch { XCTAssertTrue(error is CancellationError) }
        provider.suspend = false
        _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
        XCTAssertEqual(provider.requests.count, 2)
        XCTAssertNotEqual(provider.requests[0].challenge, provider.requests[1].challenge)
    }

    @MainActor func testPrecancelledUnlockDoesNotCallProvider() async throws {
        let provider = PRFTestProvider()
        let client = try makeClient(provider)
        let pending = Task<Void, Error> {
            withUnsafeCurrentTask { $0?.cancel() }
            _ = try await client.unlockSoftwareSigningKey(credentialID: credentialID, input: input)
        }
        do {
            _ = try await pending.value
            XCTFail("Accepted cancelled unlock")
        } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertTrue(provider.requests.isEmpty)
    }

    @MainActor func testInvalidPinnedCredentialFailsBeforeProvider() async throws {
        let provider = PRFTestProvider()
        let client = try makeClient(provider)
        for id in [Data(), Data(repeating: 1, count: 1024)] {
            do {
                _ = try await client.unlockSoftwareSigningKey(credentialID: id, input: input)
                XCTFail("Accepted invalid pinned credential")
            } catch { XCTAssertEqual(error as? VegaError, .invalidOptions) }
        }
        XCTAssertTrue(provider.requests.isEmpty)
    }

    @MainActor func testPRFResultCannotBeEncodedAndAssertionJSONHasNoPRF() async throws {
        let provider = PRFTestProvider()
        let options = try VegaAuthenticationOptions(relyingPartyID: "example.test",
            challenge: Data(repeating: 3, count: 32), allowedCredentialIDs: [credentialID])
        let result = try await provider.authenticateWithPRF(options, input: input)
        XCTAssertFalse((result as Any) is any Encodable)
        let ordinary = try await provider.authenticate(options)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        XCTAssertEqual(try encoder.encode(result.assertion), try encoder.encode(ordinary))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: encoder.encode(result.assertion)) as? [String: Any])
        XCTAssertEqual(Set(json.keys), Set(["id", "rawId", "type", "authenticatorAttachment", "clientExtensionResults", "response"]))
        XCTAssertEqual((json["clientExtensionResults"] as? [String: String])?.count, 0)
        let response = try XCTUnwrap(json["response"] as? [String: Any])
        XCTAssertEqual(Set(response.keys), Set(["clientDataJSON", "authenticatorData", "signature"]))
    }

    @MainActor private func makeClient(_ provider: any VegaPasskeyProvider) throws -> VegaPasskeyClient {
        try VegaPasskeyClient(relyingPartyID: "example.test", expectedOrigin: "https://account.example.test", provider: provider)
    }
}

private func prfAssertion(_ options: VegaAuthenticationOptions, credentialID: Data? = nil,
    origin: String = "https://account.example.test", rp: String = "example.test", challenge: Data? = nil,
    flags: UInt8 = 5, crossOrigin: Bool = false, type: String = "webauthn.get", topOrigin: String? = nil,
    signature: Data = Data([1]), authenticatorData: Data? = nil) throws -> VegaAssertion {
    var clientData: [String: Any] = ["type": type, "origin": origin,
        "challenge": Base64URL.encode(challenge ?? options.challenge), "crossOrigin": crossOrigin]
    if let topOrigin { clientData["topOrigin"] = topOrigin }
    return VegaAssertion(credentialID: credentialID ?? options.allowedCredentialIDs[0],
        clientDataJSON: try JSONSerialization.data(withJSONObject: clientData, options: [.sortedKeys]),
        authenticatorData: authenticatorData ?? (Data(SHA256.hash(data: Data(rp.utf8))) + Data([flags, 0, 0, 0, 0])),
        signature: signature)
}

@MainActor private final class PRFTestProvider: VegaPasskeyPRFProvider {
    var requests: [VegaAuthenticationOptions] = []
    var inputs: [Data] = []
    var normalCalls = 0
    var key = SymmetricKey(data: Data(repeating: 11, count: 32))
    var makeAssertion: (VegaAuthenticationOptions) throws -> VegaAssertion = { try prfAssertion($0) }
    var failure: Error?
    var suspend = false
    private var continuation: CheckedContinuation<VegaPasskeyPRFResult, Error>?
    private var started: CheckedContinuation<Void, Never>?

    func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration { throw VegaError.invalidResponse }
    func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion {
        normalCalls += 1
        return try makeAssertion(options)
    }
    func authenticateWithPRF(_ options: VegaAuthenticationOptions, input: Data) async throws -> VegaPasskeyPRFResult {
        requests.append(options)
        inputs.append(input)
        if let failure { throw failure }
        if suspend {
            return try await withCheckedThrowingContinuation {
                continuation = $0
                started?.resume()
                started = nil
            }
        }
        return VegaPasskeyPRFResult(assertion: try makeAssertion(options), key: key)
    }
    func waitForStart() async {
        if continuation != nil { return }
        await withCheckedContinuation { started = $0 }
    }
    func complete() throws {
        let result = VegaPasskeyPRFResult(assertion: try makeAssertion(XCTUnwrap(requests.last)), key: key)
        continuation?.resume(returning: result)
        continuation = nil
    }
}

@MainActor private final class OrdinaryTestProvider: VegaPasskeyProvider {
    var calls = 0
    func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration { throw VegaError.invalidResponse }
    func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion {
        calls += 1
        return try prfAssertion(options)
    }
}
