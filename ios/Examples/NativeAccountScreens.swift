import SwiftUI
import Vegakey
import VegakeyUI

/// Construct the SDK client with VegaAccountClient(configuration:presentationAnchor:).
/// The presenter subscribes to the SDK directly; the app supplies no network host.
@MainActor struct NativeAccountScreens: View {
    @StateObject private var presenter: VegaAccountPresenter
    @State private var showsAccount = true
    init(client: VegaAccountClient, configuration: VegaAccountModalConfiguration = .init()) {
        _presenter = StateObject(wrappedValue: VegaAccountPresenter(client: client, configuration: configuration))
    }
    var body: some View {
        Color.clear
            .vegaAccountTray(isPresented: $showsAccount, presenter: presenter) {
                presenter.close()
            }
    }
}

/// Use the SDK hooks for app-owned SwiftUI surfaces outside the tray.
@MainActor struct NativeAccountStatus: View {
    @StateObject private var account: VegaAccountStore
    init(client: VegaAccountClient) { _account = StateObject(wrappedValue: VegaAccountStore(client: client)) }
    var body: some View {
        Text(account.state.session?.identity.name ?? "Signed out")
            .task {
                if account.state.status == .signedOut { _ = try? await account.client.restore() }
            }
    }
}

/// A compact child keeps the expanded parent and its header visible. The
/// modifier blocks parent interaction without adding a scrim or disabled tint.
/// The parent remains mounted, so its chart, draft and scroll state survive.
@MainActor struct NativeNestedAccountExample<Parent: View>: View {
    let parent: Parent
    let childPresenter: VegaAccountPresenter
    @Binding var showsChild: Bool
    var body: some View {
        parent.vegaAccountTray(isPresented: $showsChild, presenter: childPresenter,
                               style: .compact, isNested: true) {
            childPresenter.close()
        }
    }
}

/// Adapt directly to an application's native tray without adding a second
/// surface or scroll view. The adapter owns animation and calls `close` only
/// after its exit. Supply the app's tray through the `tray` closure, wrapping
/// the provided content and calling the supplied dismissal callback on exit.
/// The tray layout and motion follow Shapes' Theme.swift.
@MainActor struct NativeAccountTrayAdapter<Tray: View>: View {
    let presenter: VegaAccountPresenter
    let close: () -> Void
    let tray: (AnyView, @escaping () -> Void) -> Tray
    var body: some View {
        tray(AnyView(VegaAccountView(presenter: presenter, showsHeader: false, onDismiss: close)), {
            presenter.cancel()
            close()
        })
    }
}
