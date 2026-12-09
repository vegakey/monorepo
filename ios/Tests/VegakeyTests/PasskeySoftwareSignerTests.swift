import CryptoKit
import Foundation
import XCTest
@testable import Vegakey

final class PasskeySoftwareSignerTests: XCTestCase {
    private let scope = "example|genesis|program|wallet|signer"
    private let message = Data((0..<69).map(UInt8.init))

    @MainActor func testAllAlgorithmsReopenWithFreshPinnedCeremoniesAndGenericEnvelope() async throws {
        let store = PRFTestStore()
        let provider = PRFFakeProvider()
        let client = try makeClient(provider)
        let signer = try makeSigner(client, store)
        if case .software = signer.privateKeyProtection {} else { XCTFail("Incorrect protection contract") }
        XCTAssertEqual(signer.supportedAlgorithms, Set(VegaSigningAlgorithm.allCases))
        var fixtures: [[String: Any]] = []
        for algorithm in VegaSigningAlgorithm.allCases {
            let credential = try await signer.createCredential(algorithm: algorithm, scope: scope)
            let reopened: any VegaSigningProvider = try makeSigner(client, store)
            let envelope = try await reopened.approveWalletChallenge(Data(repeating: 7, count: 32),
                credential: credential, scope: scope, relyingPartyID: "example.com", origin: "https://example.com",
                authorizationKind: 14, currentWinternitzPublicKey: algorithm == .winternitz ? credential.publicKey : nil)
            XCTAssertEqual(envelope.authenticatorData, Data(SHA256.hash(data: Data("example.com".utf8))) + Data([5, 0, 0, 0, 0]))
            let signed = envelope.authenticatorData + Data(SHA256.hash(data: envelope.clientDataJSON))
            let valid = try await reopened.verify(algorithm: algorithm, message: signed,
                publicKey: credential.publicKey, signature: envelope.signature)
            XCTAssertTrue(valid, algorithm.rawValue)
            let normalized = try await reopened.normalizeSignature(envelope.signature, algorithm: algorithm)
            XCTAssertEqual(normalized.count, algorithm.wireSignatureSize)
            fixtures.append(["algorithm": algorithm.rawValue, "publicKey": [UInt8](credential.publicKey),
                "message": [UInt8](signed), "signature": [UInt8](envelope.signature), "normalized": [UInt8](normalized)])
            let bytes = try XCTUnwrap(store.snapshot(credential.keyHandle))
            XCTAssertNil(String(data: bytes, encoding: .utf8), "The base store must hold an authenticated ciphertext")
            XCTAssertNil(bytes.range(of: Data("secretKey".utf8)))
        }
        XCTAssertEqual(provider.inputs.count, 8)
        XCTAssertEqual(Set(provider.inputs).count, 1, "The public PRF salt is deterministic for one binding")
        XCTAssertEqual(Set(provider.challenges).count, 8, "Each operation needs a fresh challenge")
        XCTAssertTrue(provider.allowed.allSatisfy { $0 == [provider.credentialID] })
        if let path = ProcessInfo.processInfo.environment["VEGA_PRF_SIGNATURE_FIXTURE_PATH"] {
            // Public verification material only: no PRF output, software secret or journal.
            try JSONSerialization.data(withJSONObject: fixtures, options: [.sortedKeys])
                .write(to: URL(fileURLWithPath: path))
        }
    }

