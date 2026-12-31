import SwiftUI
import Vegakey
import VegakeyUI

@MainActor
struct ExampleContent: View {
    @ObservedObject var session: ExampleSession
    @ObservedObject var account: VegaAccountStore
    @State private var tab = 0
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if session.isRestoring {
                ProgressView("Restoring your account…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if account.state.status == .signedIn {
                tabs
                    // Retire every view's draft when the SDK changes login generation.
                    .id(account.state.session?.contextID)
            } else {
                welcome
            }
        }
        .foregroundStyle(ShapesTheme.text)
        .tint(ShapesTheme.text)
        .background(ShapesTheme.background)
        .allowsHitTesting(session.presenter == nil)
        .accessibilityHidden(session.presenter != nil)
        .overlay {
            if let presenter = session.presenter {
                VegaAccountTray(isPresented: $session.isPresented, presenter: presenter,
                                style: .fullscreen, onDismiss: session.finishPresentation)
            }
        }
        .overlay {
            if scenePhase != .active {
                ShapesTheme.background.ignoresSafeArea()
                    .overlay { Image(systemName: "lock.fill").font(.largeTitle) }
                    .accessibilityLabel("Account hidden")
            }
        }
        .onChange(of: account.state.session?.contextID) { _, _ in tab = 0 }
    }

    private var welcome: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                HStack {
                    Text("Vega").font(ShapesTypography.font(.title2, weight: .semibold))
                    Spacer()
                    networkBadge("Localnet")
                }
                WelcomeCloseUpHero()
                    .frame(maxHeight: 380)
                VStack(alignment: .leading, spacing: 10) {
                    Text("Your wallet.\nYour key.")
                        .font(ShapesTypography.font(size: 40, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    Text("A native wallet powered by VegaKey. Create a passkey to get started.")
                        .font(ShapesTypography.font(.body)).foregroundStyle(ShapesTheme.secondary)
                }
                Button("Create account") { session.perform(.createAccount) }
                    .buttonStyle(VegakeyButtonStyle(.primary))
                    .accessibilityIdentifier("create-account")
                Button("Sign in with a passkey") { session.perform(.signIn) }
                    .buttonStyle(VegakeyButtonStyle(.secondary))
                    .accessibilityIdentifier("sign-in")
                if session.busy { ProgressView("Connecting…").frame(maxWidth: .infinity) }
                errors
                Button("Restore account") { session.perform(.restore) }
                    .font(ShapesTypography.font(.footnote))
                    .frame(maxWidth: .infinity, minHeight: 44)
                Text("Powered by VegaKey")
                    .font(ShapesTypography.font(.caption)).foregroundStyle(ShapesTheme.secondary)
                    .frame(maxWidth: .infinity)
            }.padding(24).frame(maxWidth: 560).frame(maxWidth: .infinity)
        }
        .disabled(session.busy)
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            NavigationStack { walletPage.navigationTitle("Vega") }
                .tabItem { Label("Wallet", systemImage: "wallet.bifold") }.tag(0)
            NavigationStack { activityPage.navigationTitle("Activity") }
                .tabItem { Label("Activity", systemImage: "clock") }.tag(1)
            NavigationStack { accountPage.navigationTitle("Account") }
                .tabItem { Label("Account", systemImage: "person.crop.circle") }.tag(2)
        }
    }

    private var walletPage: some View {
        page {
            if let wallet = account.getPresentation().wallet {
                networkBadge(wallet.network.rawValue.capitalized)
                VStack(alignment: .leading, spacing: 12) {
                    Text("Your balance").foregroundStyle(ShapesTheme.secondary)
                    if let balance = account.balance {
                        Text("\(balance) SOL").font(ShapesTypography.font(size: 42, weight: .semibold))
                            .minimumScaleFactor(0.5).lineLimit(1).textSelection(.enabled)
                    } else {
                        Text("Balance unavailable").font(ShapesTypography.font(.title2))
                    }
                    AddressDisplay(address: wallet.address, title: "Wallet address")
                }
                .padding(24)
                .background(ShapesTheme.elevated, in: RoundedRectangle(cornerRadius: 28))
                HStack(spacing: 12) {
                    Button { session.open(.receive) } label: { Label("Receive", systemImage: "arrow.down.left") }
                        .buttonStyle(VegakeyButtonStyle(.primary))
                    Button { session.open(.send) } label: { Label("Send", systemImage: "arrow.up.right") }
                        .buttonStyle(VegakeyButtonStyle(.secondary))
                        .disabled(!account.getPresentation().capabilities.contains(.send) || account.walletState.pendingTransaction != nil)
                }
                Button("Refresh wallet") { session.perform(.native(.refreshWallet(walletId: wallet.id))) }
                    .buttonStyle(VegakeyButtonStyle(.secondary))
                if account.walletState.pendingTransaction != nil {
                    Label("A transfer needs attention. Open Activity to check its status.", systemImage: "clock")
                }
            } else {
                Image(systemName: "key.fill").font(.largeTitle).padding(.top, 32)
                Text("Finish setting up your wallet").font(ShapesTypography.font(.title, weight: .semibold))
                Text("Your account is signed in. Continue with the same passkey to connect your wallet.")
                    .foregroundStyle(ShapesTheme.secondary)
                Button("Set up wallet") { session.open(.walletSetup) }
                    .buttonStyle(VegakeyButtonStyle(.primary))
            }
            errors
        }
    }

    private var activityPage: some View {
        page {
            Image(systemName: "clock.arrow.circlepath").font(.largeTitle).padding(.top, 32)
            Text(account.walletState.pendingTransaction == nil ? "Wallet activity" : "Transfer in progress")
                .font(ShapesTypography.font(.title, weight: .semibold))
            Text("Review the latest transfer, refresh its status, or resume a retained operation.")
                .foregroundStyle(ShapesTheme.secondary)
            Button("Open wallet activity") { session.open(.activity) }
                .buttonStyle(VegakeyButtonStyle(.primary))
            errors
        }
    }

    private var accountPage: some View {
        page {
            Image(systemName: "person.crop.circle").font(.system(size: 56)).padding(.top, 32)
            Text("Connected with VegaKey").font(ShapesTypography.font(.title, weight: .semibold))
            Text("Your passkey secures your account.").foregroundStyle(ShapesTheme.secondary)
            if let identity = account.state.session?.identity {
                Text(identity.name.isEmpty ? identity.id : identity.name).textSelection(.enabled)
                    .font(ShapesTypography.font(.footnote))
            }
            Button("Manage account") { session.open(.account) }
                .buttonStyle(VegakeyButtonStyle(.primary))
            Button("Sign out") { session.perform(.signOut) }
                .buttonStyle(VegakeyButtonStyle(.secondary))
                .accessibilityIdentifier("sign-out")
            errors
        }
    }

    @ViewBuilder private var errors: some View {
        if let message = session.error ?? account.state.error?.message ?? account.walletState.error?.message {
            Text(message).font(ShapesTypography.font(.footnote)).foregroundStyle(.red)
                .textSelection(.enabled).accessibilityLabel("Error: \(message)")
        }
    }

    private func networkBadge(_ title: String) -> some View {
        Label(title, systemImage: "network").font(ShapesTypography.font(.caption))
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(ShapesTheme.elevated, in: Capsule())
    }

    private func page<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24, content: content)
                .frame(maxWidth: 560, alignment: .leading).padding(24).frame(maxWidth: .infinity)
        }
        .background(ShapesTheme.background)
        .disabled(session.busy)
        .overlay(alignment: .bottom) {
            if session.busy { ProgressView("Working…").padding().background(.regularMaterial, in: Capsule()).padding() }
        }
    }
}
