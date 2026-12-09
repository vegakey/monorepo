#if canImport(SwiftUI)
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

@MainActor struct VegaAgentScreens: View {
    @ObservedObject var presenter: VegaAccountPresenter

    var body: some View {
        switch presenter.screen {
        case .approval:
            if presenter.snapshot.isLoading || presenter.snapshot.account.isRestoring {
                VegaPage(title: "Loading approval") { ProgressView("Loading request…") }
            } else if let completion = presenter.snapshot.completion {
                VegaPage(title: agentDisplay(completion.title), subtitle: completion.message.map(agentDisplay)) {
                    if completion.phase == .loading || completion.phase == .closing { ProgressView() }
                }
            } else if let request = presenter.configuration.approvalReview {
                VegaAgentApprovalScreen(presenter: presenter, request: request)
                    .id(agentOwnerKey(request))
            } else {
                VegaPage(title: "Approval unavailable") { VegaNotice(text: "No current approval request was supplied.") }
            }
        case .agentAccess:
            scopedAccess
        case .agents, .agentConnect:
            if let state = presenter.snapshot.agent {
                VegaAgentFlowScreen(presenter: presenter, state: state)
            } else {
                VegaPage(title: "Agent connections unavailable") {
                    VegaNotice(text: "No current agent connection state was supplied.")
                }
            }
        default: EmptyView()
        }
    }

    private var scopedAccess: some View {
        VegaPage(title: "Allow agent access", subtitle: "Review the account scopes requested by this agent.") {
            if let access = presenter.configuration.agentAccess {
                VegaCard {
                    Label("Your account", systemImage: "person.crop.circle").vegakeyFont(.section)
                    identity
                }
                VegaCard {
                    VegaSectionHeader(title: "Requested permissions")
                    VegaDetailRow(title: "Agent", value: agentDisplay(access.agentId))
                    ForEach(access.scopes, id: \.rawValue) { scope in
                        VegaDetailRow(title: "Permission", value: scope.rawValue)
                    }
                    VegaDetailRow(title: "Access expires", value: agentDate(access.expiresAt))
                }
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    let expired = presenter.isExpired(access.expiresAt)
                    if expired { VegaNotice(text: "This access request has expired.") }
                    if presenter.hasIdentity {
                        if presenter.supports(.grantAgentAccess) {
                            VegaActionButton(title: "Approve access", disabled: presenter.isBusy || expired) {
                                presenter.perform(.grantAgentAccess(access))
                            }
                        }
                    } else if presenter.supports(.signIn) {
                        VegaActionButton(title: "Continue with passkey", disabled: presenter.isBusy || expired) {
                            presenter.perform(.signIn, next: .agentAccess)
                        }
                    }
                }
                VegaActionButton(title: "Deny", primary: false, disabled: presenter.isBusy) { presenter.perform(.deny) }
            } else {
                VegaNotice(text: "No scoped agent access request was supplied.")
                VegaActionButton(title: "Connect an agent", primary: false) { presenter.navigate(.agentConnect) }
            }
        }
    }

    @ViewBuilder private var identity: some View {
        if let identity = presenter.snapshot.identity {
            VegaDetailRow(title: "Your account", value: agentDisplay(identity.label))
            DisclosureGroup("Account details") {
                VegaDetailRow(title: "Identity", value: agentDisplay(identity.id))
            }
        } else if let session = presenter.snapshot.account.session {
            VegaDetailRow(title: "Your account", value: agentDisplay(session.account.address))
        }
    }


}

@MainActor private struct VegaAgentFlowScreen: View {
    @ObservedObject var presenter: VegaAccountPresenter
    let state: VegaNativeAgentState

    var body: some View {
        VegaPage(title: title, subtitle: subtitle) {
            VegaBackButton(presenter: presenter)
            if let error = state.error { VegaNotice(text: error) }
            if !presenter.hasIdentity {
                VegaNotice(text: "Sign in to review and connect an agent.")
                VegaActionButton(title: "Sign in", disabled: presenter.isBusy) { presenter.navigate(.signIn) }
            } else {
                switch state.phase {
                case .list:
                    if presenter.screen == .agentConnect { start } else { connectedList }
                case .start: start
                case .settings:
                    if let request = state.selectedRequest {
                        VegaAgentPolicyEditor(presenter: presenter, state: state, request: request, settings: state.settings)
                            .id(agentOwnerKey(request) + agentOwnerKey(state.device))
                    } else { VegaNotice(text: "Select a current agent request before choosing permissions.") }
                case .review:
                    if let review = state.review {
                        VegaAgentPolicyReview(presenter: presenter, state: state, review: review)
                            .id(agentOwnerKey(review))
                    } else { VegaNotice(text: "A host-prepared policy review is required.") }
                case .pending: pending
                case .complete: complete
                case .denied: VegaNotice(text: "This connection was denied. Return to your client to start another connection.")
                case .ended: VegaNotice(text: "This connection has ended. Return to your client to check its status or start another connection.")
                }
            }
        }
    }

