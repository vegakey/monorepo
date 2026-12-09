import SwiftUI

/// Adapted from ShapesTrayContent in Shapes' Theme.swift. Measure the natural
/// content, cap only the scroll viewport, and resize upward from the bottom.
/// PreferenceKey measures content independently of the scroll viewport.
struct VegaTrayContent<Content: View>: View {
    var maximumHeight: CGFloat?
    var style: VegaAccountTrayStyle
    var routeID: String = ""
    @ViewBuilder var content: Content
    @State private var contentHeight: CGFloat = 0
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var viewport: CGFloat? {
        guard let maximumHeight else { return nil }
        return style == .fullscreen ? max(1, maximumHeight) : min(max(1, contentHeight), max(1, maximumHeight))
    }
    var body: some View {
        ScrollViewReader { proxy in
        ScrollView(.vertical) {
            content
                .id("vega-route-top")
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .background {
                    GeometryReader { geometry in
                        Color.clear.preference(key: VegaTrayHeightKey.self, value: geometry.size.height)
                    }
                }
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .frame(height: viewport, alignment: .bottom)
        .frame(maxHeight: maximumHeight == nil ? .infinity : nil, alignment: .bottom)
        .clipped()
        .onPreferenceChange(VegaTrayHeightKey.self) { measured in
            let scale = max(1, displayScale)
            let height = (measured * scale).rounded() / scale
            guard height > 0, abs(height - contentHeight) >= 1 / scale else { return }
            if contentHeight == 0 {
                VegaTrayMotion.dismissImmediately { contentHeight = height }
            } else {
                withAnimation(VegaTrayMotion.animation(reduceMotion: reduceMotion)) { contentHeight = height }
            }
        }
        .onChange(of: routeID) { _, _ in
            // Reset navigation to the new page's heading without recreating
            // the scroll view or the mounted screen-family draft state.
            VegaTrayMotion.dismissImmediately { proxy.scrollTo("vega-route-top", anchor: .top) }
        }
        }
    }
}
private struct VegaTrayHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}
