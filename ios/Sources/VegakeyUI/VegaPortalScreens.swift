import SwiftUI

@MainActor
struct VegaPortalScreens: View {
    @ObservedObject var presenter: VegaAccountPresenter
    @State private var editingName = false
    @State private var name = ""
    @State private var editingEmail = false
    @State private var email = ""
    @State private var code = ""
    @State private var editingPassword = false
    @State private var currentPassword = ""
    @State private var newPassword = ""
    @State private var confirmation = ""
    @State private var removingPasskey: VegaNativePortalPasskeyReview?
    @State private var grantReview: VegaNativePortalGrantReview?
    @State private var confirmingRevocation = false
    @State private var grantFilter = "all"
    @State private var historySelection: VegaNativePortalHistoryEntry?
    @State private var historyAccountId: String?
    @State private var historyCheckedAt: Double?

    private var portal: VegaNativePortalState? { presenter.snapshot.portal }
    private var identity: VegaNativePortalIdentity? { portal?.identity }
    private var accountId: String { identity?.accountId ?? "" }
    private var busy: Bool { presenter.isBusy }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch presenter.screen {
            case .profile: profile
            case .passkeys: passkeys
            case .grants: grants
            case .grantDetails: grantDetails
            case .history: history
            case .historyDetails: historyDetails
            default: profile
            }
        }
        .onChange(of: presenter.snapshot.contextId) { clearLocalState() }
        .onChange(of: accountId) { clearLocalState() }
        .onChange(of: presenter.screen) { _, screen in
            if screen != .profile { clearSecrets(); editingPassword = false }
            if screen != .grantDetails { confirmingRevocation = false }
            if screen != .passkeys { removingPasskey = nil }
        }
        .onDisappear { clearLocalState() }
    }

    private func supports(_ name: VegaNativePortalAction.Name) -> Bool {
        portal?.supportedActions.contains(name.rawValue) == true
    }

    private func perform(_ action: VegaNativePortalAction) {
        guard !busy, let portal,
              action.isCurrent(in: portal, contextId: presenter.snapshot.contextId, identityId: accountId,
                               isExpired: presenter.isExpired) else { return }
        presenter.perform(.native(.portal(action)))
    }

    @ViewBuilder private var feedback: some View {
        if let message = portal?.notice { VegaNotice(text: message) }
        if let message = portal?.error { VegaNotice(text: message) }
        if let message = presenter.error, message != portal?.error { VegaNotice(text: message) }
        if busy { ProgressView("Updating account…") }
    }

    @ViewBuilder private var portalAvailability: some View {
        if let portal {
            if portal.phase != .available { phaseNotice(portal.phase, subject: "Account settings") }
        } else {
            VegaNotice(text: "Account settings are unavailable from this provider.")
        }
        if identity == nil { VegaNotice(text: "Sign in to your account to manage these settings.") }
    }

    private var profile: some View {
        VegaPage(title: "Account settings", subtitle: "Manage your profile and sign-in methods.") {
            VegaBackButton(presenter: presenter)
            feedback
            portalAvailability
            if let identity {
                profileCard(identity)
                VegaDivider()
                emailCard(identity)
                if identity.email != nil && supports(.changePassword) {
                    VegaDivider()
                    passwordCard
                }
                VegaDivider()
                VStack(alignment: .leading, spacing: 16) {
                    VegaSectionHeader(title: "Security and activity")
                    VegaActionButton(title: "Manage passkeys", systemImage: "key", primary: false) {
                        presenter.navigate(.passkeys)
                    }
                    VegaActionButton(title: "On-chain grants", systemImage: "checkmark.shield", primary: false) {
                        presenter.navigate(.grants)
                    }
                    if presenter.snapshot.agent != nil {
                        VegaActionButton(title: "Connected agents", systemImage: "person.2", primary: false) {
                            presenter.navigate(.agents)
                        }
                    }
                    if portal?.history != nil || supports(.refreshHistory) {
                        VegaActionButton(title: "Transaction history", systemImage: "clock", primary: false) {
                            presenter.navigate(.history)
                        }
                    }
                }
                refreshButton(.refreshProfile, action: .refreshProfile(expectedAccountId: identity.accountId))
            }
        }
    }

    private func profileCard(_ identity: VegaNativePortalIdentity) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 16) {
                VegaSectionHeader(title: "Profile")
                if !editingName && supports(.updateProfile) {
                    VegaActionButton(title: "Edit profile", primary: false, disabled: busy) {
                        name = identity.name; editingName = true
                    }
                }
            }
            DisclosureGroup("Account identity") {
                VegaDetailRow(title: "Account ID", value: identity.accountId).padding(.top, 8)
            }
            if editingName && supports(.updateProfile) {
                TextField("Name", text: $name).textFieldStyle(VegaInputStyle()).disabled(busy)
                    .accessibilityLabel("Profile name")
                VegaActionButton(title: "Save changes", disabled: busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || name.trimmingCharacters(in: .whitespacesAndNewlines) == identity.name) {
                    perform(.updateProfile(expectedAccountId: identity.accountId, name: name.trimmingCharacters(in: .whitespacesAndNewlines)))
                }
                VegaActionButton(title: "Cancel editing", primary: false, disabled: busy) { editingName = false; name = "" }
            } else {
                VegaDetailRow(title: "Name", value: identity.name.isEmpty ? "No name set" : identity.name)
            }
        }
    }

    private func emailCard(_ identity: VegaNativePortalIdentity) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("Email", systemImage: "envelope").vegakeyFont(.section)
            if let linked = identity.email {
                VegaDetailRow(title: "Email address", value: linked)
                Text("Sign in with an email verification code.").vegakeyFont(.caption).foregroundStyle(.secondary)
            } else if let challenge = portal?.emailChallenge {
                VegaDetailRow(title: "Verification email", value: challenge.email)
                if presenter.isExpired(challenge.expiresAt) { VegaNotice(text: "This verification code has expired. Request a new code.") }
                TextField("Verification code", text: $code).textFieldStyle(VegaInputStyle())
                    .textContentType(.oneTimeCode).disabled(busy).accessibilityLabel("Email verification code")
                if supports(.verifyEmailLink) {
                    VegaActionButton(title: "Verify email", disabled: busy || presenter.isExpired(challenge.expiresAt) || !validCode(code, length: challenge.codeLength)) {
                        let submitted = code; code = ""
                        perform(.verifyEmailLink(expectedAccountId: identity.accountId, challengeId: challenge.id, email: challenge.email, code: submitted))
                    }
                }
                if supports(.startEmailLink) {
                    VegaActionButton(title: "Resend code", primary: false, disabled: busy || (challenge.resendAllowedAt.map { !presenter.isExpired($0) } ?? false)) {
                        code = ""
                        perform(.startEmailLink(expectedAccountId: identity.accountId, email: challenge.email))
                    }
                }
            } else if editingEmail && supports(.startEmailLink) && supports(.verifyEmailLink) {
                TextField("Email address", text: $email).textFieldStyle(VegaInputStyle())
                    .portalEmailContentType().disabled(busy).accessibilityLabel("Email address to add")
                VegaActionButton(title: "Send verification code", disabled: busy || !validEmail) {
                    perform(.startEmailLink(expectedAccountId: identity.accountId, email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()))
                }
                VegaActionButton(title: "Cancel adding email", primary: false, disabled: busy) { editingEmail = false; email = ""; code = "" }
            } else {
                Text("Add an email to sign in with a verification code.")
                if supports(.startEmailLink) && supports(.verifyEmailLink) {
                    VegaActionButton(title: "Add email", primary: false, disabled: busy) { editingEmail = true }
                }
            }
        }
    }

    private var passwordCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            VegaSectionHeader(title: "Email and password")
            if editingPassword {
                SecureField("Current password", text: $currentPassword).textContentType(.password)
                    .textFieldStyle(VegaInputStyle()).disabled(busy)
                SecureField("New password", text: $newPassword).portalNewPasswordContentType()
                    .textFieldStyle(VegaInputStyle()).disabled(busy)
                SecureField("Confirm new password", text: $confirmation).portalNewPasswordContentType()
                    .textFieldStyle(VegaInputStyle()).disabled(busy)
                Text("Use 8–128 characters. Changing your password signs out your other sessions.")
                    .vegakeyFont(.caption).foregroundStyle(.secondary)
                if !confirmation.isEmpty && newPassword != confirmation { VegaNotice(text: "Passwords don’t match.") }
                VegaActionButton(title: "Save password", disabled: busy || currentPassword.isEmpty || newPassword.count < 8 || newPassword.count > 128 || newPassword != confirmation) {
                    let action = VegaNativePortalAction.changePassword(expectedAccountId: accountId, currentPassword: currentPassword, newPassword: newPassword)
                    clearSecrets()
                    perform(action)
                }
                VegaActionButton(title: "Cancel password change", primary: false, disabled: busy) {
                    clearSecrets(); editingPassword = false
                }
            } else {
                VegaActionButton(title: "Change password", primary: false, disabled: busy) { editingPassword = true }
            }
        }
    }

    private var passkeys: some View {
        VegaPage(title: "Passkeys", subtitle: "Manage the passkeys that secure your account and wallet.") {
            back(to: .profile, title: "Back to account settings")
            feedback
            portalAvailability
            if let identity, let state = portal?.passkeys {
                phaseNotice(state.phase, subject: "Passkeys")
                if let error = state.error { VegaNotice(text: error) }
                if let recovery = state.recovery {
                    VegaNotice(text: recovery.message)
                    if supports(.resumePasskeySetup) {
                        VegaActionButton(title: "Finish wallet setup", disabled: busy) {
                            perform(.resumePasskeySetup(expectedAccountId: identity.accountId, operationId: recovery.operationId, credentialId: recovery.credentialId))
                        }
                    }
                }
                if state.phase == .available {
                    if !state.canManage && state.keys.contains(where: \.isMain) {
                        VegaNotice(text: "Verify your main passkey to add or remove passkeys.")
                    }
                    if state.keys.isEmpty { VegaNotice(text: "No passkeys yet. Add a passkey to sign in with your device.") }
                    VegaSectionHeader(title: "Your passkeys")
                    VStack(alignment: .leading, spacing: 16) {
                        ForEach(state.keys) { key in
                            passkeyCard(key, identity: identity, state: state)
                            VegaDivider()
                        }
                    }
                    if supports(.addPasskey) {
                        VegaActionButton(title: "Add passkey", systemImage: "plus", disabled: busy || !state.canManage || state.recovery != nil) {
                            perform(.addPasskey(expectedAccountId: identity.accountId))
                        }
                    }
                    if supports(.addHybridPasskey) {
                        VegaActionButton(title: "Add phone passkey", systemImage: "iphone", primary: false, disabled: busy || !state.canManage || state.recovery != nil) {
                            perform(.addHybridPasskey(expectedAccountId: identity.accountId))
                        }
                    }
                }
                refreshButton(.refreshPasskeys, action: .refreshPasskeys(expectedAccountId: identity.accountId))
            }
        }
    }

    private func passkeyCard(_ key: VegaNativePortalPasskey, identity: VegaNativePortalIdentity, state: VegaNativePortalPasskeys) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 16) {
                Image(systemName: "key").vegakeyFont(.section)
                    .frame(width: 40, height: 40)
                    .background(.primary.opacity(0.04), in: Circle())
                VStack(alignment: .leading, spacing: 8) {
                    Text(key.name).vegakeyFont(.section)
                    if let provider = key.authenticatorName {
                        Text(provider).vegakeyFont(.caption).foregroundStyle(.secondary)
                    }
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { passkeyBadges(key) }
                        VStack(alignment: .leading, spacing: 8) { passkeyBadges(key) }
                    }
                }
            }
            VegaDetailRow(title: "Last used", value: key.lastUsedAt.map(date) ?? "Not recorded")
            DisclosureGroup("Passkey details") {
                VStack(alignment: .leading, spacing: 8) {
                    VegaDetailRow(title: "Credential ID", value: key.id)
                    if let aaguid = key.aaguid { VegaDetailRow(title: "AAGUID", value: aaguid) }
                    if let type = key.deviceType { VegaDetailRow(title: "Device type", value: type) }
                    if let backedUp = key.backedUp { VegaDetailRow(title: "Backed up", value: backedUp ? "Yes" : "No") }
                    if !key.transports.isEmpty { VegaDetailRow(title: "Transports", value: key.transports.joined(separator: ", ")) }
                    VegaDetailRow(title: "Created", value: date(key.createdAt))
                    if let verified = key.lastVerifiedAt { VegaDetailRow(title: "Last verified", value: date(verified)) }
                }.padding(.top, 8)
            }
            if supports(.verifyPasskey) {
                VegaActionButton(title: "Verify", primary: false, disabled: busy || state.recovery != nil) {
                    perform(.verifyPasskey(.init(contextId: presenter.snapshot.contextId, identity: identity, passkey: key)))
                }.accessibilityLabel("Verify \(key.name)")
            }
            if supports(.removePasskey) && key.removable && !key.isMain && state.canManage {
                if let review = removingPasskey, review.passkey.id == key.id {
                    VegaNotice(text: "Remove this passkey? Fresh approval from your main passkey is required.")
                    VegaDetailRow(title: "Credential to remove", value: review.passkey.id)
                    if review.passkey != key || review.identity != identity || review.contextId != presenter.snapshot.contextId {
                        VegaNotice(text: "This passkey changed. Cancel and review it again before removing it.")
                    }
                    VegaActionButton(title: "Use passkey to remove", disabled: busy || state.recovery != nil || review.passkey != key || review.identity != identity || review.contextId != presenter.snapshot.contextId) {
                        perform(.removePasskey(review))
                    }
                    VegaActionButton(title: "Cancel removal", primary: false, disabled: busy) { removingPasskey = nil }
                } else {
                    VegaActionButton(title: "Remove", primary: false, disabled: busy || state.recovery != nil) {
                        removingPasskey = .init(contextId: presenter.snapshot.contextId, identity: identity, passkey: key)
                    }.accessibilityLabel("Remove \(key.name)")
                }
            }
        }
    }

    @ViewBuilder private func passkeyBadges(_ key: VegaNativePortalPasskey) -> some View {
        if key.isMain { VegaStatusBadge(title: "Main passkey") }
        if key.isCurrent { VegaStatusBadge(title: "Current passkey") }
    }

    private var grants: some View {
        VegaPage(title: "On-chain grants", subtitle: "Permissions granted to apps and agents by this wallet.") {
            back(to: .profile, title: "Back to account settings")
            feedback
            portalAvailability
            if let state = portal?.grants, state.accountId == accountId, !accountId.isEmpty {
                phaseNotice(state.phase, subject: "On-chain grants")
                if let error = state.error { VegaNotice(text: error) }
                if let operation = state.pendingOperationId { VegaNotice(text: "Grant operation pending: \(operation). Refresh to check its result before starting another revocation.") }
                if state.phase == .available, let wallet = state.wallet {
                    bindingCard(wallet, state: state)
                    Picker("Grant status", selection: $grantFilter) {
                        Text("All statuses").tag("all")
                        ForEach(VegaNativePortalGrantStatus.allCases, id: \.rawValue) { status in
                            Text(statusLabel(status)).tag(status.rawValue)
                        }
                    }.pickerStyle(.menu).accessibilityLabel("Filter grants by status")
                    let visible = state.grants.filter { grantFilter == "all" || $0.status.rawValue == grantFilter }
                    if state.grants.isEmpty { VegaNotice(text: "No grants yet. Permissions you grant to apps and agents will appear here.") }
                    else if visible.isEmpty { VegaNotice(text: "No grants match this status.") }
                    ForEach(visible) { grant in
                        VegaCard {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(permissionLabel(grant.mode)).vegakeyFont(.section)
                                VegaStatusBadge(title: statusLabel(grant.status))
                            }
                            switch grant.revision.authority {
                            case .cryptographic(let algorithm): VegaDetailRow(title: "Signing", value: algorithm)
                            case .native: VegaDetailRow(title: "Signing", value: "Solana authority")
                            }
                            VegaDetailRow(title: "Created", value: grant.createdAt.map(date) ?? "Unavailable")
                            VegaDetailRow(title: "Expires", value: chainDate(grant.validUntil))
                            VegaActionButton(title: "View grant details", primary: false, disabled: busy) {
                                grantReview = .init(contextId: presenter.snapshot.contextId, accountId: state.accountId, wallet: wallet, observedSlot: state.observedSlot, grant: grant)
                                confirmingRevocation = false
                                presenter.navigate(.grantDetails)
                            }
                        }
                    }
                } else if state.phase == .available {
                    VegaNotice(text: "The wallet binding is unavailable. Refresh to load verified grants.")
                }
            } else if portal?.grants != nil {
                VegaNotice(text: "The grants belong to a different account. Refresh to load this account’s grants.")
            } else { VegaNotice(text: "On-chain grants are unavailable from this provider.") }
            if !accountId.isEmpty { refreshButton(.refreshGrants, action: .refreshGrants(expectedAccountId: accountId)) }
        }
    }

    private var grantDetails: some View {
        VegaPage(title: "Grant permissions", subtitle: "Review the exact on-chain permission before revoking it.") {
            back(to: .grants, title: "Back to grants")
            feedback
            if let review = grantReview, review.contextId == presenter.snapshot.contextId, review.accountId == accountId {
                grantDetailCard(review)
                if !grantIsCurrent(review) { VegaNotice(text: "This grant or wallet binding changed. Return to grants and open its current details before revoking it.") }
                if let error = portal?.grants?.error { VegaNotice(text: error) }
                if supports(.revokeGrant) && review.grant.status != .revoked && grantIsCurrent(review) {
                    if confirmingRevocation {
                        VegaCard {
                            Text("Revoke this exact grant?").vegakeyFont(.section)
                            VegaDetailRow(title: "Grant ID", value: review.grant.revision.grantId)
                            VegaAddressRow(title: "Policy address", value: review.grant.revision.policyAddress)
                            VegaDetailRow(title: "Policy version", value: review.grant.revision.policyVersion)
                            VegaDetailRow(title: "Policy hash", value: review.grant.revision.policyHash)
                            Text("Your main passkey must approve this revocation. Any lasting approvals granted by the delegate may survive revocation.")
                            VegaActionButton(title: "Use passkey to revoke", disabled: busy || portal?.grants?.pendingOperationId != nil || !grantIsCurrent(review)) {
                                perform(.revokeGrant(review))
                                confirmingRevocation = false
                            }
                            VegaActionButton(title: "Cancel revocation", primary: false, disabled: busy) { confirmingRevocation = false }
                        }
                    } else {
                        VegaActionButton(title: "Revoke with passkey", disabled: busy || portal?.grants?.pendingOperationId != nil) { confirmingRevocation = true }
                    }
                }
            } else { VegaNotice(text: "Open a grant from the current account’s list to review its exact permissions.") }
        }
    }

    private func grantDetailCard(_ review: VegaNativePortalGrantReview) -> some View {
        let grant = review.grant
        let revision = grant.revision
        return VegaCard {
            VegaSectionHeader(title: "Reviewed permissions")
            VegaStatusBadge(title: statusLabel(grant.status))
            VegaDetailRow(title: "Permission mode", value: permissionLabel(grant.mode))
            switch revision.authority {
            case .cryptographic(let algorithm):
                VegaAddressRow(title: "Delegate", value: revision.signerAddress)
                VegaDetailRow(title: "Algorithm", value: algorithm)
            case .native(let address):
                VegaAddressRow(title: "Authority address", value: address)
                VegaDetailRow(title: "Signing", value: "Solana authority")
            }
            VegaDetailRow(title: "Created", value: grant.createdAt.map(date) ?? "Unavailable")
            VegaDetailRow(title: "Starts", value: chainDate(grant.validFrom))
            VegaDetailRow(title: "Expires", value: chainDate(grant.validUntil))
            VegaDetailRow(title: "Transactions remaining", value: grant.remainingTransactions ?? "Unlimited")
            VegaDivider()
            VegaSectionHeader(title: "Policy summary")
            if grant.mode == "trusted-programs" || grant.mode == "full-execution" {
                VegaDetailRow(title: "Financial cap", value: "No financial cap")
                Text(grant.mode == "trusted-programs"
                     ? "Vault signing for matching programs and instruction prefixes. Nested calls and lasting approvals have no financial cap."
                     : "Full spending execution with vault signing authority. Lasting approvals can survive expiry or revocation.")
                    .vegakeyFont(.body).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(grant.details) { detail in
                VegaDetailRow(title: detail.title, value: detail.value)
                if let explanation = detail.explanation { Text(explanation).vegakeyFont(.caption).foregroundStyle(.secondary) }
            }
            DisclosureGroup("Exact permission details") {
                VStack(alignment: .leading, spacing: 16) {
                    VegaDetailRow(title: "Account ID", value: review.accountId)
                    VegaAddressRow(title: "Wallet", value: review.wallet.walletAddress)
                    VegaDetailRow(title: "Network", value: review.wallet.network.rawValue)
                    VegaAddressRow(title: "Vault", value: review.wallet.vaultAddress)
                    VegaAddressRow(title: "Program", value: review.wallet.programAddress)
                    VegaDetailRow(title: "Genesis hash", value: review.wallet.genesisHash)
                    if let slot = review.observedSlot { VegaDetailRow(title: "Observed slot at review", value: slot) }
                    VegaDetailRow(title: "Signer status", value: grant.signerStatus)
                    VegaDetailRow(title: "Grant status", value: grant.grantStatus)
                    VegaDetailRow(title: "Grant ID", value: revision.grantId)
                    VegaAddressRow(title: "Signer address", value: revision.signerAddress)
                    VegaAddressRow(title: "Policy address", value: revision.policyAddress)
                    VegaAddressRow(title: "Control address", value: revision.controlAddress)
                    VegaDetailRow(title: "Policy version", value: revision.policyVersion)
                    VegaDetailRow(title: "Policy hash", value: revision.policyHash)
                    VegaDetailRow(title: "Valid from (Unix seconds)", value: grant.validFrom)
                    VegaDetailRow(title: "Valid until (Unix seconds)", value: grant.validUntil)
                    VegaDetailRow(title: "Sequence", value: revision.sequence)
                    VegaDetailRow(title: "Enrollment epoch", value: revision.enrollmentEpoch)
                    VegaDetailRow(title: "Control epoch", value: revision.controlEpoch)
                    VegaDetailRow(title: "Wallet nonce", value: revision.walletNonce)
                    VegaDetailRow(title: "Native amount remaining (lamports)", value: grant.remainingNative)
                    ForEach(Array(grant.remainingTokens.enumerated()), id: \.offset) { index, amount in
                        VegaDetailRow(title: "Token rule \(index + 1) remaining (base units)", value: amount)
                        if grant.tokenDecimals.indices.contains(index), let decimals = grant.tokenDecimals[index] {
                            VegaDetailRow(title: "Token rule \(index + 1) decimals", value: String(decimals))
                        }
                    }
                    VegaJSONDisclosure(title: "Full decoded policy", value: grant.policy)
                    DisclosureGroup("Exact policy bytes (Base64)") {
                        VegaCopyValue(value: revision.policyBase64, label: "Copy policy bytes")
                    }
                }.padding(.top, 16)
            }
        }
    }

    private func grantIsCurrent(_ review: VegaNativePortalGrantReview) -> Bool {
        guard let portal else { return false }
        return review.isCurrent(in: portal, contextId: presenter.snapshot.contextId)
    }

    private func bindingCard(_ wallet: VegaNativePortalWalletBinding, state: VegaNativePortalGrants) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            VegaAddressRow(title: "Wallet", value: wallet.walletAddress)
            VegaDetailRow(title: "Network", value: wallet.network.rawValue)
            if let checked = state.checkedAt { VegaDetailRow(title: "Checked", value: date(checked)) }
            DisclosureGroup("Verified wallet binding") {
                VStack(alignment: .leading, spacing: 8) {
                    VegaAddressRow(title: "Vault", value: wallet.vaultAddress)
                    VegaAddressRow(title: "Program", value: wallet.programAddress)
                    VegaDetailRow(title: "Genesis hash", value: wallet.genesisHash)
                    if let slot = state.observedSlot { VegaDetailRow(title: "Observed slot", value: slot) }
                    if let time = state.chainTime { VegaDetailRow(title: "Chain time (Unix seconds)", value: time) }
                    if let version = state.permissionVersion { VegaDetailRow(title: "Permission version", value: version) }
                }.padding(.top, 8)
            }
        }
    }

    private var history: some View {
        VegaPage(title: "Transaction history", subtitle: "Approvals recorded for this account.") {
            back(to: .profile, title: "Back to account settings")
            feedback
            portalAvailability
            if let state = portal?.history, state.accountId == accountId, !accountId.isEmpty {
                phaseNotice(state.phase, subject: "Transaction history")
                if let error = state.error { VegaNotice(text: error) }
                if state.phase == .available {
                    if let checked = state.checkedAt { VegaDetailRow(title: "History checked", value: date(checked)) }
                    if state.entries.isEmpty { VegaNotice(text: "No transactions recorded for this account.") }
                    ForEach(state.entries) { entry in
                        VegaCard {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(historyTitle(entry)).vegakeyFont(.section)
                                VegaStatusBadge(title: entry.status.rawValue.capitalized)
                            }
                            VegaDetailRow(title: "Application", value: entry.origin)
                            VegaAddressRow(title: "Wallet", value: entry.walletAddress)
                            VegaDetailRow(title: "Network", value: entry.network.rawValue)
                            VegaDetailRow(title: "Approved", value: date(entry.approvedAt))
                            if let amount = entry.amountLamports { VegaDetailRow(title: "Amount (lamports)", value: amount) }
                            VegaActionButton(title: "View transaction details", primary: false, disabled: busy) {
                                historySelection = entry; historyAccountId = state.accountId; historyCheckedAt = state.checkedAt
                                presenter.navigate(.historyDetails)
                            }
                        }
                    }
                }
            } else if portal?.history != nil {
                VegaNotice(text: "Refresh to load this account’s transaction history.")
            } else { VegaNotice(text: "Transaction history is unavailable from this provider.") }
            if !accountId.isEmpty { refreshButton(.refreshHistory, action: .refreshHistory(expectedAccountId: accountId)) }
        }
    }

    private var historyDetails: some View {
        VegaPage(title: "Transaction details") {
            back(to: .history, title: "Back to transaction history")
            feedback
            if let entry = historySelection, historyAccountId == accountId, !accountId.isEmpty {
                VegaCard {
                    VegaSectionHeader(title: historyTitle(entry))
                    VegaStatusBadge(title: entry.status.rawValue.capitalized)
                    VegaDivider()
                    VegaSectionHeader(title: "Breakdown")
                    Text(entry.kind == .solTransfer
                         ? "You approved this exact SOL transfer to the recipient shown below."
                         : "You approved connecting this account to the wallet shown below.")
                        .vegakeyFont(.body).foregroundStyle(.secondary)
                    VegaDetailRow(title: "Record ID", value: entry.id)
                    VegaDetailRow(title: "Application", value: entry.origin)
                    VegaAddressRow(title: "Wallet", value: entry.walletAddress)
                    VegaDetailRow(title: "Network", value: entry.network.rawValue)
                    if let recipient = entry.recipient { VegaAddressRow(title: "Recipient", value: recipient) }
                    if let amount = entry.amountLamports { VegaDetailRow(title: "Exact amount (lamports)", value: amount) }
                    if let signature = entry.signature {
                        VegaAddressRow(title: "Transaction signature", value: signature)
                    }
                    if let url = entry.explorerURL, ["https", "http"].contains(url.scheme?.lowercased() ?? "") {
                        Link("View in explorer", destination: url)
                    }
                    VegaDivider()
                    VegaSectionHeader(title: "History")
                    VegaDetailRow(title: "Approval recorded", value: date(entry.approvedAt))
                    VegaDetailRow(title: "Status at review", value: entry.status.rawValue.capitalized)
                    if let checked = historyCheckedAt { VegaDetailRow(title: "History checked", value: date(checked)) }
                    ForEach(entry.details) { detail in
                        VegaDetailRow(title: detail.title, value: detail.value)
                        if let explanation = detail.explanation { Text(explanation).vegakeyFont(.caption).foregroundStyle(.secondary) }
                    }
                }
            } else { VegaNotice(text: "Open a transaction from this account’s history to review its details.") }
        }
    }

    @ViewBuilder private func refreshButton(_ name: VegaNativePortalAction.Name, action: VegaNativePortalAction) -> some View {
        if supports(name) {
            VegaActionButton(title: "Refresh", systemImage: "arrow.clockwise", primary: false, disabled: busy) { perform(action) }
        }
    }

    private func back(to screen: VegaNativeScreen, title: String) -> some View {
        VegaActionButton(title: title, systemImage: "chevron.left", primary: false, disabled: busy) { presenter.navigate(screen) }
    }

    @ViewBuilder private func phaseNotice(_ phase: VegaNativePortalPhase, subject: String) -> some View {
        switch phase {
        case .loading: ProgressView("Loading \(subject.lowercased())…")
        case .unavailable: VegaNotice(text: "\(subject) are unavailable from this provider.")
        case .unbound: VegaNotice(text: "This account has no wallet binding. Finish wallet setup to read on-chain permissions.")
        case .pending: VegaNotice(text: "Wallet setup is pending. Permissions will be available after setup finishes.")
        case .error: EmptyView() // The host supplies the actual error; never replace it with invented details.
        case .available: EmptyView()
        }
    }

    private func permissionLabel(_ mode: String) -> String {
        mode.replacingOccurrences(of: "-", with: " ").capitalized
    }
    private func statusLabel(_ status: VegaNativePortalGrantStatus) -> String {
        status.rawValue.replacingOccurrences(of: "-", with: " ").capitalized
    }
    private func historyTitle(_ entry: VegaNativePortalHistoryEntry) -> String {
        entry.kind == .solTransfer ? "SOL transfer" : "Wallet connection"
    }
    // Date formatting is presentation only; authorization retains the exact integer strings.
    private func chainDate(_ seconds: String) -> String {
        guard let value = Double(seconds), value.isFinite, abs(value) <= 8.64e12 else {
            return "\(seconds) Unix seconds"
        }
        return date(value * 1000)
    }
    private func date(_ milliseconds: Double) -> String {
        guard milliseconds.isFinite, abs(milliseconds) <= 8.64e15 else { return "Date unavailable" }
        return Date(timeIntervalSince1970: milliseconds / 1000).formatted(date: .abbreviated, time: .shortened)
    }
    private var validEmail: Bool {
        let value = email.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.contains("@") && !value.contains(where: \.isWhitespace)
    }
    private func validCode(_ value: String, length: Int) -> Bool {
        length > 0 && value.utf8.count == length && value.utf8.allSatisfy { $0 >= 48 && $0 <= 57 }
    }
    private func clearSecrets() { currentPassword = ""; newPassword = ""; confirmation = ""; code = "" }
    private func clearLocalState() {
        clearSecrets(); name = ""; email = ""; editingName = false; editingEmail = false; editingPassword = false
        removingPasskey = nil; grantReview = nil; confirmingRevocation = false; grantFilter = "all"
        historySelection = nil; historyAccountId = nil; historyCheckedAt = nil
    }
}

private extension View {
    @ViewBuilder func portalEmailContentType() -> some View {
        #if os(iOS)
        textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
        #else
        self
        #endif
    }
    @ViewBuilder func portalNewPasswordContentType() -> some View {
        #if os(iOS)
        textContentType(.newPassword)
        #else
        self
        #endif
    }
}
