import CryptoKit
import Darwin
import Foundation
import LocalAuthentication
import Security

/// A record is usable only during its store's exclusive-access callback.
/// Each successful create or write is a synchronous persistent checkpoint.
public protocol VegaSigningRecord: AnyObject {
    func read() throws -> Data?
    func create(_ data: Data) throws
    func write(_ data: Data) throws
}

public protocol VegaSigningStore: Sendable {
    /// Complete all signing and checkpoint work before returning from this synchronous callback.
    /// Cancellation must not release exclusive access while that work is still running.
    func withExclusiveAccess<T>(keyHandle: String, _ body: (any VegaSigningRecord) throws -> T) throws -> T
}

// The device-unlocked policy is reserved for records already encrypted with a
// passkey PRF key. Ordinary software and hardware stores keep user presence.
enum VegaKeychainAuthentication { case userPresence, deviceUnlocked }

/// Stores secrets only in the device Keychain. Lock files contain a public random
/// coordination identifier, never key material or signing state.
///
/// Every process accessing a service must use this store and the same lock directory.
/// With `accessGroup`, also supply `appGroupIdentifier` and that app group's
/// container's `Library/Application Support/Vega/SigningLocks` directory.
/// This fixed shared location prevents processes from choosing incompatible locks.
/// Never remove or replace lock files: records are bound to their physical lock
/// file and become inaccessible if it is lost, copied, or replaced.
/// Such records require recovery or revocation and enrollment of a new key; the
/// store never changes a record's binding to adopt a replacement lock file.
/// New records require device-owner user presence through Keychain access control.
///
/// Keychain success is the persistence boundary supplied by the operating system;
/// this store cannot detect device rollback or promise additional power-loss durability.
public final class VegaKeychainSigningStore: VegaSigningStore, @unchecked Sendable {
    private let service: String
    private let accessGroup: String?
    private let namespaceDirectory: URL
    private let authentication: VegaKeychainAuthentication

    public convenience init(service: String, accessGroup: String? = nil, appGroupIdentifier: String? = nil,
                            lockDirectory: URL? = nil) throws {
        try self.init(service: service, accessGroup: accessGroup, appGroupIdentifier: appGroupIdentifier,
                      lockDirectory: lockDirectory, authentication: .userPresence)
    }

    init(service: String, accessGroup: String? = nil, appGroupIdentifier: String? = nil,
         lockDirectory: URL? = nil, authentication: VegaKeychainAuthentication) throws {
        guard !service.isEmpty, !service.utf8.contains(0) else { throw VegaSigningError.invalidInput }
        let manager = FileManager.default
        let directory: URL
        if let accessGroup {
            guard !accessGroup.isEmpty, !accessGroup.utf8.contains(0),
                  let appGroupIdentifier, !appGroupIdentifier.isEmpty, !appGroupIdentifier.utf8.contains(0),
                  let lockDirectory, lockDirectory.isFileURL,
                  let container = manager.containerURL(forSecurityApplicationGroupIdentifier: appGroupIdentifier) else {
                throw VegaSigningError.invalidInput
            }
            let shared = container.appendingPathComponent("Library/Application Support/Vega/SigningLocks", isDirectory: true)
            guard lockDirectory.standardizedFileURL.resolvingSymlinksInPath() == shared.standardizedFileURL.resolvingSymlinksInPath() else {
                throw VegaSigningError.invalidInput
            }
            directory = shared
        } else if appGroupIdentifier != nil {
            throw VegaSigningError.invalidInput
        } else if let lockDirectory {
            guard lockDirectory.isFileURL else { throw VegaSigningError.invalidInput }
            directory = lockDirectory
        } else {
            do {
                directory = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                            appropriateFor: nil, create: true)
                    .appendingPathComponent("Vega/SigningLocks", isDirectory: true)
            } catch { throw VegaSigningError.storageFailure }
        }

        // Keep service strings out of paths, including separators and excessively long names.
        let namespace = SHA256.hash(data: Data(service.utf8)).map { String(format: "%02x", $0) }.joined()
        let root = directory.standardizedFileURL
        do {
            try manager.createDirectory(at: root, withIntermediateDirectories: true,
                                        attributes: [.posixPermissions: 0o700])
            var backupExcludedRoot = root
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try backupExcludedRoot.setResourceValues(values)
        } catch { throw VegaSigningError.storageFailure }