    private var title: String {
        switch state.phase {
        case .list: return presenter.screen == .agents ? "Connected agents" : "Connect an agent"
        case .start: return "Connect an agent"
        case .settings: return "Choose permissions"
        case .review: return "Review agent access"
        case .pending: return "Check connection"
        case .complete: return "Grant approved"
        case .denied: return "Connection denied"
        case .ended: return "Connection ended"
        }
    }
    private var subtitle: String? {
        switch state.phase {
        case .review: return "The name comes from the agent’s request. Check the key against the request on its device."
        case .start: return "The agent keeps its own key. You choose its permissions and limits."
        case .settings: return "Choose what this agent can do with your wallet. You can revoke access from Grants."
        default: return nil
        }
    }

    @ViewBuilder private var connectedList: some View {
        switch state.availability {
        case .loading: ProgressView("Loading connected agents…")
        case .unbound: VegaNotice(text: "Finish wallet setup to view connected agents.")
        case .pending: VegaNotice(text: "Wallet setup is pending. Connected agents will appear after setup finishes.")
        case .unavailable: VegaNotice(text: "Connected agents are unavailable from this provider.")
        case .available:
            if state.agents.isEmpty {
                VegaCard {
                    Label("No agents connected", systemImage: "desktopcomputer").vegakeyFont(.section)
                    VegaNotice(text: "Agents you connect to your wallet will appear here.")
                }
            }
            ForEach(state.agents) { agent in
                VegaCard {
                    VegaAgentAddressRow(title: "Agent key", value: agent.publicKey)
                    VegaDetailRow(title: "Permissions", value: agentDisplay(agent.permissions))
                    VegaStatusBadge(title: agentDisplay(agent.status))
                    VegaDetailRow(title: "Expires", value: agentDisplay(agent.expiry))
                    DisclosureGroup("Grant details") {
                        VegaAgentAddressRow(title: "Policy address", value: agent.policyAddress)
                    }
                    VegaActionButton(title: "Manage grant", primary: false, disabled: presenter.isBusy) { presenter.navigate(.grants) }
                }
            }
        }
        action(.refresh, title: "Refresh agents", primary: false)
        action(.start, title: "Connect agent")
    }

    private var start: some View {
        VStack(alignment: .leading, spacing: 16) {
            if !state.options.isEmpty {
                VegaCard {
                    VegaAgentStep(number: "1", title: "Run in your terminal")
                    if state.supportedActions.contains("selectOption") {
                        Menu {
                            ForEach(state.options) { option in
                                Button { perform(.selectOption(id: option.id)) } label: {
                                    if state.selectedOptionId == option.id {
                                        Label(agentDisplay(option.name), systemImage: "checkmark")
                                    } else { Text(agentDisplay(option.name)) }
                                }
                            }
                        } label: {
                            HStack(spacing: 8) {
                                Text("Agent").foregroundStyle(.secondary)
                                Spacer(minLength: 8)
                                Text(agentDisplay(state.options.first(where: { $0.id == state.selectedOptionId })?.name ?? "Choose agent"))
                                Image(systemName: "chevron.down").imageScale(.small)
                            }.vegakeyFont(.body).padding(.horizontal, 16).frame(minHeight: 48)
                                .background(.primary.opacity(0.05), in: Capsule())
                        }.buttonStyle(.plain).disabled(presenter.isBusy)
                        .accessibilityLabel("Agent to connect")
                    }
                    if let option = state.options.first(where: { $0.id == state.selectedOptionId }) {
                        VegaAgentAddressRow(title: "CLI command", value: option.command, compact: false)
                    }
                    VegaNotice(text: "Run the command on your agent’s device, then enter its connection code below.")
                }
            }
            VegaAgentCodeEntry(presenter: presenter, state: state)
            if !state.requests.isEmpty {
                VegaSectionHeader(title: "Select an agent request")
                ForEach(state.requests) { request in
                    VegaCard {
                        VegaDetailRow(title: "Agent", value: agentDisplay(request.name))
                        VegaAgentAddressRow(title: "Agent key", value: request.publicKey)
                        action(.selectRequest(request), title: "Review this request")
                    }
                }
            }
            if let device = state.device { VegaAgentDeviceSummary(device: device) }
        }
    }

