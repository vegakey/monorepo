import SwiftUI

private struct VegaAccountDismissKey: EnvironmentKey {
    static var defaultValue: (() -> Void)? { nil }
}
extension EnvironmentValues {
    /// Terminal controls in embedded screen content use the surrounding tray's
    /// close lifecycle. A nil value preserves direct host action integration.
    public var vegaAccountDismiss: (() -> Void)? {
        get { self[VegaAccountDismissKey.self] }
        set { self[VegaAccountDismissKey.self] = newValue }
    }
}
