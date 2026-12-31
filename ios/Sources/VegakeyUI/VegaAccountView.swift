import SwiftUI

/// Native SwiftUI account content. Embed in the caller's tray or view hierarchy.
@MainActor public struct VegaAccountView: View {
    private let host: (any VegaAccountModalHost)?
    private let configuration: VegaAccountModalConfiguration
    private let presenter: VegaAccountPresenter?
    private let onFailure: ((VegaModalError) -> Void)?
    private let showsHeader: Bool
    private let onDismiss: (() -> Void)?
    public init(host: any VegaAccountModalHost, configuration: VegaAccountModalConfiguration = .init(),
                onFailure: ((VegaModalError) -> Void)? = nil, showsHeader: Bool = true,
                onDismiss: (() -> Void)? = nil) {
        self.host = host; self.configuration = configuration; self.presenter = nil; self.onFailure = onFailure
        self.showsHeader = showsHeader; self.onDismiss = onDismiss
    }
    public init(presenter: VegaAccountPresenter, showsHeader: Bool = true, onDismiss: (() -> Void)? = nil) {
        self.presenter = presenter; self.host = nil; self.configuration = presenter.configuration; self.onFailure = nil
        self.showsHeader = showsHeader; self.onDismiss = onDismiss
    }
    public var body: some View {
        if let presenter {
            VegaNativeContent(presenter: presenter, showsHeader: showsHeader, onDismiss: onDismiss)
                .id(ObjectIdentifier(presenter))
        }
        else if let host {
            VegaOwnedContent(host: host, configuration: configuration, onFailure: onFailure,
                             showsHeader: showsHeader, onDismiss: onDismiss).id(ObjectIdentifier(host))
        }
    }
}
@MainActor private struct VegaOwnedContent: View {
    @StateObject private var presenter: VegaAccountPresenter
    let configuration: VegaAccountModalConfiguration
    let onFailure: ((VegaModalError) -> Void)?
    let showsHeader: Bool
    let onDismiss: (() -> Void)?
    init(host: any VegaAccountModalHost, configuration: VegaAccountModalConfiguration,
         onFailure: ((VegaModalError) -> Void)?, showsHeader: Bool, onDismiss: (() -> Void)?) {
        _presenter = StateObject(wrappedValue: VegaAccountPresenter(host: host, configuration: configuration))
        self.configuration = configuration; self.onFailure = onFailure
        self.showsHeader = showsHeader; self.onDismiss = onDismiss
    }
    var body: some View {
        VegaNativeContent(presenter: presenter, showsHeader: showsHeader, onDismiss: onDismiss)
            .onAppear { presenter.onFailure = onFailure }
            .onChange(of: configuration) { _, newValue in presenter.refresh(configuration: newValue) }
    }
}
@MainActor struct VegaNativeContent: View {
    @ObservedObject var presenter: VegaAccountPresenter
    var showsHeader = true
    var maximumHeight: CGFloat? = nil
    var trayStyle: VegaAccountTrayStyle = .fullscreen
    var onDismiss: (() -> Void)? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(spacing: 12) {
            if showsHeader {
                VegaAccountHeader(presenter: presenter, close: close).padding(.horizontal, 24).padding(.top, 16)
            }
            VegaTrayContent(maximumHeight: maximumHeight, style: trayStyle, routeID: presenter.screen.rawValue + ":" + presenter.snapshot.contextId) { pageContent }
        }
            .vegakeyFont(.body)
            .foregroundStyle(VegakeyTheme.text(in: scheme))
            .tint(VegakeyTheme.text(in: scheme))
            .environment(\.vegaAccountDismiss, onDismiss)
            .preferredColorScheme(presenter.configuration.appearance == .dark ? .dark : .light)
            .onAppear { presenter.activate() }.onDisappear { presenter.cancel() }
            .task {
                while !Task.isCancelled {
                    do { try await Task.sleep(nanoseconds: 1_000_000_000) } catch { return }
                    presenter.refresh()
                }
            }
    }
    private func close() {
        presenter.cancel()
        if let onDismiss { onDismiss() } else { presenter.perform(.dismiss) }
    }
    var pageContent: some View {
            VStack(alignment: .leading, spacing: 24) {
                route.id(presenter.snapshot.contextId)
                if let error = presenter.error ?? presenter.snapshot.account.error?.message {
                    Text(error).vegakeyFont(.body).foregroundStyle(.red).accessibilityLabel("Error: \(error)")
                }
                if presenter.isBusy {
                    HStack { ProgressView(); Text("Working…").foregroundStyle(.secondary) }
                        .accessibilityElement(children: .combine)
                    Button("Cancel waiting") { presenter.cancel(); presenter.refresh() }.buttonStyle(.borderless)
                }
                if let network = presenter.snapshot.wallet?.network ?? presenter.configuration.network, network != .mainnet {
                    HStack(spacing: 6) {
                        Image(systemName: "network").accessibilityHidden(true)
                        Text("\(network.rawValue.capitalized) network")
                    }.vegakeyFont(.caption).frame(maxWidth: .infinity).padding(.vertical, 10)
                        .foregroundStyle(VegakeyTheme.networkText(in: scheme))
                        .background(VegakeyTheme.networkBackground(in: scheme), in: Capsule())
                }
            }.padding(showsHeader ? 24 : 8).frame(maxWidth: 480, alignment: .leading).frame(maxWidth: .infinity)
    }
    @ViewBuilder private var route: some View {
        if presenter.snapshot.account.status == .closed {
            VegaPage(title: "Account unavailable") { VegaNotice(text: "This account provider has closed. Reopen the account from your app.") }
        } else {
            // Keep each screen family's local state mounted across route swaps.
            // A changed host context explicitly retires it via the ID above.
            ZStack(alignment: .topLeading) {
                VegaAuthScreens(presenter: presenter).modifier(VegaActiveRoute(active: family == 0))
                VegaWalletScreens(presenter: presenter).modifier(VegaActiveRoute(active: family == 1))
                VegaPortalScreens(presenter: presenter).modifier(VegaActiveRoute(active: family == 2))
                VegaAgentScreens(presenter: presenter).modifier(VegaActiveRoute(active: family == 3))
            }
            .animation(VegaTrayMotion.animation(reduceMotion: reduceMotion), value: presenter.screen)
        }
    }
    private var family: Int {
        switch presenter.screen {
        case .account, .deposit, .receive, .send, .activity, .walletSession, .payment: return 1
        case .profile, .passkeys, .grants, .grantDetails, .history, .historyDetails: return 2
        case .agentAccess, .agentConnect, .agents, .approval: return 3
        default: return 0
        }
    }
}