        let rootFD = try Self.openDirectory(root.path)
        defer { close(rootFD) }
        if mkdirat(rootFD, namespace, 0o700) != 0, errno != EEXIST { throw VegaSigningError.storageFailure }
        let namespaceFD = openat(rootFD, namespace, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard namespaceFD >= 0 else { throw VegaSigningError.storageFailure }
        defer { close(namespaceFD) }
        try Self.secureDirectory(namespaceFD)

        self.service = service
        self.accessGroup = accessGroup
        self.namespaceDirectory = root.appendingPathComponent(namespace, isDirectory: true)
        self.authentication = authentication
    }

    public func withExclusiveAccess<T>(keyHandle: String, _ body: (any VegaSigningRecord) throws -> T) throws -> T {
        guard let uuid = UUID(uuidString: keyHandle), keyHandle.count == 36,
              uuid.uuidString.lowercased() == keyHandle.lowercased() else { throw VegaSigningError.invalidInput }
        // UUID spelling aliases must address both the same Keychain item and the same lock.
        let account = uuid.uuidString.lowercased()
        let directoryFD = try Self.openDirectory(namespaceDirectory.path)
        defer { close(directoryFD) }
        let fd = openat(directoryFD, account + ".lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw VegaSigningError.storageFailure }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_uid == geteuid(), info.st_nlink == 1, fchmod(fd, 0o600) == 0 else {
            throw VegaSigningError.storageFailure
        }
        while flock(fd, LOCK_EX) != 0 {
            guard errno == EINTR else { throw VegaSigningError.storageFailure }
        }
        // Bind queries to this physical lock, including when a nil access group
        // would otherwise search every group accessible to the application.
        let binding = try Self.recordBinding(fd: fd, info: info)
        // Closing the descriptor also releases the lock after a throwing callback.
        // No cancellation handler may unlock this descriptor before the callback finishes.
        let record = KeychainSigningRecord(service: service, account: account, accessGroup: accessGroup,
                                          binding: binding, authentication: authentication)
        defer { record.invalidate() }
        return try body(record)
    }

    private static func openDirectory(_ path: String) throws -> Int32 {
        let fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw VegaSigningError.storageFailure }
        do { try secureDirectory(fd) } catch { close(fd); throw error }
        return fd
    }

    private static func secureDirectory(_ fd: Int32) throws {
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFDIR,
              info.st_uid == geteuid(), fchmod(fd, 0o700) == 0 else { throw VegaSigningError.storageFailure }
    }

    private static func recordBinding(fd: Int32, info: stat) throws -> Data {
        // Recheck length after taking the lock: another accessor may have initialized it.
        var current = stat()
        guard fstat(fd, &current) == 0 else { throw VegaSigningError.storageFailure }
        var nonce = [UInt8](repeating: 0, count: 32)
        if current.st_size == 0 {
            guard SecRandomCopyBytes(kSecRandomDefault, nonce.count, &nonce) == errSecSuccess else {
                throw VegaSigningError.storageFailure
            }
            var offset = 0
            while offset < nonce.count {
                let written = nonce.withUnsafeBytes { pwrite(fd, $0.baseAddress!.advanced(by: offset), nonce.count - offset, off_t(offset)) }
                if written < 0, errno == EINTR { continue }
                guard written > 0 else { throw VegaSigningError.storageFailure }
                offset += written
            }
            while fsync(fd) != 0 { guard errno == EINTR else { throw VegaSigningError.storageFailure } }
        } else {
            guard current.st_size == nonce.count else { throw VegaSigningError.storageFailure }
            var offset = 0
            while offset < nonce.count {
                let count = nonce.count
                let received = nonce.withUnsafeMutableBytes { pread(fd, $0.baseAddress!.advanced(by: offset), count - offset, off_t(offset)) }
                if received < 0, errno == EINTR { continue }
                guard received > 0 else { throw VegaSigningError.storageFailure }
                offset += received
            }
        }
        return Data(SHA256.hash(data: Data(nonce) + Data("\(info.st_dev):\(info.st_ino)".utf8)))
    }
}