    @MainActor func testMalformedInputsRejectBeforePromptAndStorage() async throws {
        let provider = PRFFakeProvider(), store = PRFTestStore()
        let signer = try makeSigner(makeClient(provider), store)
        for (algorithm, purpose, scope) in [(VegaSigningAlgorithm.es256, VegaCredentialPurpose.delegate, ""),
                                           (.winternitz, .walletRoot, self.scope)] {
            do { _ = try await signer.createCredential(algorithm: algorithm, scope: scope, purpose: purpose); XCTFail() }
            catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        }
        let valid = VegaSigningCredential(keyHandle: UUID().uuidString, algorithm: .winternitz,
            publicKey: Data(repeating: 1, count: 41), scope: scope, purpose: .delegate)
        let invalid = [
            VegaSigningCredential(version: 2, keyHandle: valid.keyHandle, algorithm: .winternitz, publicKey: valid.publicKey, scope: scope, purpose: .delegate),
            VegaSigningCredential(keyHandle: "00000000-0000-8000-8000-000000000000", algorithm: .winternitz, publicKey: valid.publicKey, scope: scope, purpose: .delegate),
            VegaSigningCredential(keyHandle: valid.keyHandle, algorithm: .winternitz, publicKey: valid.publicKey, scope: "wrong", purpose: .delegate),
            VegaSigningCredential(keyHandle: valid.keyHandle, algorithm: .winternitz, publicKey: Data(), scope: scope, purpose: .delegate),
            VegaSigningCredential(keyHandle: valid.keyHandle, algorithm: .winternitz, publicKey: valid.publicKey, scope: scope, purpose: .walletRoot)
        ]
        for credential in invalid {
            do { _ = try await signer.signAssertion(message, credential: credential, scope: scope, currentWinternitzPublicKey: valid.publicKey); XCTFail() }
            catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        }
        for (bytes, chain) in [(Data(), valid.publicKey), (message, Data())] {
            do { _ = try await signer.signAssertion(bytes, credential: valid, scope: scope, currentWinternitzPublicKey: chain); XCTFail() }
            catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        }
        XCTAssertTrue(provider.inputs.isEmpty)
        XCTAssertEqual(store.accessCount, 0)
    }

    @MainActor func testWrongPasskeyKeyBindingAndPurposeNeverRegenerate() async throws {
        let provider = PRFFakeProvider(), store = PRFTestStore()
        let client = try makeClient(provider), signer = try makeSigner(client, store)
        let credential = try await signer.createCredential(algorithm: .es256, scope: scope)
        let original = try XCTUnwrap(store.snapshot(credential.keyHandle))
        provider.wrongCredential = true
        do { _ = try await signer.signAssertion(message, credential: credential, scope: scope); XCTFail() }
        catch { XCTAssertEqual(error as? VegaError, .credentialMismatch) }
        provider.wrongCredential = false
        provider.wrongKey = true
        do { _ = try await signer.signAssertion(message, credential: credential, scope: scope); XCTFail() }
        catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
        provider.wrongKey = false
        let originProvider = PRFFakeProvider()
        originProvider.origin = "https://login.example.com"
        for changed in [try makeSigner(client, store, identifier: "other"),
                        try makeSigner(makeClient(originProvider, origin: originProvider.origin), store)] {
            do { _ = try await changed.signAssertion(message, credential: credential, scope: scope); XCTFail() }
            catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
        }
        let changedScope = VegaSigningCredential(keyHandle: credential.keyHandle, algorithm: .es256,
            publicKey: credential.publicKey, scope: "changed", purpose: .delegate)
        let changedPurpose = VegaSigningCredential(keyHandle: credential.keyHandle, algorithm: .es256,
            publicKey: credential.publicKey, scope: scope, purpose: .walletRoot)
        for changed in [changedScope, changedPurpose] {
            do { _ = try await signer.signAssertion(message, credential: changed, scope: changed.scope); XCTFail() }
            catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
        }
        XCTAssertEqual(store.snapshot(credential.keyHandle), original)
        XCTAssertEqual(store.writeCount, 0)
    }

    @MainActor func testUnsupportedPRFAndCancelledPromptDoNotGenerateOrStore() async throws {
        let store = PRFTestStore()
        let unsupported = try VegaPasskeyClient(relyingPartyID: "example.com", expectedOrigin: "https://example.com", provider: NoPRFProvider())
        let unavailable = try makeSigner(unsupported, store)
        do { _ = try await unavailable.createCredential(algorithm: .falcon512, scope: scope); XCTFail() }
        catch { XCTAssertEqual(error as? VegaPasskeyPRFError, .unavailable) }
        let provider = PRFFakeProvider(), signer = try makeSigner(makeClient(provider), store)
        provider.pause = true
        let task = Task { try await signer.createCredential(algorithm: .falcon512, scope: scope) }
        await provider.waitForPrompt()
        do { _ = try await signer.createCredential(algorithm: .es256, scope: scope); XCTFail() }
        catch { XCTAssertEqual(error as? VegaError, .busy) }
        task.cancel()
        provider.releasePrompt()
        do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(store.accessCount, 0)
    }