    @ViewBuilder private var pending: some View {
        if let operation = state.operation {
            VegaNotice(text: "Check the retained result before starting another connection.")
            VegaCard {
                VegaStatusBadge(title: agentDisplay(operation.status), systemImage: "clock")
                DisclosureGroup("Connection details") {
                    VegaDetailRow(title: "Operation", value: agentDisplay(operation.id))
                }
                if let review = operation.review {
                    VegaAgentAddressRow(title: "Agent key", value: review.agent.publicKey)
                    VegaAgentAddressRow(title: "Wallet", value: review.vault)
                    VegaDetailRow(title: "Network", value: agentDisplay(review.network))
                }
            }
            action(.checkOperation(operation), title: "Check connection")
            if operation.canResume { action(.resumeOperation(operation), title: "Resume retained connection", primary: false) }
        } else if let device = state.device, let operationId = device.operationId {
            VegaNotice(text: "This request already has an approval. Check its retained result.")
            action(.checkOperation(.init(id: operationId, status: device.status.rawValue)), title: "Check connection")
        } else { VegaNotice(text: "Waiting for the provider to publish a retained operation.") }
    }

    @ViewBuilder private var complete: some View {
        if let artifact = state.artifact {
            VegaNotice(text: state.device == nil
                ? "Give this grant to your agent. Its own key must activate access before it can act. You can revoke access from Grants."
                : "Return to your client to finish connecting. Its own key must activate access before it can act. You can revoke access from Grants.")
            VegaStatusBadge(title: "Grant approved", systemImage: "checkmark.circle")
            VegaAgentReviewFacts(review: artifact.review)
            DisclosureGroup("Public agent grant JSON") {
                VegaAgentAddressRow(title: "Public grant", value: artifact.json, compact: false)
            }
            ShareLink(item: artifact.json) { Label("Share agent grant", systemImage: "square.and.arrow.up") }
                .vegakeyFont(.body).frame(maxWidth: .infinity, minHeight: 48)
                .background(.primary.opacity(0.05), in: Capsule())
                .accessibilityHint("Shares the public grant artifact with your agent")
        } else { VegaNotice(text: "The provider has not supplied a grant artifact. Check the retained connection result."); pending }
    }

    @ViewBuilder private func action(_ action: VegaNativeAgentAction, title: String, primary: Bool = true) -> some View {
        if state.supportedActions.contains(action.name) {
            VegaActionButton(title: title, primary: primary, disabled: presenter.isBusy) { perform(action) }
        }
    }
    private func perform(_ action: VegaNativeAgentAction) { presenter.perform(.native(.agent(action))) }
}

