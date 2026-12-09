import SwiftUI
import CoreImage
import CoreImage.CIFilterBuiltins

@MainActor
struct VegaWalletScreens: View {
    @ObservedObject var presenter: VegaAccountPresenter
    @Environment(\.colorScheme) private var colorScheme
    @State private var recipient = ""
    @State private var amount = ""
    @State private var review: SendReview?
    @State private var submitted = false
    @State private var submittedPaymentId: String?
    @State private var grantToRevoke: String?

    private struct SendReview {
        let contextId: String
        let wallet: VegaNativeWallet
        let recipient: String
        let amount: String
        let identityId: String?
    }

    var body: some View {
        Group {
            switch presenter.screen {
            case .account: account
            case .deposit: deposit
            case .receive: receive
            case .send: send
            case .activity: activity
            case .walletSession: walletSession
            case .payment: payment
            default: EmptyView()
            }
        }
        .onChange(of: presenter.snapshot.contextId) { resetDraft() }
        .onChange(of: presenter.snapshot.wallet?.id) { resetDraft() }
        .onChange(of: presenter.configuration.sendRecipient) { review = nil }
        .onChange(of: presenter.configuration.nativePaymentRequest) { submittedPaymentId = nil }
        .onChange(of: presenter.screen) { review = nil }
        .onChange(of: presenter.snapshot.transaction) { _, transaction in
            if transaction == nil { submitted = false }
        }
    }

    private var mutationBlocked: Bool {
        presenter.isBusy || presenter.snapshot.isLoading || presenter.snapshot.transaction != nil
            || !presenter.hasIdentity || presenter.isExpired(presenter.snapshot.identity?.expiresAt)
            || presenter.isExpired(presenter.snapshot.account.session?.expiresAt)
    }

    private var account: some View {
        VegaPage(title: "Your account", subtitle: presenter.snapshot.identity?.label) {
            if let wallet = presenter.snapshot.wallet {
                walletCard(wallet)
                HStack(spacing: 8) {
                    VegaActionButton(title: "Deposit", systemImage: "plus") { presenter.navigate(.deposit) }
                    if presenter.supports(.send) {
                        VegaActionButton(title: "Send", systemImage: "arrow.up.right", primary: false, disabled: mutationBlocked) { presenter.navigate(.send) }
                    }
                }
                VegaCard {
                    navigationRow("Receive funds", systemImage: "qrcode", screen: .receive)
                    VegaDivider()
                    navigationRow("Activity", systemImage: "clock", screen: .activity)
                    VegaDivider()
                    navigationRow("Wallet session", systemImage: "key", screen: .walletSession)
                }
            } else {
                VegaNotice(text: "Wallet details are unavailable.")
                if let providerAccount = presenter.snapshot.account.session?.account {
                    VegaCard {
                        address(providerAccount.address)
                        VegaDetailRow(title: "Chain", value: providerAccount.chain)
                        VegaNotice(text: "Balance unavailable")
                        if receivingWallet != nil {
                            VegaActionButton(title: "Deposit", primary: false) { presenter.navigate(.deposit) }
                            VegaActionButton(title: "Receive", primary: false) { presenter.navigate(.receive) }
                        }
                    }
                }
                if presenter.supports(.setupWallet) {
                    VegaActionButton(title: "Set up wallet", disabled: mutationBlocked) { presenter.navigate(.walletSetup) }
                }
            }
            transactionPanel
            VegaCard {
                navigationRow("Connections", systemImage: "link", screen: .connections)
                VegaDivider()
                DisclosureGroup("Manage account") {
                    VStack(spacing: 8) {
                        navigationRow("Profile", systemImage: "person", screen: .profile)
                        navigationRow("Passkeys", systemImage: "person.badge.key", screen: .passkeys)
                        navigationRow("Grants", systemImage: "checkmark.shield", screen: .grants)
                        navigationRow("Agents", systemImage: "terminal", screen: .agents)
                    }.padding(.top, 8)
                }.vegakeyFont(.body)
            }
            accountGrants
            if presenter.supports(.signOut) {
                VegaActionButton(title: "Sign out", primary: false, disabled: presenter.isBusy) { presenter.navigate(.signOut) }
            }
            errors
        }
    }