    func testEnvelopeAuthenticatesHeaderHandleBindingAndRejectsEscapedAccess() throws {
        let base = PRFTestStore(), key = SymmetricKey(data: Data(repeating: 9, count: 32))
        let binding = Data(repeating: 3, count: 32), handle = UUID().uuidString
        let wrapper = VegaPRFSigningStore(base: base, unlockKey: key, binding: binding)
        let marker = Data("known-secret-marker-with-journal".utf8)
        let escaped = try wrapper.withExclusiveAccess(keyHandle: handle) { record in
            try record.create(marker)
            XCTAssertEqual(try record.read(), marker)
            return record
        }
        XCTAssertThrowsError(try escaped.read()) { XCTAssertEqual($0 as? VegaSigningError, .storageFailure) }
        XCTAssertThrowsError(try escaped.create(marker)) { XCTAssertEqual($0 as? VegaSigningError, .storageFailure) }
        XCTAssertThrowsError(try escaped.write(marker)) { XCTAssertEqual($0 as? VegaSigningError, .storageFailure) }
        let first = try XCTUnwrap(base.snapshot(handle))
        XCTAssertNil(first.range(of: marker))
        try wrapper.withExclusiveAccess(keyHandle: handle) { try $0.write(marker) }
        let second = try XCTUnwrap(base.snapshot(handle))
        XCTAssertNotEqual(first, second, "Each checkpoint must use a new nonce")
        let otherHandle = UUID().uuidString
        base.replace(otherHandle, with: second)
        XCTAssertThrowsError(try wrapper.withExclusiveAccess(keyHandle: otherHandle) { try $0.read() })
        let changedBinding = VegaPRFSigningStore(base: base, unlockKey: key, binding: Data(repeating: 4, count: 32))
        XCTAssertThrowsError(try changedBinding.withExclusiveAccess(keyHandle: handle) { try $0.read() })
        let changedKey = VegaPRFSigningStore(base: base, unlockKey: SymmetricKey(data: Data(repeating: 8, count: 32)), binding: binding)
        XCTAssertThrowsError(try changedKey.withExclusiveAccess(keyHandle: handle) { try $0.read() })
        for offset in [0, 20, second.count - 1] {
            var tampered = second; tampered[offset] ^= 1
            base.replace(handle, with: tampered)
            XCTAssertThrowsError(try wrapper.withExclusiveAccess(keyHandle: handle) { try $0.read() }) {
                XCTAssertEqual($0 as? VegaSigningError, .recoveryRequired)
            }
        }
        base.replace(handle, with: marker)
        XCTAssertThrowsError(try wrapper.withExclusiveAccess(keyHandle: handle) { try $0.read() })
    }

    @MainActor func testEncryptedBurnFailureAndUncertainProofCommitRecovery() async throws {
        for afterCommit in [false, true] {
            let provider = PRFFakeProvider(), store = PRFTestStore()
            let client = try makeClient(provider), signer = try makeSigner(client, store)
            let credential = try await signer.createCredential(algorithm: .winternitz, scope: scope)
            store.fail(write: 2, afterCommit: afterCommit)
            do { _ = try await signer.signAssertion(message, credential: credential, scope: scope, currentWinternitzPublicKey: credential.publicKey); XCTFail() }
            catch { XCTAssertEqual(error as? VegaSigningError, .storageFailure) }
            store.fail(write: nil)
            let reopened = try makeSigner(client, store)
            if afterCommit {
                let proof = try await reopened.signAssertion(message, credential: credential, scope: scope, currentWinternitzPublicKey: credential.publicKey)
                let valid = try await reopened.verify(algorithm: .winternitz, message: message, publicKey: credential.publicKey, signature: proof)
                XCTAssertTrue(valid)
                let retry = try await reopened.signAssertion(message, credential: credential, scope: scope, currentWinternitzPublicKey: credential.publicKey)
                XCTAssertEqual(retry, proof)
            } else {
                do { _ = try await reopened.signAssertion(message, credential: credential, scope: scope, currentWinternitzPublicKey: credential.publicKey); XCTFail() }
                catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
            }
            XCTAssertEqual(store.writeCount, 2, "A reloaded burned key must not sign or checkpoint again")
        }
    }