@MainActor private struct VegaAgentCodeEntry: View {
    @ObservedObject var presenter: VegaAccountPresenter
    let state: VegaNativeAgentState
    @State private var code = ""
    private var normalized: String { code.trimmingCharacters(in: .whitespacesAndNewlines).uppercased().replacingOccurrences(of: "-", with: "") }
    private var valid: Bool {
        normalized.count == 8 && normalized.allSatisfy { "0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains($0) }
    }
    var body: some View {
        if state.supportedActions.contains("lookupDevice") {
            VegaCard {
                VegaAgentStep(number: "2", title: "Agent code")
                TextField("XXXX-XXXX", text: $code).textFieldStyle(VegaInputStyle())
                    .vegakeyFont(.monospaced)
                    .autocorrectionDisabled().accessibilityLabel("Agent connection code")
                Text("Enter the code shown by your client to load its request.").vegakeyFont(.body).foregroundStyle(.secondary)
                if !code.isEmpty && !valid { VegaNotice(text: "Enter the eight-character code shown by your client.") }
                VegaActionButton(title: "Look up connection", disabled: presenter.isBusy || !valid) {
                    let raw = normalized
                    let formatted = String(raw.prefix(4)) + "-" + String(raw.suffix(4))
                    presenter.perform(.native(.agent(.lookupDevice(code: formatted))))
                }
            }
        }
    }
}

@MainActor private struct VegaAgentPolicyEditor: View {
    @ObservedObject var presenter: VegaAccountPresenter
    let state: VegaNativeAgentState
    let request: VegaNativeAgentRequest
    @State var settings: VegaNativeAgentSettings

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let expired = presenter.isExpired(state.device?.expiresAt)
            let retained = state.operation != nil || state.device?.status == .approved || state.device?.status == .confirmed
            VStack(alignment: .leading, spacing: 16) {
                VegaCard {
                    VegaDetailRow(title: "Agent", value: agentDisplay(request.name))
                    VegaAgentAddressRow(title: "Agent key", value: request.publicKey)
                }
                if let device = state.device { VegaAgentDeviceSummary(device: device) }
                if expired { VegaNotice(text: "This connection has expired. Return to your client to start another connection.") }
                if let policy = request.policyBase64 {
                    VegaNotice(text: "This request supplies a policy. The provider will prepare an exact review of these policy bytes.")
                    DisclosureGroup("Requested policy bytes") {
                        Text(agentDisplay(policy)).vegakeyFont(.monospaced).textSelection(.enabled)
                    }
                } else {
                    VegaCard {
                        VegaSectionHeader(title: "Permissions and limits")
                        Text("Allowed actions").vegakeyFont(.caption).foregroundStyle(.secondary)
                        Picker("Allowed actions", selection: $settings.mode) {
                            Text("Send SOL to one recipient").tag(VegaNativeAgentSettings.Mode.transfers)
                            Text("Use a program").tag(VegaNativeAgentSettings.Mode.programs)
                        }.pickerStyle(.menu).vegakeyFont(.body)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(.primary.opacity(0.05), in: Capsule())
                        if settings.mode == .transfers {
                            field("Total SOL budget", text: $settings.amount)
                            field("Recipient address", text: $settings.recipient)
                        } else {
                            VegaNotice(text: "This program access has no spending cap. The agent can spend wallet assets through the permitted instructions.")
                            field("Program address", text: $settings.program)
                            field("Instruction prefix (hex, 1–8 bytes)", text: $settings.prefix)
                        }
                        Text("Expires after").vegakeyFont(.caption).foregroundStyle(.secondary)
                        VegakeyPillSwitcher(label: "Expires after", options: [
                            .init(id: "3600", title: "1 hour"), .init(id: "86400", title: "1 day"),
                            .init(id: "604800", title: "1 week")
                        ], selection: $settings.duration)
                        field("Maximum transactions", text: $settings.transactions)
                    }.disabled(presenter.isBusy || expired || retained)
                }
                if state.supportedActions.contains("prepare") && !retained {
                    VegaActionButton(title: "Review permissions", disabled: presenter.isBusy || expired) {
                        presenter.perform(.native(.agent(.prepare(request: request, settings: request.policyBase64 == nil ? settings : nil, device: state.device))))
                    }
                }
                if retained { VegaNotice(text: "This request already has a retained operation. Check its result before proceeding.") }
                VegaAgentDenialButton(presenter: presenter, state: state, device: state.device)
            }
        }
    }
    private func field(_ label: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).vegakeyFont(.caption).foregroundStyle(.secondary)
            TextField(label, text: text).textFieldStyle(VegaInputStyle()).autocorrectionDisabled().accessibilityLabel(label)
        }
    }
}

