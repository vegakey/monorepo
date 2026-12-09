import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Compact content measures its natural height; fullscreen content fills the
/// viewport. Both keep their scroll view and draft state through resizing.
public enum VegaAccountTrayStyle: Equatable, Sendable { case compact, fullscreen }

private struct VegaTrayHeaderCoveredKey: EnvironmentKey { static let defaultValue = false }
private struct VegaTrayContentCoveredKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    var vegaAccountTrayContentCovered: Bool {
        get { self[VegaTrayContentCoveredKey.self] }
        set { self[VegaTrayContentCoveredKey.self] = newValue }
    }
    /// A fullscreen child covers the header. A compact child leaves it visible.
    public var vegaAccountTrayHeaderCovered: Bool {
        get { self[VegaTrayHeaderCoveredKey.self] }
        set { self[VegaTrayHeaderCoveredKey.self] = newValue }
    }
}

/// Native account overlay. Keep this view mounted when the binding becomes
/// false: it removes its surface and calls `onDismiss` after the exit finishes.
/// Use one presenter per presentation. A nested tray owns only its own binding.
/// Prefer `vegaAccountTray` on a parent view to also block covered interaction.
@MainActor public struct VegaAccountTray: View {
    @Binding private var isPresented: Bool
    private let presenter: VegaAccountPresenter?
    private let host: (any VegaAccountModalHost)?
    private let configuration: VegaAccountModalConfiguration
    private let onFailure: ((VegaModalError) -> Void)?
    private let style: VegaAccountTrayStyle
    private let isNested: Bool
    private let onDismiss: () -> Void

    public init(isPresented: Binding<Bool>, presenter: VegaAccountPresenter,
                style: VegaAccountTrayStyle = .compact, isNested: Bool = false,
                onDismiss: @escaping () -> Void = {}) {
        _isPresented = isPresented; self.presenter = presenter; host = nil
        configuration = presenter.configuration; onFailure = nil
        self.style = style; self.isNested = isNested; self.onDismiss = onDismiss
    }
    public init(isPresented: Binding<Bool>, host: any VegaAccountModalHost,
                configuration: VegaAccountModalConfiguration = .init(),
                style: VegaAccountTrayStyle = .compact, isNested: Bool = false,
                onFailure: ((VegaModalError) -> Void)? = nil,
                onDismiss: @escaping () -> Void = {}) {
        _isPresented = isPresented; presenter = nil; self.host = host
        self.configuration = configuration; self.onFailure = onFailure
        self.style = style; self.isNested = isNested; self.onDismiss = onDismiss
    }
    public var body: some View {
        if let presenter {
            VegaPresentedAccountTray(isPresented: $isPresented, presenter: presenter, style: style,
                                     isNested: isNested, onDismiss: onDismiss)
                .id(ObjectIdentifier(presenter))
        } else if let host {
            VegaOwnedAccountTray(isPresented: $isPresented, host: host, configuration: configuration,
                                 style: style, isNested: isNested, onFailure: onFailure, onDismiss: onDismiss)
                .id(ObjectIdentifier(host))
        }
    }
}

@MainActor private struct VegaOwnedAccountTray: View {
    @Binding var isPresented: Bool
    @StateObject private var presenter: VegaAccountPresenter
    let configuration: VegaAccountModalConfiguration
    let style: VegaAccountTrayStyle
    let isNested: Bool
    let onFailure: ((VegaModalError) -> Void)?
    let onDismiss: () -> Void
    init(isPresented: Binding<Bool>, host: any VegaAccountModalHost,
         configuration: VegaAccountModalConfiguration, style: VegaAccountTrayStyle,
         isNested: Bool, onFailure: ((VegaModalError) -> Void)?, onDismiss: @escaping () -> Void) {
        _isPresented = isPresented
        _presenter = StateObject(wrappedValue: VegaAccountPresenter(host: host, configuration: configuration))
        self.configuration = configuration; self.style = style; self.isNested = isNested
        self.onFailure = onFailure; self.onDismiss = onDismiss
    }
    var body: some View {
        VegaPresentedAccountTray(isPresented: $isPresented, presenter: presenter, style: style,
                                 isNested: isNested, onDismiss: onDismiss)
            .onAppear { presenter.onFailure = onFailure }
            .onChange(of: configuration) { _, newValue in presenter.refresh(configuration: newValue) }
    }
}

private struct VegaTrayActiveKey: PreferenceKey {
    static let defaultValue: VegaAccountTrayStyle? = nil
    static func reduce(value: inout VegaAccountTrayStyle?, nextValue: () -> VegaAccountTrayStyle?) {
        guard let next = nextValue() else { return }
        if value == nil || next == .fullscreen { value = next }
    }
}

