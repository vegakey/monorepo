import SwiftUI
import UIKit

enum ShapesTheme {
    static let background = color(0x060606)
    static let elevated = color(0x111113)
    static let text = color(0xE8E8EA)
    static let secondary = color(0xA9A9AE)
    static let accent = color(0x2563EB)
    static let success = color(0x34D399)

    private static func color(_ hex: UInt32) -> Color {
        Color(uiColor: UIColor(red: CGFloat((hex >> 16) & 255) / 255,
                           green: CGFloat((hex >> 8) & 255) / 255,
                           blue: CGFloat(hex & 255) / 255, alpha: 1))
    }
}

/// iOS 18 material treatment with an opaque accessibility fallback.
struct ShapesGlassSurface<S: Shape>: ViewModifier {
    let shape: S
    var tint: Color?
    var interactive: Bool
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        content.background {
            if reduceTransparency {
                shape.fill(ShapesTheme.elevated).overlay(shape.fill(tint ?? .clear))
            } else {
                shape.fill(.thinMaterial)
                    .overlay(shape.fill((tint ?? .clear).opacity(0.85)))
            }
        }
    }
}
extension View {
    func shapesGlassControl() -> some View { shapesGlassSurface(in: Capsule()) }
    func shapesGlassSurface(in shape: some Shape, tint: Color? = nil, interactive: Bool = true) -> some View {
        modifier(ShapesGlassSurface(shape: shape, tint: tint, interactive: interactive))
    }
}
struct ShapesGlassGroup<Content: View>: View {
    var spacing: CGFloat = 16
    @ViewBuilder let content: Content
    var body: some View { content }
}
enum ShapesTrayMotion {
    // Previews and expansion retain their spring. Fullscreen entry and exit use
    // shorter motion so an offscreen surface cannot hold up the next action.
    private static let response = 0.36
    private static let dampingFraction = 0.62

    static func animation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeInOut(duration: 0.12) : .spring(response: response, dampingFraction: dampingFraction)
    }

    // A fullscreen surface can shrink by hundreds of points. The presentation
    // spring's overshoot would make its viewport shorter than its own composer.
    // Keep resize motion fast and interruptible without compressing the content.
    static func resizeAnimation(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .timingCurve(0.32, 0.72, 0, 1, duration: 0.28)
    }

    static func chatResizeAnimation(reduceMotion: Bool) -> Animation? {
        resizeAnimation(reduceMotion: reduceMotion)
    }

    static func operationFeedbackAnimation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.12) : .timingCurve(0.23, 1, 0.32, 1, duration: 0.24)
    }

    static func operationFeedbackTransition(reduceMotion: Bool) -> AnyTransition {
        .asymmetric(insertion: reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity),
                    removal: .identity)
    }

    static func operationFeedbackEntranceAnimation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.12) : .spring(duration: 0.5, bounce: 0.3)
    }

    static func dismissalAnimation(reduceMotion: Bool, initialVelocity: Double = 0) -> Animation {
        if reduceMotion { return .easeOut(duration: 0.1) }
        guard initialVelocity != 0 else {
            return .timingCurve(0.32, 0.72, 0, 1, duration: 0.2)
        }
        // Preserve a flick's velocity without waiting through an offscreen spring tail.
        let frequency = 2 * Double.pi / 0.24
        return .interpolatingSpring(stiffness: frequency * frequency,
                                    damping: 2 * 0.9 * frequency,
                                    initialVelocity: initialVelocity)
            .logicallyComplete(after: 0.24)
    }

    static func presentationAnimation(isPresented: Bool, reduceMotion: Bool) -> Animation {
        isPresented ? animation(reduceMotion: reduceMotion) : dismissalAnimation(reduceMotion: reduceMotion)
    }

    static func dismissImmediately(_ dismiss: () -> Void) {
        var transaction = SwiftUI.Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction, dismiss)
    }

    static func compactTransition(reduceMotion: Bool) -> AnyTransition {
        .asymmetric(insertion: transition(reduceMotion: reduceMotion), removal: .identity)
    }

    static func fullscreenEntranceAnimation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.1) : .timingCurve(0.32, 0.72, 0, 1, duration: 0.24)
    }

    static func fullscreenTransition(reduceMotion: Bool) -> AnyTransition {
        .asymmetric(insertion: (reduceMotion ? AnyTransition.opacity : .move(edge: .bottom))
            .animation(fullscreenEntranceAnimation(reduceMotion: reduceMotion)), removal: .identity)
    }

    static func settingsTransition(reduceMotion: Bool) -> AnyTransition {
        // Settings enters from the bottom, like the other fullscreen trays.
        // Closing stays immediate, like the other fullscreen trays.
        .asymmetric(insertion: reduceMotion ? .opacity : .move(edge: .bottom), removal: .identity)
    }

    static func transition(reduceMotion: Bool) -> AnyTransition {
        guard !reduceMotion else { return .opacity.animation(.easeInOut(duration: 0.12)) }
        // Enough travel to read the spring's overshoot, anchored to the navbar.
        // The old 14-point fade made even an underdamped spring look motionless.
        return .offset(y: 72)
            .combined(with: .scale(scale: 0.94, anchor: .bottom))
            .combined(with: .opacity)
            .animation(animation(reduceMotion: false))
    }
}

/// Measure unconstrained content, then cap only the viewport. The surface stays
/// bottom-anchored while short pages shrink and long pages become scrollable.
enum ShapesTraySizing { case content, viewport, fullscreen }

/// Match the native floating tab bar controls (including the separate Chat control).
enum ShapesControlSizing {
    static let actionHeight: CGFloat = 62
}

enum ShapesTraySpacing {
    static let horizontal: CGFloat = 16
    static let headerTop: CGFloat = 16
    static let headerHeight: CGFloat = 44
    static let headerGap: CGFloat = 12
    static let headerArtwork: CGFloat = 36
    static let bottom: CGFloat = 12
}

@MainActor
enum ShapesHaptics {
    enum Kind { case tap, selection, confirm, error }
    private static let tap = UIImpactFeedbackGenerator(style: .soft)
    private static let selection = UISelectionFeedbackGenerator()
    private static let confirm = UIImpactFeedbackGenerator(style: .light)
    private static let notification = UINotificationFeedbackGenerator()

    static func prepare() {
        tap.prepare()
        selection.prepare()
        confirm.prepare()
        notification.prepare()
    }

    static func play(_ kind: Kind = .tap) {
        switch kind {
        case .tap: tap.impactOccurred(intensity: 0.55); tap.prepare()
        case .selection: selection.selectionChanged(); selection.prepare()
        case .confirm: confirm.impactOccurred(intensity: 0.8); confirm.prepare()
        case .error: notification.notificationOccurred(.error); notification.prepare()
        }
    }
}

