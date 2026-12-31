import SwiftUI

/// Shared copy confirmation: drawn checkmark, accent burst, and spring settle.
struct ShapesCopyFeedback: View {
    let copied: Bool
    let activation: Int
    var size: CGFloat = 24
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            ShapesActionIcon(kind: .copy)
                .stroke(style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
                .opacity(copied ? 0 : 1)
                .animation(.easeOut(duration: 0.08), value: copied)
            ShapesActionIcon(kind: .check)
                .trim(from: 0, to: reduceMotion || copied ? 1 : 0)
                .stroke(style: StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                .opacity(copied ? 1 : 0)
        }
        .frame(width: 24, height: 24)
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.18), value: copied)
        .phaseAnimator(CopyPhase.allCases, trigger: activation) { content, phase in
            content
                .scaleEffect(!reduceMotion && phase == .splash ? 1.2 : 1)
                .overlay {
                    ZStack {
                        Circle()
                            .strokeBorder(lineWidth: 1.2)
                            .frame(width: 28, height: 28)
                            .scaleEffect(phase.ringScale)
                        ForEach(0..<6) { ray in
                            Capsule()
                                .frame(width: 2, height: 4)
                                .offset(y: -phase.radius)
                                .rotationEffect(.degrees(Double(ray) * 60 + 30))
                        }
                    }
                    .foregroundStyle(ShapesTheme.accent)
                    .opacity(!reduceMotion && phase == .splash ? 0.85 : 0)
                    .allowsHitTesting(false)
                }
        } animation: { phase in
            guard !reduceMotion else { return nil }
            switch phase {
            case .rest: return nil
            case .splash: return .timingCurve(0.23, 1, 0.32, 1, duration: 0.1)
            case .settle: return .spring(duration: 0.2, bounce: 0.22)
            }
        }
        .scaleEffect(size / 24)
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private enum CopyPhase: CaseIterable {
        case rest, splash, settle
        var radius: CGFloat { self == .rest ? 12 : self == .splash ? 19 : 24 }
        var ringScale: CGFloat { self == .rest ? 0.9 : self == .splash ? 1.15 : 1.5 }
    }
}