    @ViewBuilder private var accountGrants: some View {
        if presenter.supports(.listAgentGrants) || !presenter.snapshot.grants.isEmpty {
            VegaCard {
                DisclosureGroup("Agent access") {
                    VStack(alignment: .leading, spacing: 16) {
                        if presenter.supports(.listAgentGrants) {
                            VegaActionButton(title: "Load agent access", primary: false, disabled: presenter.isBusy) {
                                presenter.perform(.listAgentGrants)
                            }
                        }
                        ForEach(presenter.snapshot.grants, id: \.id) { grant in
                            Divider()
                            VegaDetailRow(title: "Agent", value: grant.agentId)
                            VegaDetailRow(title: "Grant", value: grant.id)
                            VegaDetailRow(title: "Permissions", value: grant.scopes.map(\.rawValue).joined(separator: ", "))
                            VegaDetailRow(title: "Expires", value: Date(timeIntervalSince1970: grant.expiresAt / 1000).formatted())
                            VegaDetailRow(title: "Status", value: grant.revokedAt != nil ? "Revoked" : presenter.isExpired(grant.expiresAt) ? "Expired" : "Active")
                            if grant.revokedAt == nil, presenter.supports(.revokeAgentAccess) {
                                if grantToRevoke == grant.id {
                                    VegaNotice(text: "Revoke this agent's access to your account?")
                                    VegaActionButton(title: "Confirm revoke access", disabled: mutationBlocked) {
                                        guard !mutationBlocked, presenter.snapshot.grants.contains(where: { $0 == grant }) else { return }
                                        grantToRevoke = nil
                                        presenter.perform(.revokeAgentAccess(grantId: grant.id))
                                    }
                                    VegaActionButton(title: "Cancel", primary: false, disabled: presenter.isBusy) { grantToRevoke = nil }
                                } else {
                                    VegaActionButton(title: "Revoke access", primary: false, disabled: mutationBlocked) { grantToRevoke = grant.id }
                                }
                            }
                        }
                    }.padding(.top, 8)
                }.vegakeyFont(.body)
            }
        }
    }

    private func walletCard(_ wallet: VegaNativeWallet) -> some View {
        VegaCard {
            Text("Total balance").vegakeyFont(.body).foregroundStyle(.secondary)
            if let balance = wallet.balance {
                Text("\(balance) \(wallet.currency)").vegakeyFont(.balance).textSelection(.enabled)
            } else if wallet.isLoading {
                ProgressView("Loading balance…")
            } else {
                Text("Balance unavailable").font(.title3)
            }
            VegaStatusBadge(title: wallet.network.rawValue.capitalized, systemImage: "network")
            VegaDivider()
            address(wallet.address)
            navigationRow("Passkeys", systemImage: "person.badge.key", screen: .passkeys)
            if let error = wallet.error { VegaNotice(text: error) }
            if presenter.supports(.refreshWallet) {
                VegaActionButton(title: "Refresh wallet", systemImage: "arrow.clockwise", primary: false, disabled: presenter.isBusy) {
                    presenter.perform(.native(.refreshWallet(walletId: wallet.id)))
                }
            }
        }
    }

    // Provider address/chain are sufficient for receiving, without inventing balance or signing capability.
    private var receivingWallet: VegaNativeWallet? {
        if let wallet = presenter.snapshot.wallet { return wallet }
        guard let account = presenter.snapshot.account.session?.account,
              account.chain.hasPrefix("solana:"),
              let network = VegaAccountModalConfiguration.Network(rawValue: String(account.chain.dropFirst(7))) else { return nil }
        return .init(id: account.id, address: account.address, network: network)
    }

