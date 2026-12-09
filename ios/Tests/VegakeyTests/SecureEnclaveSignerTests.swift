import CryptoKit
import Foundation
import LocalAuthentication
import XCTest
@testable import Vegakey

final class SecureEnclaveSignerTests: XCTestCase {
    private let message = Data((0..<69).map(UInt8.init))
    private let scope = "enclave-test|genesis|program|wallet|signer"

    func testCreatesOnlyOpaqueReferenceAndPublicCredentialThenRestoresAndSigns() async throws {
        let store = EnclaveSignerTestStore()
        let backend = EnclaveSignerTestBackend()
        backend.forceHighS = true
        let signer = try VegaSecureEnclaveSigner(store: store, backend: backend)
        XCTAssertEqual(signer.supportedAlgorithms, [.es256])
        if case .secureEnclave = signer.privateKeyProtection {} else { XCTFail("Incorrect protection contract") }
        let credential = try await signer.createCredential(algorithm: .es256, scope: scope, purpose: .walletRoot)
        XCTAssertEqual(credential.publicKey.count, 33)
        XCTAssertEqual(try XCTUnwrap(UUID(uuidString: credential.keyHandle)).uuid.6 >> 4, 8)
        XCTAssertEqual(credential.purpose, .walletRoot)
        XCTAssertEqual(store.createCount, 1)
        XCTAssertEqual(store.writeCount, 0)
        let original = try XCTUnwrap(store.raw(credential.keyHandle))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: original) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["format", "version", "credential", "opaqueKeyRepresentation"])
        XCTAssertEqual(object["format"] as? String, "org.vegakey.secure-enclave-p256")
        XCTAssertEqual(Data(base64Encoded: try XCTUnwrap(object["opaqueKeyRepresentation"] as? String)), backend.lastOpaque)
        XCTAssertFalse(backend.usedMainThread)
        XCTAssertTrue(backend.lastContext === store.lastContext)
        let creationContext = backend.lastContext

        let restored = try VegaSecureEnclaveSigner(store: store, backend: backend)
        let signature = try await restored.signAssertion(message, credential: credential, scope: scope)
        let parsed = try P256.Signing.ECDSASignature(derRepresentation: signature)
        let publicKey = try P256.Signing.PublicKey(compressedRepresentation: credential.publicKey)
        XCTAssertTrue(publicKey.isValidSignature(parsed, for: message))
        let half: [UInt8] = [127,255,255,255,128,0,0,0,127,255,255,255,255,255,255,255,
                            222,115,125,86,211,139,207,66,121,220,229,97,126,49,146,168]
        XCTAssertFalse(half.lexicographicallyPrecedes(Array(parsed.rawRepresentation.suffix(32))))
        let unnormalized = try P256.Signing.ECDSASignature(derRepresentation: XCTUnwrap(backend.lastSignature))
        XCTAssertTrue(half.lexicographicallyPrecedes(Array(unnormalized.rawRepresentation.suffix(32))),
            "The test must exercise conversion of a high-S backend signature")
        XCTAssertFalse(backend.lastContext === creationContext)
        XCTAssertTrue(backend.lastContext === store.lastContext)
        XCTAssertEqual(store.raw(credential.keyHandle), original, "Signing must not replace or migrate a key")
        XCTAssertEqual(backend.generateCount, 1)
        XCTAssertEqual(backend.restoreCount, 1)
        XCTAssertEqual(backend.liveKeyCount, 0, "A key handle must not escape its exclusive callback")

        // Cross-check public signature bytes against the SDK's actual TS-compatible verifier.
        let valid = try VegaCryptoRuntime().call("verify", ["algorithm": "es256", "message": [UInt8](message),
            "publicKey": [UInt8](credential.publicKey), "signature": [UInt8](signature)])["valid"] as? Bool
        XCTAssertEqual(valid, true)
    }

    func testUnsupportedAlgorithmsAndInvalidInputsRejectBeforeStoreOrKeyWork() async throws {
        let store = EnclaveSignerTestStore()
        let backend = EnclaveSignerTestBackend()
        let signer = try VegaSecureEnclaveSigner(store: store, backend: backend)
        for algorithm in [VegaSigningAlgorithm.mlDsa44, .falcon512, .winternitz] {
            do {
                _ = try await signer.createCredential(algorithm: algorithm, scope: scope)
                XCTFail("Accepted unsupported algorithm")
            } catch { XCTAssertEqual(error as? VegaSecureEnclaveSigningError, .unsupportedAlgorithm) }
            let unsupported = VegaSigningCredential(keyHandle: UUID().uuidString, algorithm: algorithm,
                publicKey: Data(repeating: 0, count: algorithm.publicKeySize), scope: scope, purpose: .delegate)
            do {
                _ = try await signer.signAssertion(message, credential: unsupported, scope: scope)
                XCTFail("Accepted unsupported algorithm")
            } catch { XCTAssertEqual(error as? VegaSecureEnclaveSigningError, .unsupportedAlgorithm) }
        }
        do {
            _ = try await signer.createCredential(algorithm: .es256, scope: "")
            XCTFail("Accepted empty scope")
        } catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        XCTAssertEqual(store.accessCount, 0)
        XCTAssertEqual(backend.generateCount, 0)
        XCTAssertEqual(backend.restoreCount, 0)

        let credential = try await signer.createCredential(algorithm: .es256, scope: scope)
        let accesses = store.accessCount
        let invalid = [
            VegaSigningCredential(version: 2, keyHandle: credential.keyHandle, algorithm: .es256,
                publicKey: credential.publicKey, scope: scope, purpose: .delegate),
            VegaSigningCredential(keyHandle: "../key", algorithm: .es256,
                publicKey: credential.publicKey, scope: scope, purpose: .delegate),
            VegaSigningCredential(keyHandle: credential.keyHandle, algorithm: .es256,
                publicKey: Data([1]), scope: scope, purpose: .delegate)
        ]
        for value in invalid {
            do { _ = try await signer.signAssertion(message, credential: value, scope: scope); XCTFail("Accepted invalid input") }
            catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        }
        do { _ = try await signer.signAssertion(Data([1]), credential: credential, scope: scope); XCTFail("Accepted wrong message size") }
        catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        do { _ = try await signer.signAssertion(message, credential: credential, scope: "other"); XCTFail("Accepted wrong scope") }
        catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        do {
            _ = try await signer.signAssertion(message, credential: credential, scope: scope, currentWinternitzPublicKey: Data([1]))
            XCTFail("Accepted inapplicable key parameter")
        } catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        XCTAssertEqual(store.accessCount, accesses)
    }

    func testTamperedMissingLegacyAndSubstitutedRecordsNeverSignOrRecreate() async throws {
        let store = EnclaveSignerTestStore()
        let backend = EnclaveSignerTestBackend()
        let signer = try VegaSecureEnclaveSigner(store: store, backend: backend)
        let credential = try await signer.createCredential(algorithm: .es256, scope: scope)
        let other = try await signer.createCredential(algorithm: .es256, scope: scope)
        let original = try XCTUnwrap(store.raw(credential.keyHandle))
        let source = try XCTUnwrap(JSONSerialization.jsonObject(with: original) as? [String: Any])
        var alteredFormat = source; alteredFormat["format"] = "other"
        var alteredVersion = source; alteredVersion["version"] = 2
        var emptyReference = source; emptyReference["opaqueKeyRepresentation"] = ""
        var changedReference = source
        changedReference["opaqueKeyRepresentation"] = backend.lastOpaque?.base64EncodedString()
        var changedCredential = source
        var metadata = try XCTUnwrap(source["credential"] as? [String: Any])
        metadata["purpose"] = "walletRoot"
        changedCredential["credential"] = metadata
        let corruptRecords = try [alteredFormat, alteredVersion, emptyReference, changedReference, changedCredential]
            .map { try JSONSerialization.data(withJSONObject: $0) }
        for data in corruptRecords + [Data(), Data(original.dropLast()), Data("{\"secretKey\":\"legacy\"}".utf8)] {
            store.replace(credential.keyHandle, data)
            do { _ = try await signer.signAssertion(message, credential: credential, scope: scope); XCTFail("Accepted tampered record") }
            catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
            XCTAssertEqual(store.raw(credential.keyHandle), data)
        }
        store.replace(credential.keyHandle, nil)
        do { _ = try await signer.signAssertion(message, credential: credential, scope: scope); XCTFail("Recreated missing key") }
        catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
        store.replace(other.keyHandle, original)
        do { _ = try await signer.signAssertion(message, credential: other, scope: scope); XCTFail("Accepted copied record") }
        catch { XCTAssertEqual(error as? VegaSigningError, .recoveryRequired) }
        XCTAssertEqual(backend.signCount, 0)
        XCTAssertEqual(store.createCount, 2)
        XCTAssertEqual(store.writeCount, 0)
        XCTAssertEqual(backend.liveKeyCount, 0)
    }

    func testSoftwareCredentialRejectsBeforeReadingPrivateKeyRecord() async throws {
        let store = EnclaveSignerTestStore()
        let backend = EnclaveSignerTestBackend()
        let signer = try VegaSecureEnclaveSigner(store: store, backend: backend)
        let handle = UUID().uuidString
        XCTAssertEqual(try XCTUnwrap(UUID(uuidString: handle)).uuid.6 >> 4, 4)
        let credential = VegaSigningCredential(keyHandle: handle, algorithm: .es256,
            publicKey: P256.Signing.PrivateKey().publicKey.compressedRepresentation, scope: scope, purpose: .delegate)
        // Models a legitimate software record at its version-4 handle. The strict
        // signer must reject before its store can return these secret-bearing bytes.
        let privateRecord = Data("{\"secretKey\":\"software-private-key-marker\"}".utf8)
        store.replace(handle, privateRecord)
        do { _ = try await signer.signAssertion(message, credential: credential, scope: scope); XCTFail("Read a software record") }
        catch { XCTAssertEqual(error as? VegaSigningError, .invalidInput) }
        XCTAssertEqual(store.accessCount, 0)
        XCTAssertEqual(backend.restoreCount, 0)
        XCTAssertEqual(store.raw(handle), privateRecord)
    }

    func testUnavailableAndHardwareErrorsFailClosedWithoutFallback() async throws {
        let store = EnclaveSignerTestStore()
        let unavailable = EnclaveSignerTestBackend(available: false)
        XCTAssertThrowsError(try VegaSecureEnclaveSigner(store: store, backend: unavailable)) {
            XCTAssertEqual($0 as? VegaSecureEnclaveSigningError, .unavailable)
        }
        XCTAssertEqual(store.accessCount, 0)
        if !VegaSecureEnclaveSigner.isAvailable {
            XCTAssertThrowsError(try VegaSecureEnclaveSigner(store: store)) {
                XCTAssertEqual($0 as? VegaSecureEnclaveSigningError, .unavailable)
            }
        }
        let backend = EnclaveSignerTestBackend()
        backend.failGeneration = true
        let signer = try VegaSecureEnclaveSigner(store: store, backend: backend)
        do { _ = try await signer.createCredential(algorithm: .es256, scope: scope); XCTFail("Ignored hardware error") }
        catch { XCTAssertTrue(error is EnclaveSignerTestFailure) }
        XCTAssertEqual(store.createCount, 0)
        backend.failGeneration = false
        let credential = try await signer.createCredential(algorithm: .es256, scope: scope)
        backend.failSigning = true
        do { _ = try await signer.signAssertion(message, credential: credential, scope: scope); XCTFail("Ignored signing failure") }
        catch { XCTAssertTrue(error is EnclaveSignerTestFailure) }
        XCTAssertEqual(store.createCount, 1)
        XCTAssertEqual(store.writeCount, 0)
        XCTAssertEqual(backend.liveKeyCount, 0)
    }

    func testCancellationRetainsLockUntilHardwareFinishesAndSuppressesSignature() async throws {
        let store = EnclaveSignerTestStore()
        let backend = EnclaveSignerTestBackend()
        let first = try VegaSecureEnclaveSigner(store: store, backend: backend)
        let second = try VegaSecureEnclaveSigner(store: store, backend: backend)
        let credential = try await first.createCredential(algorithm: .es256, scope: scope)
        let gate = EnclaveSignerTestGate()
        backend.signatureGate = gate
        let message = self.message, scope = self.scope
        let signing = Task { try await first.signAssertion(message, credential: credential, scope: scope) }
        guard await gate.waitUntilEntered() else { gate.release(); XCTFail("Hardware call did not start"); return }
        signing.cancel()
        XCTAssertEqual(store.activeCallbacks, 1)
        XCTAssertEqual(backend.liveKeyCount, 1)
        let competing = Task { try await second.signAssertion(message, credential: credential, scope: scope) }
        // A separate provider must remain outside the original exclusive callback.
        let attempted = await store.waitForAttempts(3)
        XCTAssertTrue(attempted)
        XCTAssertEqual(store.accessCount, 2, "The second signer must not enter before the cancelled hardware call finishes")
        gate.release()
        do { _ = try await signing.value; XCTFail("Published a cancelled signature") }
        catch { XCTAssertTrue(error is CancellationError) }
        let signature = try await competing.value
        XCTAssertFalse(signature.isEmpty)
        XCTAssertEqual(store.activeCallbacks, 0)
        XCTAssertEqual(backend.liveKeyCount, 0)
        XCTAssertEqual(store.createCount, 1)
    }

    func testCancelledBeforeStartDoesNotGenerateOrAccessStore() async throws {
        let store = EnclaveSignerTestStore()
        let backend = EnclaveSignerTestBackend()
        let signer = try VegaSecureEnclaveSigner(store: store, backend: backend)
        let scope = self.scope
        let start = EnclaveSignerTestGate()
        let task = Task {
            await start.waitForRelease()
            return try await signer.createCredential(algorithm: .es256, scope: scope)
        }
        task.cancel()
        start.release()
        do { _ = try await task.value; XCTFail("Ignored cancellation before start") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(store.accessCount, 0)
        XCTAssertEqual(backend.generateCount, 0)
    }
}