@MainActor private struct VegaPresentedAccountTray: View {
    @Binding var isPresented: Bool
    @ObservedObject var presenter: VegaAccountPresenter
    let style: VegaAccountTrayStyle
    let isNested: Bool
    let onDismiss: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.vegaAccountTrayHeaderCovered) private var headerCovered
    @GestureState private var isDragging = false
    @State private var lifetime = VegaTrayLifetime()
    @State private var progress: CGFloat = 0
    @State private var dragOffset: CGFloat = 0
    @State private var travelDistance: CGFloat = 72
    @State private var viewportHeight: CGFloat = 0
    @State private var dismissalTicket: Int?
    @State private var keyboardFrame = CGRect.null
    @State private var expanded = false
    private var effectiveStyle: VegaAccountTrayStyle { expanded ? .fullscreen : style }

    var body: some View {
        GeometryReader { geometry in
            let safe = geometry.safeAreaInsets
            let fullHeight = geometry.size.height + safe.top + safe.bottom
            let frame = geometry.frame(in: .global)
            let keyboardOverlap = keyboardFrame.isNull ? 0 : max(0, frame.maxY + safe.bottom - keyboardFrame.minY)
            let bottom = max(safe.bottom, keyboardOverlap)
            let isFullscreen = effectiveStyle == .fullscreen
            let dragVisibility = max(0, 1 - dragOffset / 120)
            let headerHeight: CGFloat = 44 + 16 + 12
            let available = max(1, fullHeight - safe.top - bottom - headerHeight - (isFullscreen ? 12 : 44))
            ZStack(alignment: .bottom) {
                if lifetime.phase != .hidden {
                    // Compact children have no scrim. Hit testing on the parent
                    // is owned by the overlay modifier, preserving its colors.
                    VStack(spacing: 12) {
                        VegaAccountHeader(presenter: presenter, close: { dismiss(distance: fullHeight) })
                            .opacity(headerCovered ? 0 : 1)
                            .allowsHitTesting(!headerCovered && lifetime.phase == .visible)
                            .accessibilityHidden(headerCovered)
                            .gesture(headerDrag(distance: fullHeight))
                        VegaNativeContent(presenter: presenter, showsHeader: false,
                                          maximumHeight: available, trayStyle: effectiveStyle,
                                          onDismiss: { dismiss(distance: fullHeight) })
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 16 + (isFullscreen ? safe.top : 0))
                    .padding(.bottom, isFullscreen ? bottom + 12 : 16)
                    .frame(maxWidth: isFullscreen ? .infinity : 520)
                    .frame(height: isFullscreen ? fullHeight : nil, alignment: .top)
                    .modifier(VegaTraySurface(fullscreen: isFullscreen))
                    .clipShape(RoundedRectangle(cornerRadius: isFullscreen ? 0 : 32, style: .continuous))
                    .padding(.horizontal, isFullscreen ? 0 : 16)
                    .padding(.bottom, isFullscreen ? 0 : bottom + 12)
                    .offset(y: reduceMotion ? 0 : (1 - progress) * travelDistance + dragOffset)
                    .scaleEffect(reduceMotion || isFullscreen ? 1 : 0.94 + 0.06 * progress, anchor: .bottom)
                    .opacity(reduceMotion ? Double(progress) : (isFullscreen ? 1 : Double(progress * dragVisibility * dragVisibility)))
                    .allowsHitTesting(lifetime.phase == .visible)
                    .accessibilityElement(children: .contain)
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape) { dismiss(distance: fullHeight) }
                    .accessibilityIdentifier(isNested ? "vega-nested-account-tray" : "vega-account-tray")
                    .simultaneousGesture(expansionDrag, including: isFullscreen || headerCovered ? .subviews : .all)
                    .modifier(VegaTrayAnimationCompletion(value: progress) { [ticket = dismissalTicket, target = progress] in
                        guard target == 0, let ticket else { return }
                        finishDismissal(ticket)
                    })
                }
            }
            .frame(width: geometry.size.width, height: fullHeight, alignment: .bottom)
            .offset(y: -safe.top)
            .onAppear { if isPresented { present(distance: fullHeight) } }
            .onChange(of: isPresented) { _, presented in
                if presented { present(distance: fullHeight) }
                else { dismiss(distance: fullHeight, userInitiated: false) }
            }
        }
        .ignoresSafeArea(.keyboard)
        .environment(\.colorScheme, presenter.configuration.appearance == .dark ? .dark : .light)
        .preference(key: VegaTrayActiveKey.self, value: lifetime.phase == .hidden ? nil : effectiveStyle)
        .onChange(of: isDragging) { _, dragging in
            if !dragging && lifetime.phase == .visible {
                withAnimation(VegaTrayMotion.animation(reduceMotion: reduceMotion)) { dragOffset = 0 }
            }
        }
        .onDisappear { lifetime.invalidate(); presenter.cancel() }
        #if canImport(UIKit)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) {
            keyboardFrame = $0.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect ?? .null
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardFrame = .null }
        #endif
    }
    private func present(distance: CGFloat) {
        guard lifetime.phase == .hidden else { return }
        lifetime.present(); dismissalTicket = nil; dragOffset = 0; progress = 0
        expanded = false
        viewportHeight = distance
        travelDistance = style == .fullscreen ? distance + 32 : 72
        let generation = lifetime.generation
        // Insert at the initial position, then start motion on the next update.
        // This also handles an initially-true presentation binding.
        DispatchQueue.main.async {
            guard lifetime.phase == .visible, lifetime.generation == generation else { return }
            withAnimation(style == .fullscreen
                          ? VegaTrayMotion.fullscreenEntranceAnimation(reduceMotion: reduceMotion)
                          : VegaTrayMotion.animation(reduceMotion: reduceMotion)) { progress = 1 }
        }
    }
    private func dismiss(distance: CGFloat, initialVelocity: Double = 0, userInitiated: Bool = true) {
        guard !userInitiated || !headerCovered, let ticket = lifetime.beginDismissal() else { return }
        // Retire the operation before even the first exit frame. Presenter
        // operation IDs suppress non-cooperative host completions after cancel.
        presenter.cancel()
        dismissalTicket = ticket
        isPresented = false
        if progress == 0 { finishDismissal(ticket); return }
        travelDistance = distance + 32
        withAnimation(VegaTrayMotion.dismissalAnimation(reduceMotion: reduceMotion, initialVelocity: initialVelocity)) {
            dragOffset = 0; progress = 0
        }
    }
    private func finishDismissal(_ ticket: Int) {
        guard progress == 0, dismissalTicket == ticket, lifetime.finishDismissal(ticket) else { return }
        dismissalTicket = nil
        VegaTrayMotion.dismissImmediately { onDismiss() }
        // A caller may request a successor while the previous exit is running.
        if isPresented { present(distance: viewportHeight) }
    }
    private func headerDrag(distance: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12, coordinateSpace: .global)
            .updating($isDragging) { _, state, transaction in transaction.disablesAnimations = true; state = true }
            .onChanged { value in
                guard lifetime.phase == .visible else { return }
                VegaTrayMotion.dismissImmediately { dragOffset = max(0, value.translation.height) }
            }
            .onEnded { value in
                guard value.translation.height > 60 || value.predictedEndTranslation.height > 140 else {
                    withAnimation(VegaTrayMotion.animation(reduceMotion: reduceMotion)) { dragOffset = 0 }
                    return
                }
                // predictedEndTranslation is available on iOS 16, unlike the
                // velocity property used by the current Shapes application.
                let velocity = max(0, value.predictedEndTranslation.height - value.translation.height) / 0.1
                dismiss(distance: distance, initialVelocity: Double(min(12, velocity / max(1, distance - dragOffset))))
            }
    }
    private var expansionDrag: some Gesture {
        DragGesture(minimumDistance: 24, coordinateSpace: .global)
            .onEnded { value in
                guard effectiveStyle == .compact, !headerCovered, lifetime.phase == .visible,
                      value.translation.height < -24,
                      -value.translation.height > abs(value.translation.width) * 1.25,
                      value.translation.height < -60 || value.predictedEndTranslation.height < -140 else { return }
                withAnimation(VegaTrayMotion.animation(reduceMotion: reduceMotion)) { expanded = true }
            }
    }
}