@MainActor private struct VegaAgentPolicyReview: View {
    @ObservedObject var presenter: VegaAccountPresenter
    let state: VegaNativeAgentState
    let review: VegaNativeAgentReview
    @State private var acknowledged = false
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let expired = presenter.isExpired(review.expiresAt) || presenter.isExpired(review.device?.expiresAt)
            let current = presenter.snapshot.agent?.review == review &&
                (review.device == nil || presenter.snapshot.agent?.device == review.device) &&
                presenter.snapshot.agent?.selectedRequest == review.agent
            let retained = state.operation != nil || review.device?.status == .approved || review.device?.status == .confirmed
            VStack(alignment: .leading, spacing: 16) {
                VegaAgentReviewFacts(review: review)
                if let device = review.device { VegaAgentDeviceSummary(device: device) }
                if expired { VegaNotice(text: "This request has expired.") }
                if !current { VegaNotice(text: "The request changed. Load a fresh review before approving.") }
                if review.requiresUncappedAcknowledgement {
                    Toggle("I understand this access includes uncapped spending.", isOn: $acknowledged)
                        .vegakeyFont(.body).tint(.primary).padding(16)
                        .background(.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 16))
                        .disabled(presenter.isBusy || expired || !current)
                }
                if state.supportedActions.contains("approve") && !retained {
                    VegaActionButton(title: "Approve with passkey", disabled: presenter.isBusy || expired || !current ||
                                     (review.requiresUncappedAcknowledgement && !acknowledged)) {
                        presenter.perform(.native(.agent(.approve(review: review, uncappedAcknowledged: acknowledged))))
                    }
                }
                if state.supportedActions.contains("edit") && !retained {
                    VegaActionButton(title: "Edit permissions", primary: false, disabled: presenter.isBusy || expired || !current) {
                        presenter.perform(.native(.agent(.edit(review))))
                    }
                }
                VegaAgentDenialButton(presenter: presenter, state: state, device: review.device)
                if let operation = state.operation {
                    if state.supportedActions.contains("checkOperation") {
                        VegaActionButton(title: "Check connection", disabled: presenter.isBusy) {
                            presenter.perform(.native(.agent(.checkOperation(operation))))
                        }
                    }
                    if operation.canResume && state.supportedActions.contains("resumeOperation") {
                        VegaActionButton(title: "Resume retained connection", primary: false, disabled: presenter.isBusy) {
                            presenter.perform(.native(.agent(.resumeOperation(operation))))
                        }
                    }
                }
            }
        }
    }
}

@MainActor private struct VegaAgentReviewFacts: View {
    let review: VegaNativeAgentReview
    var body: some View {
        VegaCard {
            VegaSectionHeader(title: "Access summary")
            VegaDetailRow(title: "Agent", value: agentDisplay(review.agent.name))
            VegaAgentAddressRow(title: "Agent key", value: review.agent.publicKey)
            VegaAgentAddressRow(title: "Wallet", value: review.vault)
            VegaDetailRow(title: "Network", value: agentDisplay(review.network))
            VegaDivider()
            ForEach(review.summary) { row in
                VegaDetailRow(title: agentDisplay(row.title), value: agentDisplay(row.value))
                if let explanation = row.explanation { Text(agentDisplay(explanation)).vegakeyFont(.body).foregroundStyle(.secondary) }
            }
            if let expiry = review.expiresAt { VegaDetailRow(title: "Review expires", value: agentDate(expiry)) }
            DisclosureGroup("Request details") {
                VegaDetailRow(title: "Request", value: agentDisplay(review.requestId))
                VegaDetailRow(title: "Identity", value: agentDisplay(review.identityId))
            }
            VegaJSONDisclosure(title: "Complete policy", value: review.policy)
            DisclosureGroup("Exact policy bytes (Base64)") {
                VegaAgentAddressRow(title: "Policy bytes", value: review.policyBase64, compact: false)
            }
        }
    }
}

@MainActor private struct VegaAgentDeviceSummary: View {
    let device: VegaNativeAgentDevice
    var body: some View {
        VegaCard {
            VegaSectionHeader(title: "Connection request")
            VegaDetailRow(title: "Requested by", value: agentDisplay(device.sourceOrigin ?? "Origin not supplied"))
            VegaDetailRow(title: "Connection code", value: agentDisplay(device.userCode))
            VegaStatusBadge(title: device.status.rawValue)
            DisclosureGroup("Request details") {
                VegaDetailRow(title: "Request", value: agentDisplay(device.requestId))
            }
            VegaDetailRow(title: "Expires", value: agentDate(device.expiresAt))
            Text("Approve only if this code matches the connection you started.").vegakeyFont(.body)
        }
    }
}

@MainActor private struct VegaAgentDenialButton: View {
    @ObservedObject var presenter: VegaAccountPresenter
    let state: VegaNativeAgentState
    let device: VegaNativeAgentDevice?
    var body: some View {
        if let device, device.status == .awaiting, state.operation == nil, state.supportedActions.contains("deny") {
            VegaActionButton(title: "Deny connection", primary: false, disabled: presenter.isBusy) {
                presenter.perform(.native(.agent(.deny(device))))
            }
        }
    }
}

