import Foundation

/// A Foundation-only JSON value used by account transports and native adapters.
public enum VegaJSON: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([VegaJSON])
    case object([String: VegaJSON])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([VegaJSON].self) { self = .array(value) }
        else { self = .object(try container.decode([String: VegaJSON].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    public subscript(key: String) -> VegaJSON? {
        guard case .object(let value) = self else { return nil }
        return value[key]
    }

    public var string: String? {
        guard case .string(let value) = self else { return nil }
        return value
    }

    public var double: Double? {
        guard case .number(let value) = self else { return nil }
        return value
    }

    public var bool: Bool? {
        guard case .bool(let value) = self else { return nil }
        return value
    }

    public var array: [VegaJSON]? {
        guard case .array(let value) = self else { return nil }
        return value
    }

    public var object: [String: VegaJSON]? {
        guard case .object(let value) = self else { return nil }
        return value
    }

    public static func encoded<T: Encodable>(_ value: T) throws -> VegaJSON {
        try JSONDecoder().decode(VegaJSON.self, from: JSONEncoder().encode(value))
    }
}
