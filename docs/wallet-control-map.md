# Wallet control, signatures, and grants

This maps the local program's authorization routes and the SDK's owner/grant interface. Source support does not establish deployment or device compatibility. The public guide and Mermaid diagrams are in [Owner approvals and grants](../apps/docs/content/accounts/owner-approvals-and-grants.mdx).

The wallet has an immutable root administrator and a vault PDA that holds assets and signs approved cross-program invocations (CPI). A grant authorizes another key or runtime signer to request actions from that vault. The grant does not move assets into another wallet or give the delegate the root key.

Four separate choices explain most of the apparent paths:

| Choice     | Question                                | Current options                                                                                    |
| ---------- | --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Authority  | Who may request execution?              | Root, scoped cryptographic delegate, scoped native Solana authority                          |
| Proof      | How does that authority prove control?  | ES256, ML-DSA-44, Falcon-512, Winternitz, or runtime signer privilege                              |
| Permission | What may it do?                         | Exact root action or explicit scoped policy, including full execution                  |
| Transport  | How does the program receive the proof? | Inline authorization; native routes carry an action and runtime signer |

Single versus batch execution and interactive versus unattended key custody add variants. They do not each require a new grant model.

## Current execution paths

There are three categories for main-vault authorization. The native category has wallet and program-PDA variants. Subaccount execution is an additional root-authorized route to a different vault.

| Path                                   | Enrollment and control                                                                        | Proof on every execution                                                                            | Permission                                                                     | Entry points                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| 1. Direct root                         | Immutable enrolled root; no delegate grant                                                    | Root ES256, ML-DSA-44, or Falcon-512 proof for the exact action                                     | Arbitrary compatible CPI; also root administration                             | Single `2`, batch `10`                                      |
| 2. Scoped cryptographic delegate       | Root enrolls signer plus immutable policy with `18`; delegate activates with `14`             | Active delegate's selected signature plus current policy sequence                                   | Direct transfers, trusted programs, or full execution subject to policy limits | Single `16`, batch `17`, with bound policy/control accounts |
| 3. Scoped native Solana authority      | Root binds a wallet address or program authority PDA and policy with `18`; immediately active | Actual runtime signer privilege, from a wallet transaction signature or a program's `invoke_signed` | Same scoped policy modes; execute only                                         | Single `23`, batch `24`                                     |
| Additional: subaccount                 | Root creates with `40`, enables/disables with `41`                                            | Fresh parent-root proof for exact subaccount and action                                             | Single CPI from that subaccount's separate vault                               | Execute `42`                                                |

These are signed operation kinds. Wire instructions carrying cryptographic proofs set the high bit: for example root single/batch are `130`/`138` and delegate single/batch are `144`/`145`. Native `23`/`24` have their own wire format.

Only native `23`/`24` can themselves be entered through CPI. Cryptographic root/delegate routes are top-level instructions. A program being an allowed execution target does not make it an initiating authority: a program grant must name an authority PDA that the controlling program can actually sign for.

Scoped delegates have no automatic subaccount authority. Current subaccount execution is root-only; a grant cannot simply choose a different vault.

Sources: [dispatch](../programs/vega/src/entrypoint.rs), [root dispatch](../programs/vega/src/instructions/root.rs), [signer execution](../programs/vega/src/instructions/signers.rs), [native execution](../programs/vega/src/instructions/native.rs), [subaccounts](../programs/vega/src/instructions/subaccounts.rs).

Activation is required before root execution, grant management and subaccount operations. Initialization alone does not establish readiness.

## Signature options and passkey control

| Proof option            | Root?                             | Cryptographic delegate?        | How the key is used                                                               | What the wallet verifies                                                                       |
| ----------------------- | --------------------------------- | ------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| ES256 / P-256           | Yes                               | Yes                            | Native passkey assertion, or software P-256 signer for browser sessions/agents    | Canonical immediately preceding secp256r1 precompile plus the wallet's assertion/action checks |
| ML-DSA-44               | Yes                               | Yes                            | Native credential when supported; software signer callbacks also exist            | ML-DSA signature using the stored prepared verification key                                    |
| Falcon-512              | Yes, through low-level interfaces | Yes                            | Software signer; explicit test burners or PRF-protected independent software keys | Falcon signature using the stored prepared verification key                                    |
| Winternitz              | No                                | Yes                            | Stateful software signer; durable one-time key journal, encrypted for PRF custody | Current one-time key's signature committing both the action and successor key                  |
| Native Solana authority | No                                | Separate scoped authority type | Wallet signs the transaction, or controlling program signs for its PDA            | Runtime `is_signer` for the exact enrolled address; no PQ proof                                |

