import SwiftUI

/// Motion extracted from Shapes' native design system, not a second modal stack.
/// Provenance: shapes-monorepo/apps/ios/Shapes/DesignSystem/Foundations/Theme.swift,
/// `ShapesTrayMotion`, `ShapesDynamicTray`, and `ShapesTrayContent` (2026-12-09).
/// Uses the SDK 17.4 material fallback; no iOS 26 glass symbols are required.
public enum VegaTrayMotion {
    public static func animation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeInOut(duration: 0.12) : .spring(response: 0.36, dampingFraction: 0.62)
    }
    public static func resizeAnimation(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .timingCurve(0.32, 0.72, 0, 1, duration: 0.28)
    }
    public static func fullscreenEntranceAnimation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.1) : .timingCurve(0.32, 0.72, 0, 1, duration: 0.24)
    }
    /// The same short status change used by ShapesOperationFeedback notices.
    public static func operationFeedbackAnimation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.12) : .timingCurve(0.23, 1, 0.32, 1, duration: 0.24)
    }
    public static func dismissalAnimation(reduceMotion: Bool, initialVelocity: Double = 0) -> Animation {
        if reduceMotion { return .easeOut(duration: 0.1) }
        guard initialVelocity != 0 else { return .timingCurve(0.32, 0.72, 0, 1, duration: 0.2) }
        let frequency = 2 * Double.pi / 0.24
        // iOS 16 has no logicallyComplete(after:). The completion observer waits
        // for this spring's actual final value instead of guessing a delay.
        return .interpolatingSpring(stiffness: frequency * frequency,
                                    damping: 2 * 0.9 * frequency,
                                    initialVelocity: initialVelocity)
    }
    public static func dismissImmediately(_ dismiss: () -> Void) {
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction, dismiss)
    }
}

/// Each exit has exactly one owner. Delayed animation callbacks carry a ticket
/// so a removed/replaced presentation cannot remove its successor.
struct VegaTrayLifetime: Equatable {
    enum Phase: Equatable { case hidden, visible, dismissing }
    private(set) var phase: Phase = .hidden
    private(set) var generation = 0
    mutating func present() {
        guard phase == .hidden else { return }
        generation += 1; phase = .visible
    }
    mutating func beginDismissal() -> Int? {
        guard phase == .visible else { return nil }
        phase = .dismissing
        return generation
    }
    mutating func finishDismissal(_ ticket: Int) -> Bool {
        guard phase == .dismissing, generation == ticket else { return false }
        phase = .hidden
        return true
    }
    mutating func invalidate() { generation += 1; phase = .hidden }
}

/// SwiftUI 4 equivalent of an animation completion. Observes the presentation
/// value, including interrupted animations, rather than scheduling a timer.
struct VegaTrayAnimationCompletion: AnimatableModifier {
    let target: CGFloat
    let completion: @MainActor @Sendable () -> Void
    var animatableData: CGFloat {
        didSet {
            if animatableData == target {
                // Never mutate SwiftUI state during its render pass.
                DispatchQueue.main.async(execute: completion)
            }
        }
    }
    init(value: CGFloat, completion: @escaping @MainActor @Sendable () -> Void) {
        target = value; animatableData = value; self.completion = completion
    }
    func body(content: Content) -> some View { content }
}