@MainActor private struct VegaAgentApprovalScreen: View {
    @ObservedObject var presenter: VegaAccountPresenter
    let request: VegaApprovalReviewRequest
    var body: some View {
        VegaPage(title: title, subtitle: agentDisplay(request.appName)) {
            VegaCard {
                VegaSectionHeader(title: "Request details")
                VegaDetailRow(title: "Requesting origin", value: agentDisplay(request.requestingOrigin))
                DisclosureGroup("Request identifier") {
                    VegaDetailRow(title: "Request", value: agentDisplay(request.requestId))
                }
                VegaDetailRow(title: "Requested account", value: agentDisplay(request.subject))
                if let identity = presenter.snapshot.identity {
                    VegaDetailRow(title: "Current account", value: agentDisplay(identity.label))
                    DisclosureGroup("Current identity") { Text(agentDisplay(identity.id)).vegakeyFont(.monospaced).textSelection(.enabled) }
                } else if let account = presenter.snapshot.account.session?.account {
                    VegaDetailRow(title: "Current account", value: agentDisplay(account.address))
                    DisclosureGroup("Current identity") { Text(agentDisplay(account.id)).vegakeyFont(.monospaced).textSelection(.enabled) }
                }
                VegaDetailRow(title: "Expires", value: agentDate(request.expiresAt))
                if let context = request.context {
                    VegaDetailRow(title: "Wallet", value: agentDisplay(context.wallet))
                    VegaDetailRow(title: "Network", value: agentDisplay(context.network))
                }
            }
            content
            if let signed = request.signedRequest { VegaJSONDisclosure(title: "Full signed request", value: signed) }
            VegaNotice(text: "Review the account, authority, and exact request before approving.")
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                let expired = presenter.isExpired(request.expiresAt)
                if expired { VegaNotice(text: "This approval request has expired.") }
                if presenter.hasIdentity {
                    if presenter.supports(.approveRequest) {
                        VegaActionButton(title: "Approve", disabled: presenter.isBusy || expired || presenter.configuration.approvalReview != request) {
                            presenter.perform(.approveRequest(request))
                        }
                    }
                } else {
                    VegaNotice(text: "Sign in before approving this request.")
                    if presenter.snapshot.auth?.supportedActions.contains("signInWithPasskey") == true {
                        VegaActionButton(title: "Sign in with passkey", disabled: presenter.isBusy || expired) {
                            presenter.perform(.native(.auth(.signInWithPasskey)), next: .approval)
                        }
                    } else if presenter.supports(.signIn) {
                        VegaActionButton(title: "Sign in", disabled: presenter.isBusy || expired) {
                            presenter.perform(.signIn, next: .approval)
                        }
                    }
                    if presenter.snapshot.auth?.supportedActions.contains("createAccountWithPasskey") == true {
                        VegaActionButton(title: "Create account with passkey", primary: false, disabled: presenter.isBusy || expired) {
                            presenter.perform(.native(.auth(.createAccountWithPasskey)), next: .approval)
                        }
                    } else if presenter.supports(.createAccount) {
                        VegaActionButton(title: "Create account", primary: false, disabled: presenter.isBusy || expired) {
                            presenter.perform(.createAccount, next: .approval)
                        }
                    }
                    if presenter.supports(.sendEmail) {
                        VegaActionButton(title: "Continue with email", primary: false, disabled: presenter.isBusy || expired) {
                            presenter.navigate(.email)
                        }
                    }
                    if !presenter.supports(.signIn) && !presenter.supports(.createAccount) && !presenter.supports(.sendEmail) &&
                        presenter.snapshot.auth?.supportedActions.contains("signInWithPasskey") != true &&
                        presenter.snapshot.auth?.supportedActions.contains("createAccountWithPasskey") != true {
                        VegaNotice(text: "Authentication is unavailable from this provider.")
                    }
                }
            }
            if presenter.supports(.denyRequest) {
                VegaActionButton(title: "Deny", primary: false, disabled: presenter.isBusy || presenter.configuration.approvalReview != request) {
                    presenter.perform(.denyRequest(request))
                }
            }
        }
    }
    private var title: String {
        switch request.content {
        case .message: return "Sign this message"
        case .action: return "Approve this action"
        case .grant: return "Allow agent access"
        }
    }
    @ViewBuilder private var content: some View {
        VegaCard {
            switch request.content {
            case .message(let message, let purpose):
                VegaDetailRow(title: "Purpose", value: agentDisplay(purpose))
                Text(agentDisplay(message)).vegakeyFont(.monospaced).textSelection(.enabled)
            case .action(let type, let resource, let parameters, let description):
                VegaDetailRow(title: "Action", value: agentDisplay(type))
                VegaDetailRow(title: "Resource", value: agentDisplay(resource))
                if let description { Text(agentDisplay(description)).textSelection(.enabled) }
                VegaJSONDisclosure(title: "All action parameters", value: parameters)
            case .grant(let agent, let policy):
                VegaDetailRow(title: "Agent", value: agentDisplay(agent.name))
                VegaDetailRow(title: "Agent identifier", value: agentDisplay(agent.id))
                VegaJSONDisclosure(title: "Agent public key", value: agent.publicKey)
                VegaJSONDisclosure(title: "Complete grant policy", value: policy)
            }
        }
    }
}

