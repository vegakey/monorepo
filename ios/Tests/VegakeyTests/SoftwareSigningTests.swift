import Foundation
import XCTest
@testable import Vegakey

final class SoftwareSigningTests: XCTestCase {
    private let message = Data((0..<69).map(UInt8.init))
    private let scope = "example|genesis|program|wallet|signer"

    func testAllAlgorithmsSignVerifyNormalizeAndRestore() async throws {
        let store = TestSigningStore()
        let signer = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
        var fixtures: [[String: Any]] = []
        for algorithm in VegaSigningAlgorithm.allCases {
            let credential = try await signer.createCredential(algorithm: algorithm, scope: scope)
            XCTAssertEqual(credential.publicKey.count, algorithm.publicKeySize)
            // A new instance must restore secret/journal ownership from the same store.
            let restored = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
            let signature = try await restored.signAssertion(message, credential: credential, scope: scope,
                currentWinternitzPublicKey: algorithm == .winternitz ? credential.publicKey : nil)
            let valid = try await signer.verify(algorithm: algorithm, message: message,
                publicKey: credential.publicKey, signature: signature)
            XCTAssertTrue(valid, algorithm.rawValue)
            let altered = Data(repeating: 3, count: 69)
            let invalid = try await signer.verify(algorithm: algorithm, message: altered,
                publicKey: credential.publicKey, signature: signature)
            XCTAssertFalse(invalid, algorithm.rawValue)
            let normalized = try await signer.normalizeSignature(signature, algorithm: algorithm)
            XCTAssertEqual(normalized.count, algorithm.wireSignatureSize)
            fixtures.append(["algorithm": algorithm.rawValue, "publicKey": [UInt8](credential.publicKey),
                "message": [UInt8](message), "signature": [UInt8](signature), "normalized": [UInt8](normalized)])
        }
        if let path = ProcessInfo.processInfo.environment["VEGA_SIGNATURE_FIXTURE_PATH"] {
            try JSONSerialization.data(withJSONObject: fixtures, options: [.sortedKeys])
                .write(to: URL(fileURLWithPath: path))
        }
    }

    func testWinternitzRetainsExactProofThenAdvancesOnlyWithChainKey() async throws {
        let store = TestSigningStore()
        let signer = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
        let credential = try await signer.createCredential(algorithm: .winternitz, scope: scope)
        let proof = try await signer.signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: credential.publicKey)
        let restored = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
        let retry = try await restored.signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: credential.publicKey)
        XCTAssertEqual(retry, proof)
        let other = Data(repeating: 4, count: 69)
        do {
            _ = try await restored.signAssertion(other, credential: credential, scope: scope,
                currentWinternitzPublicKey: credential.publicKey)
            XCTFail("Reused pending key for a different message")
        } catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
        let advancedKey = Data(proof.prefix(41))
        let next = try await restored.signAssertion(other, credential: credential, scope: scope,
            currentWinternitzPublicKey: advancedKey)
        let valid = try await signer.verify(algorithm: .winternitz, message: other, publicKey: advancedKey, signature: next)
        XCTAssertTrue(valid)
        do {
            _ = try await signer.signAssertion(message, credential: credential, scope: scope,
                currentWinternitzPublicKey: Data(next.prefix(41)))
            XCTFail("Signed an already advanced message again")
        } catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
    }

    func testBurnCheckpointWithoutCommittedProofCannotRetry() async throws {
        let store = TestSigningStore()
        let signer = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
        let credential = try await signer.createCredential(algorithm: .winternitz, scope: scope)
        // Simulate loss after burn commit and before proof commit.
        store.setFailure(write: 2, afterCommit: false)
        do {
            _ = try await signer.signAssertion(message, credential: credential, scope: scope,
                currentWinternitzPublicKey: credential.publicKey)
            XCTFail("Ignored failed proof checkpoint")
        } catch { XCTAssertEqual(error as? VegaSigningError, .storageFailure) }
        store.setFailure(write: nil)
        do {
            _ = try await VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess).signAssertion(message, credential: credential, scope: scope,
                currentWinternitzPublicKey: credential.publicKey)
            XCTFail("Reused burned key after reload")
        } catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
    }

    func testLostProofCommitResponseRecoversExactProof() async throws {
        let store = TestSigningStore()
        let signer = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
        let credential = try await signer.createCredential(algorithm: .winternitz, scope: scope)
        store.setFailure(write: 2, afterCommit: true)
        do {
            _ = try await signer.signAssertion(message, credential: credential, scope: scope,
                currentWinternitzPublicKey: credential.publicKey)
            XCTFail("Expected uncertain checkpoint response")
        } catch { XCTAssertEqual(error as? VegaSigningError, .storageFailure) }
        store.setFailure(write: nil)
        let proof = try await signer.signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: credential.publicKey)
        let valid = try await signer.verify(algorithm: .winternitz, message: message,
            publicKey: credential.publicKey, signature: proof)
        XCTAssertTrue(valid)
        XCTAssertEqual(store.writeCount, 2, "Recovery must reuse the committed proof without another write or signature")
    }

    func testScopeAndDelegateRestrictionsRejectBeforeSecretUse() async throws {
        let signer = VegaSoftwareSigner(store: TestSigningStore(), consent: .allowPrivateKeysInProcess)
        do {
            _ = try await signer.createCredential(algorithm: .winternitz, scope: scope, purpose: .walletRoot)
            XCTFail("Created Winternitz root")
        } catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        let credential = try await signer.createCredential(algorithm: .mlDsa44, scope: scope)
        do {
            _ = try await signer.signAssertion(message, credential: credential, scope: "wrong")
            XCTFail("Accepted changed deployment scope")
        } catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
    }

    func testConcurrentInstancesReturnOneRetainedWinternitzProof() async throws {
        let message = self.message, scope = self.scope
        let store = TestSigningStore()
        let first = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
        let second = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
        let credential = try await first.createCredential(algorithm: .winternitz, scope: scope)
        async let a = first.signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: credential.publicKey)
        async let b = second.signAssertion(message, credential: credential, scope: scope,
            currentWinternitzPublicKey: credential.publicKey)
        let proofs = try await (a, b)
        XCTAssertEqual(proofs.0, proofs.1)
        XCTAssertEqual(store.writeCount, 2, "Only one burn and one proof may be committed")
    }

    func testCancellationAtPersistentCheckpointsPreservesBurnAndProof() async throws {
        let message = self.message, scope = self.scope
        for checkpoint in [1, 2] {
            let store = TestSigningStore()
            let signer = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
            let credential = try await signer.createCredential(algorithm: .winternitz, scope: scope)
            let gate = CheckpointGate()
            store.pause(afterWrite: checkpoint, gate: gate)
            let task = Task {
                try await signer.signAssertion(message, credential: credential, scope: scope,
                    currentWinternitzPublicKey: credential.publicKey)
            }
            let reached = await gate.waitUntilReached()
            task.cancel()
            gate.release()
            guard reached else {
                _ = try? await task.value
                XCTFail("Signing did not reach the persistent checkpoint")
                return
            }
            do { _ = try await task.value; XCTFail("Published a cancelled proof") }
            catch { XCTAssertTrue(error is CancellationError) }
            XCTAssertEqual(store.writeCount, checkpoint)
            let reloaded = VegaSoftwareSigner(store: store, consent: .allowPrivateKeysInProcess)
            do {
                let proof = try await reloaded.signAssertion(message, credential: credential, scope: scope,
                    currentWinternitzPublicKey: credential.publicKey)
                XCTAssertEqual(checkpoint, 2, "A burn without proof must require owner recovery")
                let valid = try await reloaded.verify(algorithm: .winternitz, message: message,
                    publicKey: credential.publicKey, signature: proof)
                XCTAssertTrue(valid)
            } catch {
                XCTAssertEqual(checkpoint, 1)
                XCTAssertEqual(error as? VegaSigningError, .recoveryRequired)
            }
            XCTAssertEqual(store.writeCount, checkpoint, "Recovery must never sign the burned key again")
        }
    }
}