private struct VegaActiveRoute: ViewModifier {
    let active: Bool
    func body(content: Content) -> some View {
        content.frame(height: active ? nil : 0, alignment: .top)
            .clipped().opacity(active ? 1 : 0)
            .allowsHitTesting(active).accessibilityHidden(!active)
    }
}

@MainActor struct VegaAccountHeader: View {
    @ObservedObject var presenter: VegaAccountPresenter
    let close: () -> Void
    @Environment(\.colorScheme) private var scheme
    private var origin: String? {
        if presenter.screen == .oauthConsent || presenter.screen == .oauthCallback {
            return presenter.snapshot.auth?.oauth?.origin ?? presenter.configuration.requestingOrigin
        }
        return presenter.configuration.requestingOrigin
    }
    private var originLabel: String {
        guard let origin else { return presenter.configuration.requestingAppName ?? "Vegakey" }
        guard let url = URL(string: origin), let host = url.host else { return origin }
        return host + (url.port.map { ":\($0)" } ?? "")
    }
    var body: some View {
        HStack(spacing: 12) {
            VegakeyBrandMark().frame(width: 44, height: 44)
            Spacer(minLength: 0)
            if let origin {
                Menu {
                    Text(origin)
                    Button("Copy origin", systemImage: "doc.on.doc") { _ = VegaClipboard.copy(origin) }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "globe").accessibilityHidden(true)
                        Text(originLabel).lineLimit(1)
                    }.vegakeyFont(.caption).padding(.horizontal, 12).frame(minHeight: 44)
                        .background(VegakeyTheme.surface(in: scheme), in: Capsule())
                }.tint(VegakeyTheme.text(in: scheme)).accessibilityLabel("Requesting application")
                    .accessibilityValue(origin).accessibilityHint("Show or copy the full origin")
            }
            Spacer(minLength: 0)
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 16, weight: .medium)).frame(width: 44, height: 44)
                    .background(VegakeyTheme.surface(in: scheme), in: Circle())
            }.buttonStyle(.plain).accessibilityLabel("Close account").accessibilityIdentifier("vega-account-close")
        }
        .foregroundStyle(VegakeyTheme.text(in: scheme))
        .fixedSize(horizontal: false, vertical: true)
        .contentShape(Rectangle())
    }
}
