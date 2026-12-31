import SwiftUI
import UIKit

/// Formatting is presentation-only; clipboard and execution use the exact input.
enum AddressFormatting {
    /// Explicit, invisible break opportunities prevent text layout from adding
    /// discretionary hyphens. This string is for rendering only.
    static func fullDisplay(_ address: String) -> String {
        address.map(String.init).joined(separator: "\u{200B}")
    }

    static func abbreviated(_ address: String) -> String {
        guard address.count > 14, address.utf8.allSatisfy({
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
        }) else { return address }
        return "\(address.prefix(6))...\(address.suffix(4))"
    }
}

@MainActor
enum AddressClipboard {
    static func copy(_ address: String, to pasteboard: UIPasteboard? = nil) {
        (pasteboard ?? .general).string = address
    }
}

struct AddressDisplay: View {
    enum Format { case abbreviated, full }
    let address: String
    var title = "Asset address"
    var valueIdentifier = "address-value"
    var copyIdentifier = "address-copy"
    var format: Format = .abbreviated
    @State private var copied = false
    @State private var copyActivation = 0

    var body: some View {
        Group {
            if format == .full {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        titleLabel
                        Spacer(minLength: 8)
                        copyButton
                    }
                    Text(verbatim: AddressFormatting.fullDisplay(address))
                        .font(ShapesTypography.font(.subheadline).monospaced())
                        .foregroundStyle(ShapesTheme.text)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityLabel(address)
                        .accessibilityIdentifier(valueIdentifier)
                }
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    titleLabel
                    Spacer(minLength: 8)
                    Text(AddressFormatting.abbreviated(address))
                        .font(ShapesTypography.font(.subheadline).monospaced())
                        .foregroundStyle(ShapesTheme.text)
                        .lineLimit(1).minimumScaleFactor(0.75)
                        .accessibilityLabel(address)
                        .accessibilityIdentifier(valueIdentifier)
                        // Keep the text row's spacing while retaining a 44pt copy target.
                        .padding(.leading, 52)
                        .overlay(alignment: .leading) { copyButton }
                        .layoutPriority(1)
                }
            }
        }
        .onChange(of: address) { copied = false }
        .task(id: copyActivation) {
            guard copied else { return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            copied = false
        }
    }

    private var titleLabel: some View {
        Text(title)
            .font(ShapesTypography.font(.subheadline))
            .foregroundStyle(ShapesTheme.secondary)
    }

    private var copyButton: some View {
        Button {
            ShapesHaptics.play(.confirm)
            AddressClipboard.copy(address)
            copied = true
            copyActivation += 1
        } label: {
            ShapesCopyFeedback(copied: copied, activation: copyActivation, size: 16)
                .frame(width: 28, height: 28)
                .background(.white.opacity(0.06), in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(ShapesTheme.secondary)
        .accessibilityLabel(copied ? "Address copied" : "Copy address")
        .accessibilityHint("Copies the full original address")
        .accessibilityIdentifier(copyIdentifier)
    }
}
