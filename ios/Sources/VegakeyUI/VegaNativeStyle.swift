import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

@MainActor struct VegaPage<Content: View>: View {
    let title: String
    var subtitle: String?
    @ViewBuilder var content: () -> Content
    @Environment(\.colorScheme) private var scheme
    init(title: String, subtitle: String? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.title = title; self.subtitle = subtitle; self.content = content
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            VStack(alignment: .leading, spacing: 8) {
                Text(title).vegakeyFont(.title).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).vegakeyFont(.body).foregroundStyle(VegakeyTheme.muted(in: scheme))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            VStack(alignment: .leading, spacing: 16, content: content)
                .frame(maxWidth: .infinity, alignment: .leading)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}
@MainActor struct VegaCard<Content: View>: View {
    @ViewBuilder var content: () -> Content
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(alignment: .leading, spacing: 12, content: content)
            .frame(maxWidth: .infinity, alignment: .leading).padding(16)
            .background(VegakeyTheme.surface(in: scheme), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}
@MainActor struct VegaActionButton: View {
    let title: String
    var systemImage: String?
    var primary = true
    var disabled = false
    let action: () -> Void
    init(title: String, systemImage: String? = nil, primary: Bool = true, disabled: Bool = false, action: @escaping () -> Void) {
        self.title = title; self.systemImage = systemImage; self.primary = primary; self.disabled = disabled; self.action = action
    }
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let systemImage { Image(systemName: systemImage).accessibilityHidden(true) }
                Text(title)
            }
        }.buttonStyle(VegakeyButtonStyle(primary ? .primary : .secondary)).disabled(disabled)
    }
}
typealias VegaInputStyle = VegakeyTextFieldStyle

@MainActor struct VegaSectionHeader: View {
    let title: String
    var body: some View { Text(title).vegakeyFont(.section).accessibilityAddTraits(.isHeader) }
}
@MainActor struct VegaStatusBadge: View {
    let title: String
    var systemImage: String? = nil
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        HStack(spacing: 4) {
            if let systemImage { Image(systemName: systemImage).accessibilityHidden(true) }
            Text(title)
        }.vegakeyFont(.caption).padding(.horizontal, 10).padding(.vertical, 6)
            .background(VegakeyTheme.surface(in: scheme), in: Capsule())
            .accessibilityElement(children: .combine)
    }
}
@MainActor struct VegaDetailRow: View {
    let title: String
    let value: String
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 4) { label; detail }
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 16) {
                    label.layoutPriority(1)
                    Spacer(minLength: 0)
                    detail.multilineTextAlignment(.trailing)
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
    }
    private var label: some View { Text(title).vegakeyFont(.caption).foregroundStyle(VegakeyTheme.muted(in: scheme)) }
    private var detail: some View { Text(value).vegakeyFont(.body).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
}
@MainActor struct VegaNotice: View {
    let text: String
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        Text(text).vegakeyFont(.body).foregroundStyle(VegakeyTheme.muted(in: scheme)).fixedSize(horizontal: false, vertical: true)
    }
}
@MainActor struct VegaDivider: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View { Rectangle().fill(VegakeyTheme.border(in: scheme)).frame(height: 0.5).accessibilityHidden(true) }
}
@MainActor struct VegaMethodDivider: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        HStack(spacing: 16) { VegaDivider(); Text("or").vegakeyFont(.caption).foregroundStyle(VegakeyTheme.muted(in: scheme)); VegaDivider() }
            .padding(.vertical, 8).accessibilityHidden(true)
    }
}

/// Copy the original string, even when its visual preview is abbreviated.
@MainActor enum VegaClipboard {
    static func copy(_ value: String) -> Bool {
        #if canImport(UIKit)
        UIPasteboard.general.string = value
        return true
        #elseif canImport(AppKit)
        NSPasteboard.general.clearContents()
        return NSPasteboard.general.setString(value, forType: .string)
        #else
        return false
        #endif
    }
}
@MainActor struct VegaCopyValue: View {
    let value: String
    var label = "Copy"
    @State private var copied = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Text(value).vegakeyFont(.monospaced).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { copied = VegaClipboard.copy(value) } label: {
                Image(systemName: copied ? "checkmark" : "square.on.square").frame(width: 44, height: 44)
            }.buttonStyle(.plain).accessibilityLabel(copied ? "Copied" : label).accessibilityValue(value)
                .contentTransition(.opacity).animation(VegaTrayMotion.operationFeedbackAnimation(reduceMotion: reduceMotion), value: copied)
        }.onChange(of: value) { copied = false }
    }
}
@MainActor struct VegaAddressRow: View {
    var title = "Wallet address"
    let value: String
    @State private var copied = false
    @State private var expanded = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var preview: String { value.count > 14 ? String(value.prefix(6)) + " … " + String(value.suffix(4)) : value }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).vegakeyFont(.caption).foregroundStyle(VegakeyTheme.muted(in: scheme))
            HStack(spacing: 8) {
                Button { withAnimation(VegaTrayMotion.operationFeedbackAnimation(reduceMotion: reduceMotion)) { expanded.toggle() } } label: {
                    Text(expanded ? value : preview).vegakeyFont(.monospaced).multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }.buttonStyle(.plain).accessibilityLabel(title).accessibilityValue(value)
                    .accessibilityHint(expanded ? "Hide the full value" : "Show the full value")
                Button { copied = VegaClipboard.copy(value) } label: {
                    Image(systemName: copied ? "checkmark" : "square.on.square").frame(width: 44, height: 44)
                }.buttonStyle(.plain).accessibilityLabel(copied ? "Copied" : "Copy full \(title.lowercased())").accessibilityValue(value)
            }
        }.onChange(of: value) { copied = false; expanded = false }
    }
}
@MainActor struct VegaJSONDisclosure: View {
    let title: String
    let value: VegaUIJSON
    private var formatted: String {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "Unavailable"
    }
    var body: some View {
        DisclosureGroup(title) {
            Text(formatted).vegakeyFont(.monospaced).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
        }.vegakeyFont(.body).padding(.vertical, 4)
    }
}
@MainActor struct VegaBackButton: View {
    @ObservedObject var presenter: VegaAccountPresenter
    var body: some View {
        Button { presenter.navigate(presenter.hasIdentity ? .account : .signIn) } label: {
            Label("Back", systemImage: "arrow.left")
        }.buttonStyle(VegakeyButtonStyle(.quiet, fullWidth: false))
    }
}