The first four are program-supported cryptographic algorithms. A signer selects one verifier; there is no built-in rule requiring all three PQ algorithms together. A native authority is not a fifth signature algorithm.

Custody and verification are separate. A native ES256 passkey signs root assertions directly. A PRF-capable passkey can instead unlock an independent random ML-DSA-44 or Falcon-512 software root: the program verifies the PQ root signature, with no ES256 root fallback. PRF output encrypts the key; it does not store it or act as a wallet seed. Account-service enrollment currently remains immutable native ES256/ML-DSA-44; it does not enroll these software roots. Winternitz is delegate-only and the SDK client rejects it as a root. See [wallet root choices](../apps/docs/content/accounts/passkey-wallet-roots.mdx).

New playground protected grants select an existing discoverable RP passkey and never automatically create a credential. Capability checking is tri-state before the prompt: browser PRF true is not credential proof, false stops, and missing/inconclusive support remains unknown. The selected credential must actually return 32-byte PRF output. Prefer a hybrid phone/QR hint for unknown local provider support; QR cannot fix missing client PRF support or access an unsynced credential absent from the phone. Explicit new credential creation remains SDK opt-in. See [W3C capabilities](https://www.w3.org/TR/webauthn-3/#sctn-getClientCapabilities) and [Chrome hybrid hints](https://developer.chrome.com/blog/passkeys-updates-chrome-129).

The protector can also be the native root credential, but protection and root approval are separate operations. ES256 root plus PQ grant retains ES256 root spending and administrative authority. Ciphertext backup is independent of passkey sync; unlocked secrets temporarily enter JavaScript. Passkey-provider/protocol security and classical wrapping remain independent of PQ signatures. See the canonical [algorithm and custody boundaries](../apps/docs/content/accounts/post-quantum.mdx).

Winternitz activation and execution rotate its current key while preserving the signer record and policy. Once the signer durably reserves/burns the current key, it cannot sign another action with it, even if submission fails. A committed exact proof can be retried while the chain still has that current key. A crash after reservation but before saving the proof requires root-authorized revocation and re-enrollment. Durable state and synchronization are part of this signer contract.

Sources: [algorithm adapters](../programs/vega/src/authority.rs), [signature contracts](../apps/docs/content/accounts/signature-verification.mdx), [playground key protection](../apps/docs/content/accounts/post-quantum.mdx), [delegate creation walkthrough](../apps/docs/content/accounts/playground-pq-grants.mdx).

## What grants control

A scoped grant binds one signer record to one immutable policy and the parent wallet. Separately enrolled copies of the same public key are independent grants. Their effective authority is the union of their permissions.

| Policy mode      | Enforced limits                                                                                                                                | Boundary                                                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Direct transfers | Configured gross cumulative SOL/token budgets, selected asset/mint rules, recipient-owner rules, validity interval, optional transaction limit | General DEX/router calls are denied; explicitly unlimited asset allowances remain possible; incoming transfers do not refill budgets |
| Trusted programs | Immediate program IDs and instruction prefixes, validity interval, optional transaction limit                                                  | No financial cap; nested calls, slippage and recipients depend on target-program enforcement                                         |
| Full execution   | Validity interval and optional transaction limit                                                                                               | No restriction on assets, recipients, programs or financial exposure                                                                 |

All three modes grant execution, not root administration. One accepted batch consumes one transaction allowance. The current policy has no instruction-count allowance or recurring budget reset. Full-execution grants remain bound to policy checks, their expiry/count, and scoped revocation.

The root can revoke selected scoped grants or advance the wallet-wide scoped revocation epoch. Every delegate uses a scoped policy and participates in scoped revocation.

Revocation leaves the signer record as a tombstone until the root closes it. Closing an expired/revoked policy reclaims policy rent but leaves the signer record. Root-authorized `closeSigner` (tag 43) can then reclaim the record's rent for the vault; an active record must be revoked first, and a scoped record requires its policy to be closed. Closing does not restore execution; a replacement needs a fresh record, root approval and possession activation. Signing out, disconnecting a browser session, deleting local keys, or removing an account sign-in credential does not revoke on-chain authority. Revocation and expiry stop future wallet approvals; previously created token allowances or rights in another program can survive.

Sources: [policy parser](../programs/vega/src/permissions/policy.rs), [grant management](../programs/vega/src/permissions/mod.rs), [permission enforcement](../programs/vega/src/permissions/execute.rs), [signer cleanup](../programs/vega/src/instructions/close_signer.rs), [grant lifecycle](../apps/docs/content/accounts/grant-lifecycle.mdx).

## Grant lifecycle and execution

The public [grant lifecycle](../apps/docs/content/accounts/owner-approvals-and-grants.mdx#create-and-control-a-grant) owns the enrollment diagram and SDK walkthrough. Preparation is not authority: ML-DSA preparation builds verification state; cryptographic grants still need root enrollment and possession activation. Native grants become active with root enrollment.

Cryptographic challenges bind the program, wallet, deployment domain, expiry, operation and exact action bytes/account privileges. Unrestricted execution uses the wallet nonce. Scoped execution has a separate policy sequence and also advances the wallet nonce, so sibling grants can have independent sequences while old root spending approvals become stale. Revocation kinds `4`, `13`, `19` and `21` instead sign `ownerSequence` under `vegakey-passkey-wallet-revocation-v1`. Every successful root operation advances that sequence; delegates do not. Another root operation, including session replacement, invalidates an older revocation. Existing wallets start this sequence at zero in formerly reserved bytes `368..376`; old-domain revocations must be signed again and program/SDK clients upgraded together. Native execution checks the supplied expected policy sequence against on-chain state.

The program checks authority and applicable policy before granting the vault signer privilege for target execution. Failed CPI rolls back the transaction's action effects and replay/budget changes. Single versus batch execution changes encoding and submission, not the authority being granted. The fee payer funds the outer transaction; paying fees alone does not authorize spending from the vault.

Signer forwarding differs by path. Root single CPI permits only the vault as an inner signer (the root single-call limit is 16 unique accounts); the root batch path can forward explicitly committed actual outer signers. Scoped cryptographic/native execution permits only the vault as an inner signer, so the native grant's initiating authority is not forwarded. Root scoped enrollment also performs fixed System Program CPIs to create policy/control accounts after root verification; these set up accounts.

Sources: [single execution](../programs/vega/src/instructions/execute.rs), [batch execution](../programs/vega/src/instructions/execute_batch.rs), [scoped execution](../programs/vega/src/permissions/execute.rs), [execution and recovery](../apps/docs/content/accounts/transaction-execution.mdx).

## Product surfaces are narrower than the program

Account, CLI and playground grant creation expose subsets of portable policy support. UI labels, hosted receipts and session cookies do not themselves satisfy on-chain authorization. Use the [public owner/grant guide](../apps/docs/content/accounts/owner-approvals-and-grants.mdx), [playground creation walkthrough](../apps/docs/content/accounts/playground-pq-grants.mdx) and [execution walkthrough](../apps/docs/content/accounts/playground-pq-execution.mdx) for current product behavior and navigation.

Native wallet signing and program-PDA initiation remain different integrations: a controlling program must initiate through CPI with its actual PDA signer privilege. Generic SDK transaction preparation and Wallet Standard Ed25519 signing do not supply wallet-program authorization.

Sources: [wallet client API](../packages/sdk/src/passkey-wallet-client.ts), [account wallet grant routes](../packages/server-runtime/src/api/auth/account-wallet.ts), [transaction execution](../apps/docs/content/accounts/transaction-execution.mdx), [native wallet sessions](../apps/docs/content/accounts/native-wallet-sessions.mdx), [native grant builders](../packages/sdk/src/passkey-wallet/native-grants.ts), [provider scopes](../packages/sdk/src/accounts.ts), [hosted versus native lifecycle](../apps/docs/content/accounts/grant-lifecycle.mdx).

## Owner approvals and grants

[Owner approvals and grants](../apps/docs/content/accounts/owner-approvals-and-grants.mdx) owns the conceptual model, unified SDK interface. The unified signature-grant route requires a scoped record and does not fall back to owner approval.

The central requirement to settle is whether PQ verification is **available for delegates** or **required for every wallet authorization**:

| Intended guarantee                                                | Consequence                                                                                                                                                      |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PQ delegates controlled by a conventional owner passkey           | Current model can provide this, including PRF-unlocked software delegates. ES256 root administration and direct spending remain possible.                        |
| Every spend requires a Winternitz, Falcon-512, or ML-DSA-44 proof | ES256 root spending and native-authority execution are alternate routes that must be removed or made subject to the required PQ proof.  |
| Spending and administration both require PQ authorization         | Grant enrollment/revocation and the root path must also require PQ authority; an ES256 owner that can replace grants remains part of the authorization boundary. |

The source currently verifies the selected authority's proof; it does not require the conjunction of an owner passkey signature and a PQ delegate signature for each execution. Passkey PRF unlock is key protection in the browser, not that on-chain two-proof rule.