private final class CheckpointGate: @unchecked Sendable {
    private let entered = DispatchSemaphore(value: 0)
    private let resume = DispatchSemaphore(value: 0)
    func pause() { entered.signal(); resume.wait() }
    func release() { resume.signal() }
    func waitUntilReached() async -> Bool {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                continuation.resume(returning: self.entered.wait(timeout: .now() + 20) == .success)
            }
        }
    }
}

/// Test-only durable-checkpoint simulation. Each write copies bytes, and failures can occur
/// on either side of a commit. Production has no memory-store fallback.
private final class TestSigningStore: VegaSigningStore, @unchecked Sendable {
    private let lock = NSRecursiveLock()
    private var records: [String: Data] = [:]
    private var failWrite: Int?
    private var failAfterCommit = false
    private var writes = 0
    private var pauseWrite: Int?
    private var gate: CheckpointGate?
    var writeCount: Int { lock.lock(); defer { lock.unlock() }; return writes }
    func setFailure(write: Int?, afterCommit: Bool = false) {
        lock.lock(); defer { lock.unlock() }; failWrite = write; failAfterCommit = afterCommit
    }
    func pause(afterWrite: Int, gate: CheckpointGate) {
        lock.lock(); defer { lock.unlock() }; pauseWrite = afterWrite; self.gate = gate
    }
    func withExclusiveAccess<T>(keyHandle: String, _ body: (any VegaSigningRecord) throws -> T) throws -> T {
        lock.lock(); defer { lock.unlock() }
        return try body(Record(store: self, key: keyHandle))
    }
    private final class Record: VegaSigningRecord {
        unowned let store: TestSigningStore
        let key: String
        init(store: TestSigningStore, key: String) { self.store = store; self.key = key }
        func read() throws -> Data? { store.records[key] }
        func create(_ data: Data) throws {
            guard store.records[key] == nil else { throw VegaSigningError.storageFailure }
            store.records[key] = data
        }
        func write(_ data: Data) throws {
            store.writes += 1
            if store.failWrite == store.writes && !store.failAfterCommit { throw VegaSigningError.storageFailure }
            store.records[key] = data
            if store.pauseWrite == store.writes { store.gate?.pause() }
            if store.failWrite == store.writes { throw VegaSigningError.storageFailure }
        }
    }
}