private enum EnclaveSignerTestFailure: Error { case expected; case timeout }

private final class EnclaveSignerTestGate: @unchecked Sendable {
    private let entered = DispatchSemaphore(value: 0)
    private let resume = DispatchSemaphore(value: 0)
    func pause() throws {
        entered.signal()
        guard resume.wait(timeout: .now() + 10) == .success else { throw EnclaveSignerTestFailure.timeout }
    }
    func release() { resume.signal() }
    func waitUntilEntered() async -> Bool {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async { continuation.resume(returning: self.entered.wait(timeout: .now() + 10) == .success) }
        }
    }
    func waitForRelease() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async { _ = self.resume.wait(timeout: .now() + 10); continuation.resume() }
        }
    }
}

/// Only the backend is fake. Opaque references are random tokens, with test keys
/// retained by this fake hardware owner. No raw private key is passed to the store.
private final class EnclaveSignerTestBackend: VegaEnclaveSigningBackend, @unchecked Sendable {
    let isAvailable: Bool
    private let mutex = NSRecursiveLock()
    private var keys: [Data: P256.Signing.PrivateKey] = [:]
    private var generated = 0, restored = 0, signed = 0, live = 0
    private var mainThread = false
    private var context: LAContext?
    private var opaque: Data?
    private var signature: Data?
    private var gate: EnclaveSignerTestGate?
    var failGeneration = false
    var failSigning = false
    var forceHighS = false
    var generateCount: Int { locked { generated } }
    var restoreCount: Int { locked { restored } }
    var signCount: Int { locked { signed } }
    var liveKeyCount: Int { locked { live } }
    var usedMainThread: Bool { locked { mainThread } }
    var lastContext: LAContext? { locked { context } }
    var lastOpaque: Data? { locked { opaque } }
    var lastSignature: Data? { locked { signature } }
    var signatureGate: EnclaveSignerTestGate? { get { locked { gate } } set { locked { gate = newValue } } }
    init(available: Bool = true) { isAvailable = available }
    func generate(context: LAContext) throws -> any VegaEnclaveSigningKey {
        try locked {
            generated += 1; mainThread = mainThread || Thread.isMainThread; self.context = context
            if failGeneration { throw EnclaveSignerTestFailure.expected }
            let reference = Data(UUID().uuidString.utf8)
            let key = P256.Signing.PrivateKey()
            keys[reference] = key; opaque = reference; live += 1
            return Key(owner: self, privateKey: key, reference: reference)
        }
    }
    func restore(_ opaqueRepresentation: Data, context: LAContext) throws -> any VegaEnclaveSigningKey {
        try locked {
            restored += 1; mainThread = mainThread || Thread.isMainThread; self.context = context
            guard let key = keys[opaqueRepresentation] else { throw VegaSigningError.recoveryRequired }
            live += 1
            return Key(owner: self, privateKey: key, reference: opaqueRepresentation)
        }
    }
    private func locked<T>(_ body: () throws -> T) rethrows -> T { mutex.lock(); defer { mutex.unlock() }; return try body() }
    private final class Key: VegaEnclaveSigningKey {
        let owner: EnclaveSignerTestBackend
        let privateKey: P256.Signing.PrivateKey
        let opaqueRepresentation: Data
        var publicKey: Data { privateKey.publicKey.compressedRepresentation }
        init(owner: EnclaveSignerTestBackend, privateKey: P256.Signing.PrivateKey, reference: Data) {
            self.owner = owner; self.privateKey = privateKey; self.opaqueRepresentation = reference
        }
        deinit { owner.locked { owner.live -= 1 } }
        func signature(for message: Data) throws -> Data {
            let gate = try owner.locked { () throws -> EnclaveSignerTestGate? in
                owner.signed += 1
                if owner.failSigning { throw EnclaveSignerTestFailure.expected }
                let gate = owner.gate
                owner.gate = nil
                return gate
            }
            try gate?.pause()
            let signature = try privateKey.signature(for: message)
            var raw = [UInt8](signature.rawRepresentation)
            let order: [UInt8] = [255,255,255,255,0,0,0,0,255,255,255,255,255,255,255,255,
                                 188,230,250,173,167,23,158,132,243,185,202,194,252,99,37,81]
            let half: [UInt8] = [127,255,255,255,128,0,0,0,127,255,255,255,255,255,255,255,
                                222,115,125,86,211,139,207,66,121,220,229,97,126,49,146,168]
            let s = Array(raw.suffix(32))
            if owner.forceHighS && !half.lexicographicallyPrecedes(s) {
                var borrow = 0
                for index in stride(from: 31, through: 0, by: -1) {
                    let difference = Int(order[index]) - Int(s[index]) - borrow
                    raw[index + 32] = UInt8(truncatingIfNeeded: difference)
                    borrow = difference < 0 ? 1 : 0
                }
            }
            let output = try P256.Signing.ECDSASignature(rawRepresentation: Data(raw)).derRepresentation
            owner.locked { owner.signature = output }
            return output
        }
    }
}

