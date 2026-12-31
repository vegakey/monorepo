import SwiftUI

enum OnboardingStyle {
    static let background = ShapesTheme.elevated
    static let text = ShapesTheme.text
    static let surface = ShapesTheme.elevated
    static let secondary = ShapesTheme.secondary
    static let placeholder = ShapesTheme.secondary
}

/// Page content shares one motion; the app surface and navigation chrome stay put.
enum OnboardingMotion {
    static func animation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.12) : .timingCurve(0.16, 1, 0.3, 1, duration: 0.28)
    }

    static func transition(forward: Bool, direction: LayoutDirection, reduceMotion: Bool) -> AnyTransition {
        guard !reduceMotion else { return .opacity }
        let sign: CGFloat = (forward ? 1 : -1) * (direction == .leftToRight ? 1 : -1)
        return .asymmetric(
            insertion: .offset(x: 32 * sign).combined(with: .opacity),
            removal: .offset(x: -24 * sign).combined(with: .opacity)
        )
    }
}

struct OnboardingBackButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "chevron.left")
                .font(ShapesTypography.font(.body, weight: .semibold))
                .foregroundStyle(OnboardingStyle.text)
                .frame(width: 44, height: 44)
                .contentShape(Circle())
        }
        .buttonStyle(OnboardingGlassButtonStyle())
        .accessibilityLabel("Back")
    }
}

struct OnboardingGlassButtonStyle: ButtonStyle {
    var prominent = false
    var cornerRadius: CGFloat? = nil

    @ViewBuilder func makeBody(configuration: Configuration) -> some View {
        if let cornerRadius {
            configuration.label
                .shapesGlassSurface(in: RoundedRectangle(cornerRadius: cornerRadius),
                                    tint: prominent ? .white.opacity(0.92) : nil)
                .modifier(OnboardingPressFeedback(isPressed: configuration.isPressed))
        } else {
            configuration.label
                .shapesGlassSurface(in: Capsule(), tint: prominent ? .white.opacity(0.92) : nil)
                .modifier(OnboardingPressFeedback(isPressed: configuration.isPressed))
        }
    }
}

/// Keep the primary action opaque and secondary sign-in actions glass.
struct OnboardingSignInButtonStyle: ButtonStyle {
    let prominent: Bool

    @ViewBuilder func makeBody(configuration: Configuration) -> some View {
        if prominent {
            configuration.label
                .background(.white, in: Capsule())
                .modifier(OnboardingPressFeedback(isPressed: configuration.isPressed))
        } else {
            configuration.label
                .shapesGlassSurface(in: Capsule())
                .modifier(OnboardingPressFeedback(isPressed: configuration.isPressed))
        }
    }
}

struct OnboardingPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.modifier(OnboardingPressFeedback(isPressed: configuration.isPressed))
    }
}

/// Setup actions use a solid surface so loading feedback never picks up the
/// app accent or artwork through a glass button.
struct OnboardingActionButtonStyle: ButtonStyle {
    var prominent = true

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(prominent ? Color.white : OnboardingStyle.surface, in: Capsule())
            .modifier(OnboardingPressFeedback(isPressed: configuration.isPressed))
    }
}

private struct OnboardingPressFeedback: ViewModifier {
    let isPressed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .scaleEffect(isPressed && !reduceMotion ? 0.97 : 1)
            .opacity(isPressed ? 0.85 : 1)
            .animation(reduceMotion ? nil : .timingCurve(0.23, 1, 0.32, 1, duration: 0.14),
                       value: isPressed)
    }
}

struct OnboardingGlassTextFieldStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .padding(14)
            .shapesGlassSurface(in: RoundedRectangle(cornerRadius: 16), interactive: false)
    }
}
