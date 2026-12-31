import SwiftUI
import UIKit
import Observation

struct ShapesDynamicTray<Content: View>: View {
    @GestureState private var isDragging = false
    @State private var drag = ShapesTrayDragState()
    @State private var surfaceHeight: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let title: String
    var titleIdentifier: String? = nil
    let isExpanded: Bool
    var opaqueBackground = false
    var opaqueBackgroundColor = ShapesTheme.elevated
    var clearGlass = false
    var glassTint: Color? = nil
    var surfaceOverlay: AnyView? = nil
    var showsHeader = true
    var headerOverlaysContent = false
    // A child fullscreen tray may cover this header without changing its layout.
    var headerIsCovered = false
    // Compact children leave the header visible but own interaction until closed.
    var headerIsInteractive = true
    var fullScreenHeight: CGFloat? = nil
    var fullScreenGlass = false
    // Side drawers let their presenter animate removal, matching insertion.
    var dismissalUsesPresentationTransition = false
    var safeAreaInsets = EdgeInsets()
    var contentPadding: CGFloat = ShapesTraySpacing.horizontal
    var headerSpacing: CGFloat = 12
    var expandedHeaderTop: CGFloat = ShapesTraySpacing.headerTop
    var expandedHeaderGap: CGFloat = ShapesTraySpacing.headerGap
    var bottomContentInset: CGFloat? = nil
    var leadingContent: AnyView? = nil
    var trailingAction: AnyView? = nil
    var closeOnLeading = false
    var centersTitle = false
    var titleForegroundColor = ShapesTheme.text
    var closeIdentifier = "money-tray-close"
    var closeLabel = "Close tray"
    var onDismissStart: () -> Void = {}
    var onExpand: (() -> Void)? = nil
    let dismiss: () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        trayLayout
        .frame(height: fullScreenHeight, alignment: .top)
        .foregroundStyle(ShapesTheme.text)
        .modifier(ShapesTrayGlass(isFullScreen: fullScreenHeight != nil, fullScreenGlass: fullScreenGlass,
                                 opaqueBackground: opaqueBackground, opaqueBackgroundColor: opaqueBackgroundColor,
                                 clearGlass: clearGlass, glassTint: glassTint, surfaceOverlay: surfaceOverlay))
        .clipShape(RoundedRectangle(cornerRadius: fullScreenHeight == nil ? 32 : 0, style: .continuous))
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { surfaceHeight = $0 }
        .modifier(ShapesTrayDragOffset(drag: drag, reduceMotion: reduceMotion,
                                      fadeDistance: fullScreenHeight == nil ? 120 : nil))
        .simultaneousGesture(
            DragGesture(minimumDistance: 24, coordinateSpace: .global)
                .onEnded { value in
                    // A vertical lift expands the existing surface. Horizontal
                    // chart scrubbing and short accidental drags keep their work.
                    guard onExpand != nil, fullScreenHeight == nil,
                          !headerIsCovered, !drag.isDismissing,
                          value.translation.height < -24,
                          -value.translation.height > abs(value.translation.width) * 1.25,
                          value.translation.height < -60 || value.predictedEndTranslation.height < -140 else { return }
                    ShapesHaptics.play(.selection)
                    withAnimation(ShapesTrayMotion.animation(reduceMotion: reduceMotion)) {
                        onExpand?()
                    }
                },
            including: onExpand == nil || fullScreenHeight != nil || headerIsCovered ? .subviews : .all
        )
        .onChange(of: isDragging) { _, dragging in
            // A cancelled gesture has no onEnded callback. Its persistent offset
            // still returns from the last displayed position without a reset jump.
            if !dragging && !drag.isDismissing { restorePosition() }
        }
        .accessibilityAction(.escape) {
            ShapesHaptics.play()
            closeTray()
        }
    }

    @ViewBuilder private var trayLayout: some View {
        if headerOverlaysContent {
            content
                .overlay(alignment: .top) {
                    if isExpanded && showsHeader {
                        trayHeader
                            .padding(.horizontal, contentPadding)
                            .padding(.top, expandedHeaderTop + safeAreaInsets.top)
                    }
                }
        } else {
            VStack(alignment: .leading, spacing: isExpanded && showsHeader ? expandedHeaderGap : headerSpacing) {
                if isExpanded && showsHeader { trayHeader }
                content
            }
            .padding(.horizontal, contentPadding)
            .padding(.top, (isExpanded && showsHeader ? expandedHeaderTop : contentPadding) + safeAreaInsets.top)
            .padding(.bottom, bottomContentInset ?? (contentPadding + safeAreaInsets.bottom))
        }
    }

    private var trayHeader: some View {
        HStack(alignment: .center, spacing: ShapesTraySpacing.headerGap) {
            if closeOnLeading { closeControl }
            if let leadingContent {
                leadingContent
            } else if !title.isEmpty && !centersTitle {
                titleLabel
            }
            Spacer()
            if let trailingAction { trailingAction }
            if !closeOnLeading { closeControl }
        }
        .overlay {
            if centersTitle && !title.isEmpty {
                titleLabel
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 52)
                    .frame(maxWidth: .infinity)
                    .allowsHitTesting(false)
            }
        }
        // Native scroll content must not compress the fixed tray header.
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("\(closeIdentifier)-header")
        .zIndex(1)
        .contentShape(Rectangle())
        // The header moves with the surface; measure the finger in a
        // stationary coordinate space and never spring toward each sample.
        .gesture(DragGesture(minimumDistance: 12, coordinateSpace: .global)
            .updating($isDragging) { _, state, transaction in
                transaction.disablesAnimations = true
                state = true
            }
            .onChanged { value in
                guard !drag.isDismissing else { return }
                var transaction = SwiftUI.Transaction(animation: nil)
                transaction.disablesAnimations = true
                withTransaction(transaction) {
                    drag.offset = max(0, value.translation.height)
                }
            }
            .onEnded { value in
                if value.translation.height > 60 || value.predictedEndTranslation.height > 140 {
                    ShapesHaptics.play()
                    dismissTray(velocity: value.velocity.height)
                } else {
                    restorePosition()
                }
            }, including: dismissalUsesPresentationTransition ? .subviews : .all)
        .transition(.opacity)
        .opacity(headerIsCovered ? 0 : 1)
        .accessibilityHidden(headerIsCovered || !headerIsInteractive)
        .allowsHitTesting(!headerIsCovered && headerIsInteractive)
    }

    private var titleLabel: some View {
        Text(title).font(ShapesTypography.font(.title3, weight: .semibold))
            .foregroundStyle(titleForegroundColor)
            .shadow(color: headerOverlaysContent ? .black.opacity(0.65) : .clear, radius: 4, y: 1)
            .contentTransition(.opacity)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(titleIdentifier ?? "\(closeIdentifier)-title")
    }

    @ViewBuilder private var closeControl: some View {
        if headerIsCovered {
            // Preserve the header's geometry without leaving an accessibility
            // action that can dismiss the page beneath a nested tray.
            Color.clear
                .frame(width: ShapesTraySpacing.headerHeight, height: ShapesTraySpacing.headerHeight)
                .accessibilityHidden(true)
        } else if headerIsInteractive {
            Button(action: closeTray) { closeArtwork }
            .buttonStyle(.plain)
            .frame(width: ShapesTraySpacing.headerHeight, height: ShapesTraySpacing.headerHeight)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(closeLabel)
            .accessibilityIdentifier(closeIdentifier)
        } else {
            // Keep the visible parent header without exposing a second dismiss
            // action while its compact child owns interaction.
            closeArtwork.accessibilityHidden(true)
        }
    }

    private var closeArtwork: some View {
        Image(systemName: "xmark")
            .font(ShapesTypography.font(.body, weight: .semibold))
            .foregroundStyle(ShapesTheme.text)
            .frame(width: ShapesTraySpacing.headerHeight, height: ShapesTraySpacing.headerHeight)
            .shapesGlassSurface(in: Circle(), tint: headerOverlaysContent ? .black.opacity(0.25) : nil)
    }

    private func restorePosition() {
        guard !drag.isDismissing else { return }
        withAnimation(ShapesTrayMotion.animation(reduceMotion: reduceMotion)) {
            drag.offset = 0
        }
    }

    private func closeTray() {
        guard !headerIsCovered, headerIsInteractive, !drag.hasDismissed else { return }
        ShapesTrayMotion.dismissImmediately {
            if !drag.isDismissing { onDismissStart() }
            drag.isDismissing = true
            drag.hasDismissed = true
            dismiss()
        }
    }

    private func dismissTray(velocity: CGFloat) {
        guard !drag.isDismissing else { return }
        onDismissStart()
        guard !dismissalUsesPresentationTransition, !reduceMotion else {
            dismiss()
            return
        }
        drag.isDismissing = true
        // Preview surfaces sit above floating navigation. Travelling by the
        // presentation viewport also clears that gap without layout changes.
        let destination = (fullScreenHeight ?? surfaceHeight) + 32
        let remaining = max(1, destination - drag.offset)
        let animation = ShapesTrayMotion.dismissalAnimation(
            reduceMotion: reduceMotion,
            initialVelocity: Double(min(12, max(0, velocity) / remaining)))
        // Keep the surface mounted for the whole slide. Only remove
        // the presentation when the surface has finished moving below the screen.
        withAnimation(animation, completionCriteria: .logicallyComplete) {
            drag.offset = destination
        } completion: {
            // X may have removed the presentation while its drag was settling.
            guard !drag.hasDismissed else { return }
            drag.hasDismissed = true
            // The surface is already offscreen. Remove it without starting a
            // second conditional-removal transition in its presenting view.
            var transaction = SwiftUI.Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { dismiss() }
        }
    }
}