    private var deposit: some View {
        VegaPage(title: "Deposit", subtitle: "Send funds from another wallet to fund your account.") {
            VegaBackButton(presenter: presenter)
            if let wallet = receivingWallet, !wallet.address.isEmpty {
                VegaCard {
                    Button { presenter.navigate(.receive) } label: {
                        HStack(spacing: 16) {
                            Image(systemName: "arrow.down.left").vegakeyFont(.section)
                                .frame(width: 40, height: 40)
                                .background(VegakeyTheme.background(in: colorScheme), in: Circle())
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Receive \(wallet.currency)").vegakeyFont(.body)
                                Text(wallet.network.rawValue.capitalized).vegakeyFont(.caption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right").vegakeyFont(.caption).foregroundStyle(.secondary)
                        }.frame(minHeight: 48).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                    .accessibilityLabel("Receive funds, \(wallet.currency), \(wallet.network.rawValue)")
                }
                if presenter.snapshot.wallet != nil, presenter.supports(.requestAirdrop), wallet.network != .mainnet {
                    VegaActionButton(title: "Request test funds", primary: false, disabled: mutationBlocked) {
                        guard !mutationBlocked else { return }
                        presenter.perform(.native(.requestAirdrop(walletId: wallet.id)))
                    }
                }
            } else {
                VegaNotice(text: "Connect an account provider to show your receiving address.")
            }
            transactionPanel
            errors
        }
    }

    private var receive: some View {
        VegaPage(title: "Receive funds", subtitle: "Scan with your wallet or copy the address below.") {
            if let wallet = receivingWallet, !wallet.address.isEmpty {
                VegaCard {
                    if let qr = qrImage(wallet.address) {
                        Image(decorative: qr, scale: 1)
                            .interpolation(.none).resizable().scaledToFit()
                            .frame(width: 184, height: 184)
                            .padding(16).background(.white, in: RoundedRectangle(cornerRadius: 16))
                            .frame(maxWidth: .infinity)
                            .accessibilityLabel("Receiving address QR code: \(wallet.address)")
                            .accessibilityHidden(false)
                    } else {
                        VegaNotice(text: "QR code unavailable. Copy the full receiving address below.")
                    }
                    address(wallet.address)
                }
                HStack(spacing: 16) {
                    VegaDetailRow(title: "Network", value: wallet.network.rawValue.capitalized)
                    Spacer(minLength: 8)
                    VegaDetailRow(title: "Asset", value: wallet.currency)
                }
            } else {
                VegaNotice(text: "The provider has not supplied a receiving address.")
            }
            HStack(spacing: 8) {
                VegaActionButton(title: "Back", systemImage: "chevron.left", primary: false) { presenter.navigate(.deposit) }
                VegaActionButton(title: "Done") { presenter.navigate(.account) }
            }
        }
    }

    private var send: some View {
        VegaPage(title: review == nil ? "Send funds" : "Review transfer") {
            VegaBackButton(presenter: presenter)
            if let wallet = presenter.snapshot.wallet {
                if let review = review {
                    sendReview(review)
                } else {
                    VStack(alignment: .leading, spacing: 16) {
                        if let locked = presenter.configuration.sendRecipient {
                            VegaAddressRow(title: "Recipient address", value: locked)
                        } else {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Recipient address").vegakeyFont(.body)
                                TextField("Enter a Solana wallet address", text: $recipient)
                                    .textFieldStyle(VegaInputStyle()).autocorrectionDisabled()
                                    #if os(iOS)
                                    .textInputAutocapitalization(.never)
                                    #endif
                                    .accessibilityLabel("Recipient address")
                            }
                        }
                        HStack(alignment: .top, spacing: 8) {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Token").vegakeyFont(.body)
                                Text(wallet.currency)
                                    .vegakeyFont(.body)
                                    .frame(maxWidth: .infinity, minHeight: 48)
                                    .background(VegakeyTheme.surface(in: colorScheme), in: Capsule())
                                    .overlay(Capsule().strokeBorder(VegakeyTheme.border(in: colorScheme), lineWidth: 1))
                                    .accessibilityLabel("Token: \(wallet.currency)")
                            }.frame(maxWidth: .infinity)
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Amount in \(wallet.currency)").vegakeyFont(.body)
                                TextField("0.00", text: $amount)
                                    .textFieldStyle(VegaInputStyle()).autocorrectionDisabled()
                                    #if os(iOS)
                                    .keyboardType(.decimalPad)
                                    #endif
                                    .accessibilityLabel("Amount in \(wallet.currency)")
                            }.frame(maxWidth: .infinity)
                        }
                        VegaDetailRow(title: "Available", value: wallet.availableBalance.map { "\($0) \(wallet.currency)" } ?? "Balance unavailable")
                        VegaDetailRow(title: "Network", value: wallet.network.rawValue.capitalized)
                    }
                    if !amount.isEmpty && positiveDecimal(amount) == nil {
                        VegaNotice(text: "Enter a positive decimal amount using digits and a decimal point.")
                    }
                    if presenter.supports(.send) {
                        VegaActionButton(title: "Review transfer", disabled: mutationBlocked || submitted || !validDraft(wallet)) {
                            guard !mutationBlocked, !submitted, validDraft(wallet) else { return }
                            review = SendReview(contextId: presenter.snapshot.contextId, wallet: wallet,
                                recipient: draftRecipient, amount: amount, identityId: presenter.snapshot.identity?.id)
                        }
                    } else { VegaNotice(text: "Sending is unavailable from this provider.") }
                }
                if submitted {
                    VegaNotice(text: "The transfer was submitted to the provider. Check its status before sending again.")
                    if presenter.supports(.refreshWallet) {
                        VegaActionButton(title: "Check wallet", primary: false, disabled: presenter.isBusy) {
                            presenter.perform(.native(.refreshWallet(walletId: wallet.id)))
                        }
                    }
                }
            } else { VegaNotice(text: "Wallet details are unavailable.") }
            transactionPanel
            errors
        }
    }

    private func sendReview(_ reviewed: SendReview) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            VStack(alignment: .leading, spacing: 16) {
                VegaCard {
                    VegaDetailRow(title: "Amount", value: "\(reviewed.amount) \(reviewed.wallet.currency)")
                    VegaAddressRow(title: "To", value: reviewed.recipient)
                    VegaDivider()
                    VegaAddressRow(title: "From", value: reviewed.wallet.address)
                    VegaDetailRow(title: "Network", value: reviewed.wallet.network.rawValue.capitalized)
                }
                if !reviewIsCurrent(reviewed) { VegaNotice(text: "Account or wallet details changed or expired. Review the transfer again.") }
                VegaActionButton(title: "Edit transfer", primary: false, disabled: presenter.isBusy) { review = nil }
                if presenter.supports(.send) {
                    VegaActionButton(title: "Send \(reviewed.amount) \(reviewed.wallet.currency)", disabled: mutationBlocked || submitted || !reviewIsCurrent(reviewed)) {
                        guard !mutationBlocked, !submitted, reviewIsCurrent(reviewed) else { return }
                        submitted = true
                        review = nil
                        presenter.perform(.native(.send(walletId: reviewed.wallet.id, recipient: reviewed.recipient,
                            amount: reviewed.amount, currency: reviewed.wallet.currency)), next: .activity)
                    }
                }
            }
        }
    }

    private var draftRecipient: String {
        presenter.configuration.sendRecipient ?? recipient.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func validDraft(_ wallet: VegaNativeWallet) -> Bool {
        guard !draftRecipient.isEmpty, !wallet.currency.isEmpty, let value = positiveDecimal(amount) else { return false }
        if let available = wallet.availableBalance, let balance = Decimal(string: available, locale: Locale(identifier: "en_US_POSIX")), value > balance { return false }
        return !wallet.isLoading && wallet.error == nil
    }

    private func reviewIsCurrent(_ reviewed: SendReview) -> Bool {
        reviewed.contextId == presenter.snapshot.contextId && reviewed.wallet == presenter.snapshot.wallet
            && reviewed.identityId == presenter.snapshot.identity?.id
            && (presenter.configuration.sendRecipient == nil || presenter.configuration.sendRecipient == reviewed.recipient)
            && !presenter.isExpired(presenter.snapshot.identity?.expiresAt)
            && !presenter.isExpired(presenter.snapshot.account.session?.expiresAt)
    }

    /// Reject exponent notation, signs, separators and amounts Decimal cannot represent exactly.
    private func positiveDecimal(_ text: String) -> Decimal? {
        guard text.range(of: "^[0-9]+(?:\\.[0-9]+)?$", options: .regularExpression) != nil,
              text.filter({ $0.isNumber }).count <= 38,
              let value = Decimal(string: text, locale: Locale(identifier: "en_US_POSIX")), value > 0 else { return nil }
        return value
    }

    private var activity: some View {
        VegaPage(title: "Account activity") {
            VegaBackButton(presenter: presenter)
            if presenter.snapshot.transaction == nil { VegaNotice(text: "The provider has no retained transaction to display.") }
            transactionPanel
            errors
        }
    }

    @ViewBuilder private var transactionPanel: some View {
        if let transaction = presenter.snapshot.transaction {
            VegaCard {
                HStack(spacing: 8) {
                    VegaSectionHeader(title: transaction.kind.rawValue.capitalized)
                    Spacer(minLength: 8)
                    VegaStatusBadge(title: transaction.status.rawValue.capitalized)
                }
                VegaNotice(text: "Review and resolve this operation before starting another transaction.")
                DisclosureGroup("Transaction details") {
                    VStack(alignment: .leading, spacing: 8) {
                        VegaDetailRow(title: "Operation", value: transaction.operationId)
                        if let signature = transaction.signature {
                            VegaCopyValue(value: signature, label: "Copy signature")
                        }
                    }.padding(.top, 8)
                }.vegakeyFont(.body)
                if let url = transaction.explorerURL, ["https", "http"].contains(url.scheme?.lowercased() ?? "") {
                    Link("View transaction", destination: url)
                }
                if presenter.supports(.refreshTransaction) {
                    VegaActionButton(title: "Check transaction", primary: false, disabled: presenter.isBusy) {
                        presenter.perform(.native(.refreshTransaction(operationId: transaction.operationId)))
                    }
                }
                if transaction.canResume, transaction.status == .pending || transaction.status == .unknown, presenter.supports(.resumeTransaction) {
                    VegaActionButton(title: "Resume operation", disabled: presenter.isBusy) {
                        presenter.perform(.native(.resumeTransaction(operationId: transaction.operationId)))
                    }
                }
                if transaction.status == .confirmed || transaction.status == .failed, presenter.supports(.acknowledgeTransaction) {
                    VegaActionButton(title: "Acknowledge result", disabled: presenter.isBusy) {
                        presenter.perform(.native(.acknowledgeTransaction(operationId: transaction.operationId, signature: transaction.signature)))
                    }
                }
            }
        }
    }

    private var walletSession: some View {
        VegaPage(title: "Wallet session") {
            VegaBackButton(presenter: presenter)
            if let wallet = presenter.snapshot.wallet {
                if let session = presenter.snapshot.walletSession {
                    VegaCard {
                        VegaStatusBadge(title: session.status.rawValue.capitalized, systemImage: "key")
                        if let expiry = session.expiresAt { VegaDetailRow(title: "Expires", value: Date(timeIntervalSince1970: expiry / 1000).formatted()) }
                        if let uses = session.remainingUses { VegaDetailRow(title: "Remaining uses", value: String(uses)) }
                        ForEach(session.details) { detail in
                            VegaDetailRow(title: detail.title, value: detail.value)
                            if let explanation = detail.explanation { Text(explanation).vegakeyFont(.caption).foregroundStyle(.secondary) }
                        }
                    }
                    if session.status == .active, presenter.supports(.revokeWalletSession) {
                        VegaActionButton(title: "Revoke wallet session", primary: false, disabled: mutationBlocked) {
                            guard !mutationBlocked else { return }
                            presenter.perform(.native(.revokeWalletSession(walletId: wallet.id, sessionId: session.id)))
                        }
                    } else if session.status != .unavailable, presenter.supports(.activateWalletSession) {
                        VegaActionButton(title: "Activate wallet session", disabled: mutationBlocked) {
                            guard !mutationBlocked else { return }
                            presenter.perform(.native(.activateWalletSession(walletId: wallet.id)))
                        }
                    }
                } else { VegaNotice(text: "Wallet session details are unavailable.") }
                if presenter.supports(.refreshWalletSession) {
                    VegaActionButton(title: "Check wallet session", primary: false, disabled: presenter.isBusy) {
                        presenter.perform(.native(.refreshWalletSession(walletId: wallet.id)))
                    }
                }
            } else { VegaNotice(text: "Wallet details are unavailable.") }
            transactionPanel
            errors
        }
    }

    private var payment: some View {
        VegaPage(title: "Payment request", subtitle: presenter.configuration.requestingAppName) {
            if let request = presenter.configuration.nativePaymentRequest {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    VStack(alignment: .leading, spacing: 16) {
                        VegaCard {
                            Text("\(request.amount) \(request.currency)").vegakeyFont(.balance).textSelection(.enabled)
                            VegaAddressRow(title: "To", value: request.recipient)
                            VegaDivider()
                            VegaDetailRow(title: "Note", value: request.note ?? "Not supplied")
                        }
                        VegaCard {
                            VegaDetailRow(title: "Currency", value: request.currency)
                            VegaDivider()
                            VegaDetailRow(title: "Network", value: request.networkLabel)
                            VegaDivider()
                            VegaDetailRow(title: "Account", value: request.accountLabel)
                            if let origin = presenter.configuration.requestingOrigin { VegaDetailRow(title: "Requesting origin", value: origin) }
                        }
                        if presenter.isExpired(request.expiresAt) { VegaNotice(text: "This payment request has expired.") }
                        if request.fundingRequired {
                            VegaNotice(text: request.shortfall.map { "Additional funding required: \($0) \(request.currency)" } ?? "Additional funding is required.")
                        }
                        HStack(spacing: 8) {
                            VegaActionButton(title: "Reject", primary: false, disabled: presenter.isBusy) { presenter.perform(.deny) }
                            if request.fundingRequired {
                                if presenter.snapshot.wallet != nil {
                                    VegaActionButton(title: "Deposit", disabled: presenter.isBusy) { presenter.navigate(.deposit) }
                                }
                            } else if presenter.supports(.approvePayment) {
                                VegaActionButton(title: "Pay \(request.amount) \(request.currency)", disabled: mutationBlocked || submittedPaymentId == request.id || presenter.isExpired(request.expiresAt) || positiveDecimal(request.amount) == nil || request.recipient.isEmpty) {
                                    guard !mutationBlocked, !presenter.isExpired(request.expiresAt),
                                          submittedPaymentId != request.id,
                                          presenter.configuration.nativePaymentRequest == request,
                                          positiveDecimal(request.amount) != nil, !request.recipient.isEmpty else { return }
                                    submittedPaymentId = request.id
                                    presenter.perform(.native(.approvePayment(request)))
                                }
                            }
                        }
                        if !request.fundingRequired, !presenter.supports(.approvePayment) {
                            VegaNotice(text: "Payment approval is unavailable from this provider.")
                        }
                        if submittedPaymentId == request.id {
                            VegaNotice(text: "Approval was submitted to the provider. Check the account activity for its result.")
                            VegaActionButton(title: "Check status", primary: false, disabled: presenter.isBusy) { presenter.refresh() }
                        }
                    }
                }
            } else { VegaNotice(text: "A trusted native payment request is unavailable. Contact the requesting app to continue.") }
            transactionPanel
            errors
        }
    }

    private func address(_ value: String) -> some View {
        VegaAddressRow(value: value)
    }

    private func navigationRow(_ title: String, systemImage: String, screen: VegaNativeScreen) -> some View {
        Button { presenter.navigate(screen) } label: {
            HStack(spacing: 8) {
                Image(systemName: systemImage).frame(width: 24)
                Text(title).vegakeyFont(.body)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").vegakeyFont(.caption).foregroundStyle(.secondary)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    @ViewBuilder private var errors: some View {
        if let error = presenter.error { VegaNotice(text: error) }
    }

    private func resetDraft() { recipient = ""; amount = ""; review = nil; submitted = false; submittedPaymentId = nil; grantToRevoke = nil }

    private func qrImage(_ address: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data("solana:\(address)".utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }
}
