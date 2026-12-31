import CryptoKit
import Foundation

/// An operation-scoped envelope over a trusted durable signing store. The base
/// store still owns exclusion and the persistence boundary of every checkpoint.
internal final class VegaPRFSigningStore: VegaSigningStore, @unchecked Sendable {
    private let base: any VegaSigningStore
    private let key: SymmetricKey
    private let binding: Data
    private static let header = Data("VegaPRFSigningRecord".utf8) + Data([1])

    init(base: any VegaSigningStore, unlockKey: SymmetricKey, binding: Data) {
        self.base = base
        self.binding = binding
        self.key = HKDF<SHA256>.deriveKey(inputKeyMaterial: unlockKey,
            salt: binding, info: Data("VegaPRFSigningRecord.encryption.v1".utf8), outputByteCount: 32)
    }

    func withExclusiveAccess<T>(keyHandle: String, _ body: (any VegaSigningRecord) throws -> T) throws -> T {
        guard let handle = Self.canonicalHandle(keyHandle) else { throw VegaSigningError.invalidInput }
        let header = Self.header + binding
        let aad = header + VegaPRFBinding.encode([Data(handle.utf8)])
        return try base.withExclusiveAccess(keyHandle: handle) { original in
            let record = EnvelopeRecord(base: original, key: key, header: header, aad: aad)
            defer { record.invalidate() }
            return try body(record)
        }
    }

    static func canonicalHandle(_ handle: String) -> String? {
        guard let uuid = UUID(uuidString: handle), handle.count == 36,
              uuid.uuidString.lowercased() == handle.lowercased(),
              uuid.uuid.6 >> 4 == 4, uuid.uuid.8 & 0xc0 == 0x80 else { return nil }
        return uuid.uuidString.lowercased()
    }
}

private final class EnvelopeRecord: VegaSigningRecord {
    private struct Access {
        let base: any VegaSigningRecord
        let key: SymmetricKey
        let header: Data
        let aad: Data
    }
    private let mutex = NSLock()
    private var access: Access?

    init(base: any VegaSigningRecord, key: SymmetricKey, header: Data, aad: Data) {
        access = Access(base: base, key: key, header: header, aad: aad)
    }

    func read() throws -> Data? {
        try whileActive { access in
            guard let envelope = try access.base.read() else { return nil }
            guard envelope.starts(with: access.header) else { throw VegaSigningError.recoveryRequired }
            do {
                let box = try AES.GCM.SealedBox(combined: envelope.dropFirst(access.header.count))
                return try AES.GCM.open(box, using: access.key, authenticating: access.aad)
            } catch { throw VegaSigningError.recoveryRequired }
        }
    }

    func create(_ data: Data) throws {
        try whileActive { try $0.base.create(seal(data, access: $0)) }
    }

    func write(_ data: Data) throws {
        try whileActive { try $0.base.write(seal(data, access: $0)) }
    }

    private func seal(_ data: Data, access: Access) throws -> Data {
        do {
            // CryptoKit chooses a fresh random 96-bit nonce for every checkpoint.
            let box = try AES.GCM.seal(data, using: access.key, authenticating: access.aad)
            guard let combined = box.combined else { throw VegaSigningError.storageFailure }
            return access.header + combined
        } catch { throw VegaSigningError.storageFailure }
    }

    func invalidate() {
        mutex.lock()
        defer { mutex.unlock() }
        // Release the key and underlying record even if a caller retained this wrapper.
        access = nil
    }

    private func whileActive<T>(_ body: (Access) throws -> T) throws -> T {
        mutex.lock()
        defer { mutex.unlock() }
        guard let access else { throw VegaSigningError.storageFailure }
        return try body(access)
    }
}

internal enum VegaPRFBinding {
    /// UInt64 big-endian byte lengths make boundaries unambiguous, including UTF-8.
    static func encode(_ fields: [Data]) -> Data {
        var output = Data()
        for field in fields {
            var length = UInt64(field.count).bigEndian
            withUnsafeBytes(of: &length) { output.append(contentsOf: $0) }
            output.append(field)
        }
        return output
    }

    static func context(relyingPartyID: String, origin: String, storeIdentifier: String,
                        scope: String, credentialID: Data) -> Data {
        encode([Data(relyingPartyID.utf8), Data(origin.utf8), Data(storeIdentifier.utf8),
                Data(scope.utf8), credentialID])
    }

    static func input(context: Data) -> Data {
        Data(SHA256.hash(data: encode([Data("VegaPasskeySoftwareSigner.prf.v1".utf8), context])))
    }

    static func envelope(context: Data) -> Data {
        Data(SHA256.hash(data: encode([Data("VegaPasskeySoftwareSigner.binding.v1".utf8), context])))
    }
}