    @MainActor func testIndependentUnlockedInstancesShareOneDurableWinternitzProof() async throws {
        let message = self.message, scope = self.scope
        let store = PRFTestStore()
        // Separate clients and PRF providers permit both ceremonies to finish;
        // only the durable store can prevent concurrent use of the old key.
        let firstProvider = PRFFakeProvider(), secondProvider = PRFFakeProvider()
        let first = try makeSigner(makeClient(firstProvider), store)
        let second = try makeSigner(makeClient(secondProvider), store)
        let credential = try await first.createCredential(algorithm: .winternitz, scope: scope)
        async let a = first.signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: credential.publicKey)
        async let b = second.signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: credential.publicKey)
        let proofs = try await (a, b)
        XCTAssertEqual(proofs.0, proofs.1)
        XCTAssertEqual(store.writeCount, 2)
        XCTAssertEqual(firstProvider.inputs.count, 2)
        XCTAssertEqual(secondProvider.inputs.count, 1)
        let nextKey = Data(proofs.0.prefix(41))
        let different = Data(repeating: 4, count: 69)
        do {
            _ = try await second.signAssertion(different, credential: credential, scope: scope,
                currentWinternitzPublicKey: credential.publicKey)
            XCTFail("Reused the pending key for another message")
        } catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
        let next = try await second.signAssertion(different, credential: credential, scope: scope,
            currentWinternitzPublicKey: nextKey)
        let valid = try await second.verify(algorithm: .winternitz, message: different, publicKey: nextKey, signature: next)
        XCTAssertTrue(valid)
    }

    @MainActor func testCancellationKeepsEncryptedCheckpointAndLockUntilWorkerFinishes() async throws {
        for checkpoint in [1, 2] {
            let provider = PRFFakeProvider(), store = PRFTestStore()
            let client = try makeClient(provider), signer = try makeSigner(client, store)
            let credential = try await signer.createCredential(algorithm: .winternitz, scope: scope)
            let gate = PRFCheckpointGate()
            store.pause(afterWrite: checkpoint, gate: gate)
            let task = Task { try await signer.signAssertion(message, credential: credential, scope: scope, currentWinternitzPublicKey: credential.publicKey) }
            let reached = await gate.waitForCheckpoint()
            XCTAssertTrue(reached)
            task.cancel()
            let secondEntered = PRFCheckpointGate()
            let attempted = PRFCheckpointGate()
            let contender = Task.detached {
                attempted.signalEntered()
                try store.withExclusiveAccess(keyHandle: credential.keyHandle) { _ in secondEntered.signalEntered() }
            }
            let attemptedAccess = await attempted.waitForCheckpoint()
            XCTAssertTrue(attemptedAccess)
            let enteredEarly = await secondEntered.waitForCheckpoint(timeout: 0.05)
            XCTAssertFalse(enteredEarly, "Cancellation must not release the base lock")
            gate.release()
            do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
            try await contender.value
            let reopened = try makeSigner(client, store)
            do {
                let proof = try await reopened.signAssertion(message, credential: credential, scope: scope, currentWinternitzPublicKey: credential.publicKey)
                XCTAssertEqual(checkpoint, 2)
                let valid = try await reopened.verify(algorithm: .winternitz, message: message, publicKey: credential.publicKey, signature: proof)
                XCTAssertTrue(valid)
            } catch {
                XCTAssertEqual(checkpoint, 1)
                XCTAssertEqual(error as? VegaSigningError, .recoveryRequired)
            }
            XCTAssertEqual(store.writeCount, checkpoint)
        }
    }

    @MainActor private func makeClient(_ provider: PRFFakeProvider, origin: String = "https://example.com") throws -> VegaPasskeyClient {
        try VegaPasskeyClient(relyingPartyID: "example.com", expectedOrigin: origin, provider: provider)
    }
    @MainActor private func makeSigner(_ client: VegaPasskeyClient, _ store: PRFTestStore, identifier: String = "test-store") throws -> VegaPasskeySoftwareSigner {
        try VegaPasskeySoftwareSigner(client: client, credentialID: Data([1, 2, 3]), store: store, storeIdentifier: identifier)
    }
}