@MainActor private struct VegaAccountTrayOverlay: ViewModifier {
    @Binding var isPresented: Bool
    let presenter: VegaAccountPresenter
    let style: VegaAccountTrayStyle
    let isNested: Bool
    let onDismiss: () -> Void
    @State private var activeStyle: VegaAccountTrayStyle?
    private var isActive: Bool { activeStyle != nil || isPresented }
    func body(content: Content) -> some View {
        content
            .environment(\.vegaAccountTrayContentCovered, isActive)
            .environment(\.vegaAccountTrayHeaderCovered, activeStyle == .fullscreen || (isPresented && style == .fullscreen))
            .allowsHitTesting(!isActive)
            .accessibilityHidden(isActive)
            .overlay {
                VegaAccountTray(isPresented: $isPresented, presenter: presenter, style: style,
                                isNested: isNested, onDismiss: onDismiss)
                    .onPreferenceChange(VegaTrayActiveKey.self) { activeStyle = $0 }
            }
    }
}

extension View {
    /// Keeps the parent mounted, including its draft, chart and scroll position.
    /// Covered content is noninteractive without SwiftUI's disabled dimming.
    @MainActor public func vegaAccountTray(isPresented: Binding<Bool>, presenter: VegaAccountPresenter,
                                          style: VegaAccountTrayStyle = .compact, isNested: Bool = false,
                                          onDismiss: @escaping () -> Void = {}) -> some View {
        modifier(VegaAccountTrayOverlay(isPresented: isPresented, presenter: presenter,
                                       style: style, isNested: isNested, onDismiss: onDismiss))
    }
}

private struct VegaTraySurface: ViewModifier {
    let fullscreen: Bool
    @Environment(\.colorScheme) private var colorScheme
    func body(content: Content) -> some View {
        content.background(VegakeyTheme.background(in: colorScheme))
            .overlay {
                if !fullscreen {
                    RoundedRectangle(cornerRadius: VegakeyMetrics.trayRadius, style: .continuous)
                        .strokeBorder(VegakeyTheme.border(in: colorScheme), lineWidth: 0.5)
                        .allowsHitTesting(false)
                }
            }
    }
}
