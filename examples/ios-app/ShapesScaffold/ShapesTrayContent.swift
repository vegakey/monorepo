import SwiftUI

struct ShapesTrayContent<Content: View>: View {
    let maxHeight: CGFloat
    var sizing: ShapesTraySizing = .content
    // Asset previews measure into their opening spring instead of snapping to
    // the first measured height. Currency previews use the same behavior.
    var animatesInitialHeight = false
    var defaultScrollAnchor: UnitPoint? = nil
    @ViewBuilder let content: Content
    @State private var contentHeight: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.displayScale) private var displayScale

    private var viewportHeight: CGFloat {
        sizing == .viewport ? max(1, maxHeight) : min(max(1, contentHeight), max(1, maxHeight))
    }

    var body: some View {
        // Keep the scroll view mounted through preview-to-fullscreen expansion,
        // just like the asset page's optional-height scroll viewport.
        scrollContent
            .frame(height: sizing == .fullscreen ? nil : viewportHeight)
            .frame(maxHeight: sizing == .fullscreen ? .infinity : nil)
            // ScrollView clips its bounded viewport itself. An additional clip
            // here cuts off its fullscreen bottom safe-area extension.
            .opacity(animatesInitialHeight || sizing != .content || contentHeight > 0 ? 1 : 0)
    }

    private var scrollContent: some View {
        ScrollView(.vertical) {
            // Keep one structural identity through expansion. Conditional
            // branches remount the content and restart its artwork/data tasks.
            // Only compact trays measure unconstrained content; fullscreen lazy
            // stacks retain their bounded viewport and virtualization.
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: sizing == .content)
                .onGeometryChange(for: CGFloat.self) { geometry in
                    guard sizing == .content else { return 0 }
                    let scale = max(1, displayScale)
                    return (geometry.size.height * scale).rounded() / scale
                } action: { updateHeight($0) }
        }
        .scrollIndicators(.hidden)
        .defaultScrollAnchor(defaultScrollAnchor)
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
    }

    private func updateHeight(_ measured: CGFloat) {
        let scale = max(1, displayScale)
        let height = (measured * scale).rounded() / scale
        guard height > 0, abs(height - contentHeight) >= 1 / scale else { return }
        if animatesInitialHeight {
            // Inherit the overlay's exact asset presentation/expansion spring.
            contentHeight = height
            return
        }
        let oldViewport = viewportHeight
        let newViewport = min(height, max(1, maxHeight))
        if contentHeight == 0 || oldViewport == newViewport {
            var transaction = SwiftUI.Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { contentHeight = height }
        } else {
            withAnimation(ShapesTrayMotion.animation(reduceMotion: reduceMotion)) {
                contentHeight = height
            }
        }
    }
}

