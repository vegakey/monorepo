import SwiftUI

/// Native Vegakey foundations. The component structure and motion follow Shapes'
/// iOS design system; colors and density follow the Vegakey account surfaces.
public enum VegakeyTheme {
    public static func background(in scheme: ColorScheme) -> Color { color(scheme == .dark ? 0x0A0A0A : 0xFFFFFF) }
    public static func surface(in scheme: ColorScheme) -> Color { color(scheme == .dark ? 0x1A1A1A : 0xF4F4F5) }
    public static func text(in scheme: ColorScheme) -> Color { color(scheme == .dark ? 0xFAFAFA : 0x0A0A0A) }
    public static func muted(in scheme: ColorScheme) -> Color { color(scheme == .dark ? 0x999999 : 0x6C6C6C) }
    public static func border(in scheme: ColorScheme) -> Color { text(in: scheme).opacity(0.15) }
    static func networkBackground(in scheme: ColorScheme) -> Color { color(scheme == .dark ? 0x241C10 : 0xFFF6DE) }
    static func networkText(in scheme: ColorScheme) -> Color { color(scheme == .dark ? 0xF2BF77 : 0x985000) }
    private static func color(_ hex: UInt32) -> Color {
        Color(red: Double((hex >> 16) & 255) / 255, green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
    }
}

public enum VegakeyMetrics {
    public static let small: CGFloat = 8
    public static let spacing: CGFloat = 16
    public static let pageInset: CGFloat = 24
    public static let controlHeight: CGFloat = 48
    public static let cardRadius: CGFloat = 16
    public static let trayRadius: CGFloat = 32
}

public enum VegakeyTypeRole: Sendable {
    case body, caption, title, section, balance, monospaced, button
    fileprivate var size: CGFloat {
        switch self { case .body, .monospaced: return 14; case .caption: return 12; case .title: return 24
        case .section, .button: return 16; case .balance: return 32 }
    }
    fileprivate var relativeStyle: Font.TextStyle {
        switch self { case .caption: return .caption; case .title: return .title2; case .section: return .headline
        case .balance: return .largeTitle; default: return .subheadline }
    }
    fileprivate var weight: Font.Weight {
        switch self { case .title, .section, .balance, .button: return .medium; default: return .regular }
    }
}

/// SF Pro, as in Shapes, with Vegakey's type sizes and native Dynamic Type scaling.
public struct VegakeyFont: ViewModifier {
    private let role: VegakeyTypeRole
    @ScaledMetric private var size: CGFloat
    public init(_ role: VegakeyTypeRole) {
        self.role = role
        _size = ScaledMetric(wrappedValue: role.size, relativeTo: role.relativeStyle)
    }
    public func body(content: Content) -> some View {
        content.font(.system(size: size, weight: role.weight, design: role == .monospaced ? .monospaced : .default))
            .tracking(role == .title ? -0.6 : (role == .balance ? -1 : 0))
    }
}
extension View {
    public func vegakeyFont(_ role: VegakeyTypeRole) -> some View { modifier(VegakeyFont(role)) }
}

public struct VegakeyButtonStyle: ButtonStyle {
    public enum Role: Sendable { case primary, secondary, quiet }
    private let role: Role
    private let fullWidth: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public init(_ role: Role = .primary, fullWidth: Bool = true) { self.role = role; self.fullWidth = fullWidth }
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .vegakeyFont(.button)
            .multilineTextAlignment(.center)
            .padding(.horizontal, role == .quiet ? 12 : 16).padding(.vertical, 12)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: VegakeyMetrics.controlHeight)
            .foregroundStyle(role == .primary ? VegakeyTheme.background(in: scheme) : VegakeyTheme.text(in: scheme))
            .background(role == .primary ? VegakeyTheme.text(in: scheme) : (role == .quiet ? .clear : VegakeyTheme.surface(in: scheme)), in: Capsule())
            .contentShape(Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.76 : 1) : 0.4)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.98 : 1)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Adapted from ShapesInputStyle: native editing on a shared, readable surface.
