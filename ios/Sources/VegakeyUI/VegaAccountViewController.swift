#if canImport(UIKit)
import UIKit
import SwiftUI

/// UIKit embedding convenience with the SDK's native tray by default.
/// Present with `animated: false`; the tray owns its entrance and exit motion.
@MainActor public final class VegaAccountViewController: UIViewController {
    public let presenter: VegaAccountPresenter
    public var configuration: VegaAccountModalConfiguration { presenter.configuration }
    public var onFailure: ((VegaModalError) -> Void)? {
        get { presenter.onFailure }
        set { presenter.onFailure = newValue }
    }
    /// Called once after the tray has moved offscreen. Embedded owners can
    /// remove this controller here; a modally presented controller removes itself.
    public var onDismiss: (() -> Void)?
    private let trayState = VegaUIKitTrayState()
    private let trayStyle: VegaAccountTrayStyle
    private let isNested: Bool
    private var content: UIHostingController<VegaUIKitAccountTray>?
    public init(host: any VegaAccountModalHost, configuration: VegaAccountModalConfiguration = .init(),
                trayStyle: VegaAccountTrayStyle = .compact, isNested: Bool = false) {
        presenter = VegaAccountPresenter(host: host, configuration: configuration)
        self.trayStyle = trayStyle; self.isNested = isNested
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .overFullScreen
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("Use init(host:configuration:)") }
    public override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        let child = UIHostingController(rootView: VegaUIKitAccountTray(state: trayState, presenter: presenter,
            style: trayStyle, isNested: isNested, onDismiss: { [weak self] in
                guard let self else { return }
                self.presenter.close()
                if self.presentingViewController != nil { self.dismiss(animated: false) }
                self.onDismiss?()
            }))
        child.view.backgroundColor = .clear
        addChild(child); view.addSubview(child.view); child.view.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            child.view.topAnchor.constraint(equalTo: view.topAnchor), child.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            child.view.leadingAnchor.constraint(equalTo: view.leadingAnchor), child.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        child.didMove(toParent: self); content = child
    }
    public func refresh(configuration: VegaAccountModalConfiguration? = nil) { presenter.refresh(configuration: configuration) }
    public func close() { presenter.cancel(); trayState.isPresented = false }
}

@MainActor private final class VegaUIKitTrayState: ObservableObject { @Published var isPresented = true }
@MainActor private struct VegaUIKitAccountTray: View {
    @ObservedObject var state: VegaUIKitTrayState
    let presenter: VegaAccountPresenter
    let style: VegaAccountTrayStyle
    let isNested: Bool
    let onDismiss: () -> Void
    var body: some View {
        VegaAccountTray(isPresented: $state.isPresented, presenter: presenter, style: style,
                        isNested: isNested, onDismiss: onDismiss)
    }
}
#endif