/// Authentication is shared only within one exclusive store callback. Retaining
/// a context does not extend its lifetime: the store invalidates it on callback exit.
public protocol VegaSigningAuthenticationRecord: VegaSigningRecord {
    func signingAuthenticationContext() throws -> LAContext
}

private final class KeychainSigningRecord: VegaSigningAuthenticationRecord {
    private let query: [String: Any]
    private let authenticationContext: LAContext
    private let authentication: VegaKeychainAuthentication
    private let mutex = NSLock()
    private var active = true

    init(service: String, account: String, accessGroup: String?, binding: Data,
         authentication: VegaKeychainAuthentication) {
        // Reuse authentication only across this exclusive callback's checkpoints.
        // A new request gets a fresh context, with no device-unlock reuse window.
        let context = LAContext()
        self.authenticationContext = context
        self.authentication = authentication
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrGeneric as String: binding,
            kSecAttrSynchronizable as String: false,
            kSecUseDataProtectionKeychain as String: true,
            kSecUseAuthenticationContext as String: context,
        ]
        if let accessGroup { query[kSecAttrAccessGroup as String] = accessGroup }
        self.query = query
    }

    func read() throws -> Data? {
        try whileActive {
            guard var request = try uniqueQuery() else { return nil }
            request[kSecReturnData as String] = true
            request[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(request as CFDictionary, &result)
            try Self.requireSuccess(status)
            guard let data = result as? Data else { throw VegaSigningError.storageFailure }
            return data
        }
    }

    func signingAuthenticationContext() throws -> LAContext {
        try whileActive { authenticationContext }
    }

    func create(_ data: Data) throws {
        try whileActive {
            // Also reject a previous record in another accessible group if the
            // application's default insertion group changed after an update.
            guard try uniqueQuery() == nil else { throw VegaSigningError.storageFailure }
            let flags: SecAccessControlCreateFlags = authentication == .userPresence ? .userPresence : []
            guard let protection = SecAccessControlCreateWithFlags(nil,
                kSecAttrAccessibleWhenUnlockedThisDeviceOnly, flags, nil) else {
                throw VegaSigningError.storageFailure
            }
            var request = query
            request[kSecValueData as String] = data
            request[kSecAttrAccessControl as String] = protection
            // A duplicate must fail: overwriting can reset one-time signing state.
            try Self.requireSuccess(SecItemAdd(request as CFDictionary, nil))
        }
    }

    func write(_ data: Data) throws {
        try whileActive {
            guard let request = try uniqueQuery() else { throw VegaSigningError.storageFailure }
            // Preserve the access control established by create. No policy migration.
            let attributes: [String: Any] = [kSecValueData as String: data]
            // Missing records must fail: never recreate lost one-time signing state.
            try Self.requireSuccess(SecItemUpdate(request as CFDictionary, attributes as CFDictionary))
        }
    }

    private func uniqueQuery() throws -> [String: Any]? {
        var request = query
        request[kSecReturnAttributes as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitAll
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        try Self.requireSuccess(status)
        guard let matches = result as? [[String: Any]], matches.count == 1,
              let group = matches[0][kSecAttrAccessGroup as String] as? String else {
            throw VegaSigningError.storageFailure
        }
        // Never issue an update with a wildcard group, even if only one currently matches.
        var exact = query
        exact[kSecAttrAccessGroup as String] = group
        return exact
    }

    private static func requireSuccess(_ status: OSStatus) throws {
        if status == errSecUserCanceled { throw CancellationError() }
        guard status == errSecSuccess else { throw VegaSigningError.storageFailure }
    }

    func invalidate() {
        mutex.lock()
        defer { mutex.unlock() }
        active = false
        authenticationContext.invalidate()
    }

    private func whileActive<T>(_ body: () throws -> T) throws -> T {
        mutex.lock()
        defer { mutex.unlock() }
        guard active else { throw VegaSigningError.storageFailure }
        return try body()
    }
}