@MainActor private final class PRFFakeProvider: VegaPasskeyPRFProvider {
    let credentialID = Data([1, 2, 3])
    var origin = "https://example.com"
    var inputs: [Data] = [], challenges: [Data] = [], allowed: [[Data]] = []
    var wrongCredential = false, wrongKey = false, pause = false
    private var continuation: CheckedContinuation<Void, Never>?
    private var entered: CheckedContinuation<Void, Never>?
    func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration { throw VegaError.invalidOptions }
    func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion { throw VegaError.invalidOptions }
    func authenticateWithPRF(_ options: VegaAuthenticationOptions, input: Data) async throws -> VegaPasskeyPRFResult {
        inputs.append(input); challenges.append(options.challenge); allowed.append(options.allowedCredentialIDs)
        if pause {
            await withCheckedContinuation { continuation in
                self.continuation = continuation
                entered?.resume(); entered = nil
            }
        }
        let client = try JSONSerialization.data(withJSONObject: ["type": "webauthn.get", "challenge": Base64URL.encode(options.challenge), "origin": origin])
        let assertion = VegaAssertion(credentialID: wrongCredential ? Data([4]) : credentialID, clientDataJSON: client,
            authenticatorData: Data(SHA256.hash(data: Data(options.relyingPartyID.utf8))) + Data([5, 0, 0, 0, 0]), signature: Data([1]))
        let key = SymmetricKey(data: Data(HMAC<SHA256>.authenticationCode(for: input,
            using: SymmetricKey(data: Data(repeating: wrongKey ? 8 : 9, count: 32)))))
        return VegaPasskeyPRFResult(assertion: assertion, key: key)
    }
    func waitForPrompt() async {
        if continuation != nil { return }
        await withCheckedContinuation { entered = $0 }
    }
    func releasePrompt() { pause = false; continuation?.resume(); continuation = nil }
}

@MainActor private final class NoPRFProvider: VegaPasskeyProvider {
    func register(_ options: VegaRegistrationOptions) async throws -> VegaRegistration { throw VegaError.invalidOptions }
    func authenticate(_ options: VegaAuthenticationOptions) async throws -> VegaAssertion { throw VegaError.invalidOptions }
}

private final class PRFCheckpointGate: @unchecked Sendable {
    private let entered = DispatchSemaphore(value: 0), resume = DispatchSemaphore(value: 0)
    func signalEntered() { entered.signal() }
    func hold() { entered.signal(); _ = resume.wait(timeout: .now() + 20) }
    func release() { resume.signal() }
    func waitForCheckpoint(timeout: TimeInterval = 20) async -> Bool {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async { continuation.resume(returning: self.entered.wait(timeout: .now() + timeout) == .success) }
        }
    }
}

/// Copies committed ciphertext bytes and models failures on both sides of a durable write.
private final class PRFTestStore: VegaSigningStore, @unchecked Sendable {
    private let mutex = NSRecursiveLock()
    private var records: [String: Data] = [:]
    private var writes = 0, accesses = 0
    private var failWrite: Int?, failAfterCommit = false, pausedWrite: Int?
    private var gate: PRFCheckpointGate?
    var writeCount: Int { mutex.lock(); defer { mutex.unlock() }; return writes }
    var accessCount: Int { mutex.lock(); defer { mutex.unlock() }; return accesses }
    func snapshot(_ handle: String) -> Data? { mutex.lock(); defer { mutex.unlock() }; return records[handle.lowercased()] }
    func replace(_ handle: String, with data: Data) { mutex.lock(); defer { mutex.unlock() }; records[handle.lowercased()] = data }
    func fail(write: Int?, afterCommit: Bool = false) { mutex.lock(); defer { mutex.unlock() }; failWrite = write; failAfterCommit = afterCommit }
    func pause(afterWrite: Int, gate: PRFCheckpointGate) { mutex.lock(); defer { mutex.unlock() }; pausedWrite = afterWrite; self.gate = gate }
    func withExclusiveAccess<T>(keyHandle: String, _ body: (any VegaSigningRecord) throws -> T) throws -> T {
        mutex.lock(); defer { mutex.unlock() }; accesses += 1
        return try body(Record(store: self, handle: keyHandle.lowercased()))
    }
    private final class Record: VegaSigningRecord {
        unowned let store: PRFTestStore
        let handle: String
        init(store: PRFTestStore, handle: String) { self.store = store; self.handle = handle }
        func read() throws -> Data? { store.records[handle] }
        func create(_ data: Data) throws {
            guard store.records[handle] == nil else { throw VegaSigningError.storageFailure }
            store.records[handle] = Data(data)
        }
        func write(_ data: Data) throws {
            guard store.records[handle] != nil else { throw VegaSigningError.storageFailure }
            store.writes += 1
            if store.failWrite == store.writes && !store.failAfterCommit { throw VegaSigningError.storageFailure }
            store.records[handle] = Data(data)
            if store.pausedWrite == store.writes { store.gate?.hold() }
            if store.failWrite == store.writes { throw VegaSigningError.storageFailure }
        }
    }
}
