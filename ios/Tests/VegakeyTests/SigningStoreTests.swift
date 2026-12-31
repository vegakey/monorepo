import CryptoKit
import Darwin
import XCTest
@testable import Vegakey

final class SigningStoreTests: XCTestCase {
    func testRejectsUnsafeHandlesBeforeCallingBody() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try VegaKeychainSigningStore(service: "vega.validation", lockDirectory: directory)
        for handle in ["", "../key", UUID().uuidString + "/../key", "00000000000000000000000000000000",
                       "{00000000-0000-0000-0000-000000000000}", "00000000-0000-0000-0000-00000000000g"] {
            var called = false
            XCTAssertThrowsError(try store.withExclusiveAccess(keyHandle: handle) { _ in called = true }) {
                XCTAssertEqual($0 as? VegaSigningError, .invalidInput)
            }
            XCTAssertFalse(called)
        }
    }

    func testSharedKeychainRequiresMatchingSharedLockDirectory() throws {
        XCTAssertThrowsError(try VegaKeychainSigningStore(service: "vega", accessGroup: "group.vega.tests")) {
            XCTAssertEqual($0 as? VegaSigningError, .invalidInput)
        }
        XCTAssertThrowsError(try VegaKeychainSigningStore(service: "vega", appGroupIdentifier: "group.vega.tests")) {
            XCTAssertEqual($0 as? VegaSigningError, .invalidInput)
        }
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        XCTAssertThrowsError(try VegaKeychainSigningStore(service: "vega", accessGroup: "group.vega.tests",
                                                         appGroupIdentifier: "group.vega.tests",
                                                         lockDirectory: directory)) {
            XCTAssertEqual($0 as? VegaSigningError, .invalidInput)
        }
        XCTAssertThrowsError(try VegaKeychainSigningStore(service: "")) {
            XCTAssertEqual($0 as? VegaSigningError, .invalidInput)
        }
        XCTAssertThrowsError(try VegaKeychainSigningStore(service: "vega", lockDirectory: URL(string: "https://example.test/locks")!)) {
            XCTAssertEqual($0 as? VegaSigningError, .invalidInput)
        }
    }

    func testEscapedRecordsFailAfterSuccessAndThrowingCallbacksReleaseLock() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try VegaKeychainSigningStore(service: "vega.lifetime", lockDirectory: directory)
        let handle = UUID().uuidString
        let escaped = try store.withExclusiveAccess(keyHandle: handle) { $0 }
        assertInactive(escaped)

        var thrownRecord: (any VegaSigningRecord)?
        XCTAssertThrowsError(try store.withExclusiveAccess(keyHandle: handle) { record -> Void in
            thrownRecord = record
            throw CallbackFailure.expected
        }) { XCTAssertTrue($0 is CallbackFailure) }
        assertInactive(try XCTUnwrap(thrownRecord))
        // A new descriptor must be able to take ownership after the throwing callback.
        XCTAssertEqual(try store.withExclusiveAccess(keyHandle: handle) { _ in 7 }, 7)
    }

    func testIndependentInstancesAndUUIDAliasesSerializeDespiteCancellation() async throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let service = "vega.cancellation"
        let firstStore = try VegaKeychainSigningStore(service: service, lockDirectory: directory)
        let secondStore = try VegaKeychainSigningStore(service: service, lockDirectory: directory)
        let handle = UUID().uuidString
        let entered = DispatchSemaphore(value: 0)
        let continueWork = DispatchSemaphore(value: 0)
        let finalCheckpoint = DispatchSemaphore(value: 0)
        let finishWork = DispatchSemaphore(value: 0)
        let secondAttempted = DispatchSemaphore(value: 0)
        let secondEntered = DispatchSemaphore(value: 0)
        defer { continueWork.signal(); finishWork.signal() }

        let first = Task.detached {
            try firstStore.withExclusiveAccess(keyHandle: handle.uppercased()) { _ in
                entered.signal()
                guard continueWork.wait(timeout: .now() + 5) == .success else { throw CallbackFailure.timeout }
                // Model a signer that continues working after its first durable checkpoint.
                finalCheckpoint.signal()
                guard finishWork.wait(timeout: .now() + 5) == .success else { throw CallbackFailure.timeout }
            }
        }
        XCTAssertEqual(entered.wait(timeout: .now() + 5), .success)
        first.cancel()
        let second = Task.detached {
            secondAttempted.signal()
            try secondStore.withExclusiveAccess(keyHandle: handle.lowercased()) { _ -> Void in secondEntered.signal() }
        }
        XCTAssertEqual(secondAttempted.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(secondEntered.wait(timeout: .now() + 0.05), .timedOut)
        try assertLockHeld(directory: directory, service: service, handle: handle)
        continueWork.signal()
        XCTAssertEqual(finalCheckpoint.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(secondEntered.wait(timeout: .now() + 0.05), .timedOut)
        try assertLockHeld(directory: directory, service: service, handle: handle)
        finishWork.signal()
        try await first.value
        try await second.value
        XCTAssertEqual(secondEntered.wait(timeout: .now() + 5), .success)
    }

    func testLockMetadataIsPrivateAndServiceCannotEscapeNamespace() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let service = "../../outside/service"
        let handle = UUID().uuidString
        let store = try VegaKeychainSigningStore(service: service, lockDirectory: directory)
        try store.withExclusiveAccess(keyHandle: handle) { _ in }
        let lockURL = lockURL(directory: directory, service: service, handle: handle)
        let manager = FileManager.default
        for (url, expectedMode) in [(directory, 0o700), (lockURL.deletingLastPathComponent(), 0o700), (lockURL, 0o600)] {
            let attrs = try manager.attributesOfItem(atPath: url.path)
            XCTAssertEqual((attrs[.posixPermissions] as? NSNumber)?.intValue, expectedMode)
        }
        XCTAssertEqual(try Data(contentsOf: lockURL).count, 32)
        XCTAssertEqual(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        XCTAssertEqual(try manager.contentsOfDirectory(atPath: directory.path).count, 1)
    }

    func testRefusesSymlinkAndHardLinkedLockFiles() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let service = "vega.link-safety"
        let handle = UUID().uuidString
        let store = try VegaKeychainSigningStore(service: service, lockDirectory: directory)
        let url = lockURL(directory: directory, service: service, handle: handle)
        let target = directory.appendingPathComponent("unrelated-file")
        let marker = Data("unrelated test data".utf8)
        try marker.write(to: target)
        let manager = FileManager.default
        try manager.createSymbolicLink(at: url, withDestinationURL: target)
        XCTAssertThrowsError(try store.withExclusiveAccess(keyHandle: handle) { _ in XCTFail("Followed a symlink") }) {
            XCTAssertEqual($0 as? VegaSigningError, .storageFailure)
        }
        try manager.removeItem(at: url)
        try manager.linkItem(at: target, to: url)
        XCTAssertThrowsError(try store.withExclusiveAccess(keyHandle: handle) { _ in XCTFail("Accepted a hard link") }) {
            XCTAssertEqual($0 as? VegaSigningError, .storageFailure)
        }
        XCTAssertEqual(try Data(contentsOf: target), marker)
    }

    func testCorruptedCoordinationIdentifierFailsBeforeRecordAccess() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let service = "vega.lock-corruption"
        let handle = UUID().uuidString
        let store = try VegaKeychainSigningStore(service: service, lockDirectory: directory)
        try store.withExclusiveAccess(keyHandle: handle) { _ in }
        let url = lockURL(directory: directory, service: service, handle: handle)
        try Data(repeating: 1, count: 31).write(to: url)
        var called = false
        XCTAssertThrowsError(try store.withExclusiveAccess(keyHandle: handle) { _ in called = true }) {
            XCTAssertEqual($0 as? VegaSigningError, .storageFailure)
        }
        XCTAssertFalse(called)
        XCTAssertEqual(try Data(contentsOf: url).count, 31)
    }

    #if os(macOS)
    func testLockExcludesAnotherProcessUntilCallbackReturns() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let service = "vega.process-exclusion"
        let handle = UUID().uuidString
        let store = try VegaKeychainSigningStore(service: service, lockDirectory: directory)
        let url = lockURL(directory: directory, service: service, handle: handle)
        try store.withExclusiveAccess(keyHandle: handle) { _ in
            // lockf uses BSD flock and exits EX_TEMPFAIL when a nonblocking acquisition fails.
            XCTAssertEqual(try externalLockStatus(url), 75)
        }
        XCTAssertEqual(try externalLockStatus(url), 0)
    }

    private func externalLockStatus(_ url: URL) throws -> Int32 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/lockf")
        process.arguments = ["-k", "-s", "-t", "0", url.path, "/usr/bin/true"]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        return process.terminationStatus
    }
    #endif

    private func assertInactive(_ record: any VegaSigningRecord, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try record.read(), file: file, line: line) { XCTAssertEqual($0 as? VegaSigningError, .storageFailure) }
        XCTAssertThrowsError(try record.create(Data()), file: file, line: line) { XCTAssertEqual($0 as? VegaSigningError, .storageFailure) }
        XCTAssertThrowsError(try record.write(Data()), file: file, line: line) { XCTAssertEqual($0 as? VegaSigningError, .storageFailure) }
    }

    private func temporaryDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("vega-signing-tests-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false)
        return url
    }

    private func lockURL(directory: URL, service: String, handle: String) -> URL {
        let namespace = SHA256.hash(data: Data(service.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent(namespace).appendingPathComponent(handle.lowercased() + ".lock")
    }

    private func assertLockHeld(directory: URL, service: String, handle: String) throws {
        let fd = open(lockURL(directory: directory, service: service, handle: handle).path, O_RDWR | O_CLOEXEC)
        guard fd >= 0 else { throw CallbackFailure.unavailable }
        defer { close(fd) }
        let result = flock(fd, LOCK_EX | LOCK_NB)
        let failure = errno
        XCTAssertEqual(result, -1)
        XCTAssertEqual(failure, EWOULDBLOCK)
    }
}

private enum CallbackFailure: Error {
    case expected
    case timeout
    case unavailable
}
