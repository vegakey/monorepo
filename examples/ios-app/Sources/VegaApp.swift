import SwiftUI
import UIKit

@main
@MainActor
struct VegaApp: App {
    var body: some Scene {
        WindowGroup {
            ExampleWindow()
                .preferredColorScheme(.dark)
        }
    }
}

/// Build the SDK only after this scene has a real passkey presentation window.
@MainActor
private struct ExampleWindow: View {
    @StateObject private var bootstrap = ExampleBootstrap()

    var body: some View {
        Group {
            if let session = bootstrap.session {
                ExampleContent(session: session, account: session.account)
                    .task { await session.restoreOnce() }
            } else if let error = bootstrap.error {
                ContentUnavailableView("Check app configuration", systemImage: "gearshape",
                                       description: Text(error))
            } else {
                ProgressView("Opening Vega…")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(ShapesTheme.background)
        .background(WindowAttachment(onAttach: bootstrap.attach))
        .onReceive(NotificationCenter.default.publisher(for: UIScene.didDisconnectNotification)) { notification in
            if let scene = notification.object as? UIScene { bootstrap.disconnect(scene) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIScene.didActivateNotification)) { notification in
            if let scene = notification.object as? UIScene { bootstrap.activate(scene) }
        }
    }
}

@MainActor
private final class ExampleBootstrap: ObservableObject {
    @Published private(set) var session: ExampleSession?
    @Published private(set) var error: String?
    private weak var window: UIWindow?

    func attach(_ window: UIWindow) {
        guard self.window !== window || session == nil, error == nil else { return }
        session?.close()
        self.window = window
        do { session = try ExampleSession(window: window) }
        catch { self.error = error.localizedDescription }
    }

    func disconnect(_ scene: UIScene) {
        guard window?.windowScene === scene else { return }
        session?.close()
        session = nil
    }

    func activate(_ scene: UIScene) {
        guard session == nil, let window, window.windowScene === scene else { return }
        attach(window)
    }
}

private struct WindowAttachment: UIViewRepresentable {
    let onAttach: @MainActor (UIWindow) -> Void

    func makeUIView(context: Context) -> AttachmentView {
        let view = AttachmentView()
        view.onAttach = onAttach
        return view
    }
    func updateUIView(_ uiView: AttachmentView, context: Context) {}

    final class AttachmentView: UIView {
        var onAttach: (@MainActor (UIWindow) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let window else { return }
            // Publish outside SwiftUI's current view update.
            DispatchQueue.main.async { [weak self, weak window] in
                if let window { self?.onAttach?(window) }
            }
        }
    }
}
