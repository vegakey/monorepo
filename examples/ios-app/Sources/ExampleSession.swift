import AuthenticationServices
import Combine
import Foundation
import UIKit
import Vegakey
import VegakeyUI

/// The app coordinates presentation; the SDK owns identity, cookies, keys and transfers.
@MainActor
final class ExampleSession: ObservableObject {
    let account: VegaAccountStore
    let relyingPartyID: String
    @Published private(set) var isRestoring = true
    @Published private(set) var isWorking = false
    @Published private(set) var error: String?
    @Published private(set) var presenter: VegaAccountPresenter?
    @Published var isPresented = false
    private var didRestore = false
    private var command: Task<Void, Never>?
    private weak var window: UIWindow?
    private var isClosed = false

    init(window: UIWindow, bundle: Bundle = .main) throws {
        self.window = window
        let api = bundle.object(forInfoDictionaryKey: "VegaAccountAPIURL") as? String ?? ""
        let rp = bundle.object(forInfoDictionaryKey: "VegaRelyingPartyID") as? String ?? ""
        guard let url = URL(string: api), !rp.isEmpty else {
            throw VegaAccountError(code: "APP_CONFIGURATION", message: "Set VEGA_ACCOUNT_API_URL and VEGA_RELYING_PARTY_ID in Config/Local.xcconfig.")
        }
        let configuration = try VegaAccountConfiguration(apiURL: url, relyingPartyID: rp)
        relyingPartyID = rp
        let client = try VegaAccountClient(configuration: configuration, presentationAnchor: { [weak window] in
            // An unavailable scene cannot authorize. Apple will reject an unattached anchor.
            window ?? ASPresentationAnchor()
        })
        account = VegaAccountStore(client: client)
    }

    var busy: Bool {
        isClosed || window?.windowScene == nil || isRestoring || isWorking || !account.state.pendingOperations.isEmpty || !account.walletState.pendingOperations.isEmpty
    }

    func restoreOnce() async {
        guard !didRestore, !isClosed else { return }
        didRestore = true
        isRestoring = true
        defer { isRestoring = false }
        do { _ = try await account.handle(.restore) }
        catch is CancellationError { didRestore = false }
        catch { self.error = error.localizedDescription }
    }

    func perform(_ action: VegaAccountAction) {
        guard !busy, presenter == nil else { return }
        error = nil
        isWorking = true
        command = Task { [weak self] in
            guard let self else { return }
            defer { self.isWorking = false; self.command = nil }
            do { _ = try await self.account.handle(action) }
            catch is CancellationError {}
            catch { self.error = error.localizedDescription }
        }
    }

    func open(_ screen: VegaNativeScreen = .account) {
        guard !busy, presenter == nil else { return }
        error = nil
        var configuration = VegaAccountModalConfiguration(mode: .account, appearance: .dark)
        configuration.network = .localnet
        let next = VegaAccountPresenter(host: account, configuration: configuration)
        // Navigate after construction: initialScreen deliberately skips completed
        // auth routes, but a signed-in account may still need wallet setup.
        next.navigate(screen)
        presenter = next
        isPresented = true
    }

    /// The SDK tray calls this after its exit animation has finished.
    func finishPresentation() {
        presenter?.close()
        presenter = nil
        isPresented = false
    }

    /// Permanent scene disposal is different from inactivity during a passkey prompt.
    func close() {
        guard !isClosed else { return }
        isClosed = true
        command?.cancel()
        command = nil
        finishPresentation()
        account.close()
        account.client.close()
    }
}