/// Keep untrusted identifiers legible without allowing invisible formatting to conceal them.
/// The clipboard always receives the full, original value used by the host.
@MainActor private struct VegaAgentAddressRow: View {
    let title: String
    let value: String
    var compact = true
    @State private var copied = false
    private var preview: String {
        if !compact { return agentDisplay(value) }
        return value.count > 14 ? agentDisplay(String(value.prefix(6))) + "…" + agentDisplay(String(value.suffix(4))) : agentDisplay(value)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !compact { Text(title).vegakeyFont(.caption).foregroundStyle(.secondary) }
            HStack(spacing: 8) {
                if compact {
                    Text(title).vegakeyFont(.caption).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                }
                Text(preview).vegakeyFont(.monospaced).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: compact ? nil : .infinity, alignment: .leading)
                Button {
                    #if canImport(UIKit)
                    UIPasteboard.general.string = value
                    copied = true
                    #elseif canImport(AppKit)
                    NSPasteboard.general.clearContents()
                    copied = NSPasteboard.general.setString(value, forType: .string)
                    #endif
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .frame(minWidth: 44, minHeight: 44)
                }.buttonStyle(.plain).accessibilityLabel(copied ? "Copied" : "Copy full " + title.lowercased())
            }
            if compact {
                DisclosureGroup("Full " + title.lowercased()) {
                    Text(agentDisplay(value)).vegakeyFont(.monospaced).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }.vegakeyFont(.caption)
            }
        }.onChange(of: value) { copied = false }
    }
}

/// Compact numbered setup steps, matching the CLI/code sequence in the account surface.
private struct VegaAgentStep: View {
    let number: String
    let title: String
    var body: some View {
        HStack(spacing: 8) {
            Text(number).vegakeyFont(.caption).fontWeight(.medium)
                .frame(width: 24, height: 24)
                .background(.primary.opacity(0.08), in: Circle())
                .accessibilityHidden(true)
            Text(title).vegakeyFont(.section).accessibilityAddTraits(.isHeader)
        }.accessibilityElement(children: .combine)
    }
}

private func agentDate(_ milliseconds: Double) -> String {
    guard milliseconds.isFinite, abs(milliseconds) < 8_640_000_000_000_000 else { return "Invalid expiry" }
    return Date(timeIntervalSince1970: milliseconds / 1000).formatted(date: .abbreviated, time: .standard)
}

/// Show invisible formatting explicitly while preserving the original request/copy/action bytes.
private func agentDisplay(_ value: String) -> String {
    value.unicodeScalars.map { scalar in
        if scalar == "\\" { return "\\\\" }
        if scalar == "\n" { return "\n" }
        if scalar.properties.generalCategory == .control || scalar.properties.generalCategory == .format ||
            scalar.value == 0x2028 || scalar.value == 0x2029 {
            return "\\u" + String(scalar.value, radix: 16).leftPadded(to: 4)
        }
        return String(scalar)
    }.joined()
}

private extension String {
    func leftPadded(to count: Int) -> String { String(repeating: "0", count: max(0, count - self.count)) + self }
}

private func agentOwnerKey<T: Encodable>(_ owner: T) -> String {
    let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
    return (try? encoder.encode(owner).base64EncodedString()) ?? "invalid-owner"
}
#endif