private final class EnclaveSignerTestStore: VegaSigningStore, @unchecked Sendable {
    private let mutex = NSRecursiveLock()
    private let metrics = NSLock()
    private var records: [String: Data] = [:]
    private var accesses = 0, creates = 0, writes = 0, active = 0, attempts = 0
    private var context: LAContext?
    var accessCount: Int { metric { accesses } }
    var createCount: Int { metric { creates } }
    var writeCount: Int { metric { writes } }
    var activeCallbacks: Int { metric { active } }
    var lastContext: LAContext? { metric { context } }
    func raw(_ handle: String) -> Data? { mutex.lock(); defer { mutex.unlock() }; return records[handle.lowercased()] }
    func replace(_ handle: String, _ data: Data?) { mutex.lock(); defer { mutex.unlock() }; records[handle.lowercased()] = data }
    func waitForAttempts(_ count: Int) async -> Bool {
        for _ in 0..<200 {
            if metric({ attempts >= count }) { return true }
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        return false
    }
    private func metric<T>(_ body: () -> T) -> T { metrics.lock(); defer { metrics.unlock() }; return body() }
    func withExclusiveAccess<T>(keyHandle: String, _ body: (any VegaSigningRecord) throws -> T) throws -> T {
        metric { attempts += 1 }
        mutex.lock(); defer { mutex.unlock() }
        let context = LAContext()
        metric { accesses += 1; active += 1; self.context = context }
        let record = Record(owner: self, handle: keyHandle.lowercased(), context: context)
        defer { record.active = false; context.invalidate(); metric { active -= 1 } }
        return try body(record)
    }
    private final class Record: VegaSigningAuthenticationRecord {
        unowned let owner: EnclaveSignerTestStore
        let handle: String
        let context: LAContext
        var active = true
        init(owner: EnclaveSignerTestStore, handle: String, context: LAContext) {
            self.owner = owner; self.handle = handle; self.context = context
        }
        func signingAuthenticationContext() throws -> LAContext { try requireActive(); return context }
        func read() throws -> Data? { try requireActive(); return owner.records[handle] }
        func create(_ data: Data) throws {
            try requireActive()
            guard owner.records[handle] == nil else { throw VegaSigningError.storageFailure }
            owner.records[handle] = data
            owner.metric { owner.creates += 1 }
        }
        func write(_ data: Data) throws { try requireActive(); owner.metric { owner.writes += 1 }; throw EnclaveSignerTestFailure.expected }
        private func requireActive() throws { guard active else { throw VegaSigningError.storageFailure } }
    }
}
