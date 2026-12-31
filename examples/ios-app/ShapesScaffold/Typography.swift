import SwiftUI
import UIKit

/// Use Apple's system SF Pro typography throughout SwiftUI and UIKit.
enum ShapesTypography {
    static func font(_ style: Font.TextStyle, weight: Font.Weight? = nil) -> Font {
        .system(style, design: .default, weight: weight)
    }

    /// Explicit sizes retain their existing layout behavior; scaled callers use @ScaledMetric.
    static func font(size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .default)
    }

    static func uiFont(size: CGFloat, weight: Font.Weight = .regular, tabular: Bool = false) -> UIFont {
        let uiWeight: UIFont.Weight
        switch weight {
        case .ultraLight: uiWeight = .ultraLight
        case .thin: uiWeight = .thin
        case .light: uiWeight = .light
        case .medium: uiWeight = .medium
        case .semibold: uiWeight = .semibold
        case .bold: uiWeight = .bold
        case .heavy: uiWeight = .heavy
        case .black: uiWeight = .black
        default: uiWeight = .regular
        }
        return tabular
            ? .monospacedDigitSystemFont(ofSize: size, weight: uiWeight)
            : .systemFont(ofSize: size, weight: uiWeight)
    }

    static func uiFont(_ style: Font.TextStyle, weight: Font.Weight? = nil) -> UIFont {
        let metrics = metrics(style)
        return UIFontMetrics(forTextStyle: metrics.uiStyle).scaledFont(
            for: uiFont(size: metrics.size, weight: weight ?? (style == .headline ? .semibold : .regular)))
    }

    static func configureNavigation() {
        let appearance = UINavigationBarAppearance()
        appearance.configureWithTransparentBackground()
        appearance.titleTextAttributes = [.font: uiFont(.headline)]
        appearance.largeTitleTextAttributes = [.font: uiFont(.largeTitle, weight: .bold)]
        UINavigationBar.appearance().standardAppearance = appearance
        UINavigationBar.appearance().scrollEdgeAppearance = appearance
        UINavigationBar.appearance().compactAppearance = appearance
        UIBarButtonItem.appearance().setTitleTextAttributes([.font: uiFont(.body)], for: .normal)
    }

    private static func metrics(_ style: Font.TextStyle) -> (size: CGFloat, uiStyle: UIFont.TextStyle) {
        switch style {
        case .largeTitle: return (34, .largeTitle)
        case .title: return (28, .title1)
        case .title2: return (22, .title2)
        case .title3: return (20, .title3)
        case .headline: return (17, .headline)
        case .subheadline: return (15, .subheadline)
        case .callout: return (16, .callout)
        case .footnote: return (13, .footnote)
        case .caption: return (12, .caption1)
        case .caption2: return (11, .caption2)
        default: return (17, .body)
        }
    }
}
