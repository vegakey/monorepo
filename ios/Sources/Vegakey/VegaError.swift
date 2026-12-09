import Foundation

public enum VegaError: Error, Equatable, LocalizedError {
    case busy
    case cancelled
    case unsupportedOptions
    case invalidOptions
    case invalidResponse
    case credentialMismatch
    case relyingPartyMismatch
    case challengeMismatch
    case originMismatch

    public var errorDescription: String? {
        switch self {
        case .busy: return "A passkey request is already in progress."
        case .cancelled: return "Passkey approval was cancelled."
        case .unsupportedOptions: return "These passkey options are unsupported."
        case .invalidOptions: return "The passkey request is invalid."
        case .invalidResponse: return "The passkey response is invalid."
        case .credentialMismatch: return "The selected passkey does not match this wallet."
        case .relyingPartyMismatch: return "The passkey relying party changed."
        case .challengeMismatch: return "The passkey response does not match this request."
        case .originMismatch: return "The passkey origin does not match this deployment."
        }
    }
}