// Gesture samples invalidate only the final transform, not the header, glass,
// chart, scroll measurements or the content's view tree on every touch event.
@Observable
@MainActor
final class ShapesTrayDragState {
    var offset: CGFloat = 0
    var isDismissing = false
    var hasDismissed = false
}

struct ShapesTrayDragOffset: ViewModifier {
    let drag: ShapesTrayDragState
    let reduceMotion: Bool
    var fadeDistance: CGFloat? = nil

    func body(content: Content) -> some View {
        let visibility = fadeDistance.map { max(0, 1 - drag.offset / $0) } ?? 1
        content
            .offset(y: reduceMotion ? 0 : drag.offset)
            // Fade the whole compact surface before much of it reaches the nav.
            // Keep this alongside the transform so touch samples stay isolated.
            .opacity(reduceMotion ? 1 : visibility * visibility)
    }
}

struct ShapesTrayGlass: ViewModifier {
    var isFullScreen = false
    var fullScreenGlass = false
    var opaqueBackground = false
    var opaqueBackgroundColor = ShapesTheme.elevated
    var clearGlass = false
    var glassTint: Color? = nil
    var surfaceOverlay: AnyView? = nil
    var showsRim = true
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        // Keep the content identity stable while swapping only the surface treatment.
        // Full-screen glass draws a visible rim along the display edges.
        content.background {
            let shape = RoundedRectangle(cornerRadius: isFullScreen ? 0 : 32, style: .continuous)
            ZStack {
                Group {
                    if opaqueBackground {
                        opaqueBackgroundColor.clipShape(shape)
                    } else if isFullScreen && !fullScreenGlass {
                        ShapesTheme.background
                    } else if reduceTransparency {
                        (clearGlass && glassTint == nil ? Color.blue : ShapesTheme.elevated)
                            .clipShape(shape)
                            .overlay(shape.fill(glassTint ?? .clear))
                    } else if !showsRim {
                        // Scroll-edge fades meet the chat composer without a glass
                        // highlight or stroked border forming a horizontal seam.
                        shape.fill(.regularMaterial)
                            .overlay(shape.fill(glassTint ?? .clear))
                    } else {
                        shape.fill(clearGlass ? .ultraThinMaterial : .regularMaterial)
                            .environment(\.colorScheme, clearGlass ? .light : colorScheme)
                            .overlay(shape.fill((glassTint ?? .clear).opacity(0.85)))
                            .overlay(shape.strokeBorder(.white.opacity(0.15), lineWidth: 0.5))
                    }
                }
                if let surfaceOverlay {
                    surfaceOverlay
                        .clipShape(shape)
                        .allowsHitTesting(false)
                }
            }
        }
    }
}