public struct VegakeyTextFieldStyle: TextFieldStyle {
    @Environment(\.colorScheme) private var scheme
    public init() {}
    public func _body(configuration: TextField<Self._Label>) -> some View {
        configuration.vegakeyFont(.body)
            .foregroundStyle(VegakeyTheme.text(in: scheme))
            .padding(.horizontal, 16).padding(.vertical, 12)
            .frame(minHeight: VegakeyMetrics.controlHeight)
            .background(VegakeyTheme.surface(in: scheme), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .tint(VegakeyTheme.text(in: scheme))
    }
}

public struct VegakeyPillOption: Identifiable, Sendable {
    public let id: String
    public let title: String
    public init(id: String, title: String) { self.id = id; self.title = title }
}

/// Shapes' matched capsule selection, on Vegakey's opaque account surface.
@MainActor public struct VegakeyPillSwitcher: View {
    private let label: String
    private let options: [VegakeyPillOption]
    @Binding private var selection: String
    @Namespace private var highlight
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public init(label: String, options: [VegakeyPillOption], selection: Binding<String>) {
        self.label = label; self.options = options; _selection = selection
    }
    public var body: some View {
        HStack(spacing: 4) {
            ForEach(options) { option in
                Button { selection = option.id } label: {
                    Text(option.title).vegakeyFont(.body).fontWeight(.medium)
                        .foregroundStyle(selection == option.id ? VegakeyTheme.background(in: scheme) : VegakeyTheme.muted(in: scheme))
                        .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 44)
                        .background {
                            if selection == option.id {
                                Capsule().fill(VegakeyTheme.text(in: scheme)).matchedGeometryEffect(id: "selection", in: highlight)
                            }
                        }.contentShape(Capsule())
                }.buttonStyle(.plain).accessibilityAddTraits(selection == option.id ? [.isSelected] : [])
            }
        }.padding(4).background(VegakeyTheme.surface(in: scheme), in: Capsule())
            .animation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.88), value: selection)
            .accessibilityElement(children: .contain).accessibilityLabel(label)
    }
}

/// The canonical four-petal geometry from packages/design-system, drawn natively.
public struct VegakeyBrandMark: View {
    private let size: CGFloat
    public init(size: CGFloat = 24) { self.size = size }
    public var body: some View {
        VegakeyFlowerShape().fill(.foreground).frame(width: size, height: size).accessibilityLabel("Vegakey")
    }
}
private struct VegakeyFlowerShape: Shape {
    func path(in rect: CGRect) -> Path {
        var petal = Path()
        petal.move(to: CGPoint(x: 48.2, y: 24.1))
        petal.addCurve(to: CGPoint(x: 24.1, y: 0), control1: CGPoint(x: 48.2, y: 10.8), control2: CGPoint(x: 37.4, y: 0))
        petal.addCurve(to: CGPoint(x: 0, y: 24.1), control1: CGPoint(x: 10.8, y: 0), control2: CGPoint(x: 0, y: 10.8))
        petal.addCurve(to: CGPoint(x: 24.1, y: 48.2), control1: CGPoint(x: 0, y: 37.4), control2: CGPoint(x: 10.8, y: 48.2))
        petal.addLine(to: CGPoint(x: 40.4, y: 48.2)); petal.addLine(to: CGPoint(x: 40.4, y: 39.4))
        petal.addLine(to: CGPoint(x: 48.2, y: 39.4)); petal.closeSubpath()
        var flower = Path()
        for mirror in [CGAffineTransform.identity, CGAffineTransform(a: -1, b: 0, c: 0, d: 1, tx: 100, ty: 0),
                       CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: 100),
                       CGAffineTransform(a: -1, b: 0, c: 0, d: -1, tx: 100, ty: 100)] {
            flower.addPath(petal.applying(mirror))
        }
        return flower.applying(CGAffineTransform(scaleX: rect.width / 100, y: rect.height / 100)
            .concatenating(CGAffineTransform(translationX: rect.minX, y: rect.minY)))
    }
}
