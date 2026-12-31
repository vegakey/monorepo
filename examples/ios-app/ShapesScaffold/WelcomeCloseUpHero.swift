import SwiftUI

/// A static glass artwork keeps first launch responsive without on-device rendering.
struct WelcomeCloseUpHero: View {
    static let background = OnboardingStyle.background
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                Text("Shape your future.")
                    .font(ShapesTypography.font(.largeTitle, weight: .bold))
                    .foregroundStyle(.white)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(24)
            } else {
                // Display the offline render with the cross separated from the sphere.
                Image("WelcomeGlassFinished")
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity)
                    .background(Self.background)
                    .overlay(alignment: .top) {
                        LinearGradient(colors: [Self.background, .clear], startPoint: .top, endPoint: .bottom)
                            .frame(height: 20)
                            .allowsHitTesting(false)
                    }
                    .overlay(alignment: .bottom) {
                        LinearGradient(colors: [.clear, Self.background], startPoint: .top, endPoint: .bottom)
                            .frame(height: 28)
                            .allowsHitTesting(false)
                    }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Shape your future")
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("onboarding-welcome-headline")
    }
}

struct WelcomeBrandMark: View {
    var body: some View {
        HStack(spacing: 2) {
            WelcomeBrandGlyph(shape: .square)
            WelcomeBrandGlyph(shape: .cross)
            WelcomeBrandGlyph(shape: .triangle)
            WelcomeBrandGlyph(shape: .circle)
        }
        .foregroundStyle(.white)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Shapes")
    }
}

private struct WelcomeBrandGlyph: View {
    let shape: ThreadShape

    var body: some View {
        let path = shape.path(fittingHeight: 14)
        path.frame(width: path.boundingRect.width, height: 14)
    }
}
