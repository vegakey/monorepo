/** Codama AST for the current Rust byte parsers. This program uses fixed little-endian bytes, not Anchor. */
import * as c from "codama";
export const SCHEMA_PLACEHOLDER = "VegakeyWireSchema11111111111111111111111111";
// Protocol facts shared by schema construction and deterministic client adaptations.
// Keep this independent from the runtime SDK and its crypto implementations.
export const PROTOCOL_ALGORITHMS = {
	mlDsa: {
		id: 0,
		suffix: "MlDsa",
		keySize: 1312,
		signatureSize: 2420,
		initializationTag: 7,
		accountName: "wallet",
		walletSize: 20928,
		originMode: 1,
	},
	es256: {
		id: 1,
		suffix: "Es256",
		keySize: 33,
		signatureSize: 64,
		initializationTag: 8,
		accountName: "wallet",
		walletSize: 20928,
		originMode: 1,
	},
	falcon512: {
		id: 2,
		suffix: "Falcon512",
		keySize: 897,
		signatureSize: 666,
		initializationTag: 11,
		accountName: "falconWallet",
		walletSize: 1440,
		originMode: 1,
	},
} as const;
// Delegate metadata must never widen root initialization or root authorization APIs.
export const DELEGATE_ALGORITHMS = {
	...PROTOCOL_ALGORITHMS,
	winternitz: { id: 3, suffix: "Winternitz", keySize: 41, signatureSize: 890 },
} as const;
// Runtime transaction/CPI signers have no cryptographic root or WebAuthn envelope.
export const NATIVE_AUTHORITY = { id: 4, suffix: "Native", keySize: 32, signerSize: 416 } as const;
const algorithms = Object.values(PROTOCOL_ALGORITHMS);
const delegateAlgorithms = Object.values(DELEGATE_ALGORITHMS);
const num = (format: "u8" | "u16" | "u64" | "i64") => c.numberTypeNode(format);
const raw = (size?: number) =>
	size === undefined ? c.bytesTypeNode() : c.fixedSizeTypeNode(c.bytesTypeNode(), size);
const field = (name: string, type: c.TypeNode, docs?: string) =>
	c.structFieldTypeNode({ name, type, ...(docs === undefined ? {} : { docs }) });
const arg = (name: string, type: c.TypeNode, docs?: string) =>
	c.instructionArgumentNode({ name, type, ...(docs === undefined ? {} : { docs }) });
const account = (name: string, isWritable = false, isSigner = false) =>
	c.instructionAccountNode({ name, isWritable, isSigner });
const wallet = account("wallet", true);
const revocationDocs =
	" Revocation tags13/19/21 authorize wallet.ownerSequence under challenge domain vegakey-passkey-wallet-revocation-v1. All successful root operations advance ownerSequence. Delegate activity does not. Every execution still advances the current global wallet nonce; events report that global nonce. Pre-upgrade revocation approvals must be signed again.";
const rootDocs =
	"Caller supplies remaining accounts explicitly: execution uses vault then executable target then exactly the signed action accounts in order. Vault outer writability must cover the signed action.  For ES256 append the canonical readonly Instructions sysvar LAST, after every existing account. Prepend the canonical secp256r1 verifier immediately before this instruction. No remaining accounts for ML-DSA or Falcon activation." +
	revocationDocs;
const permissionDocs =
	"Root-only permission management. Inline tag146 (signed kind18) atomically enrolls signer and immutable policy (algorithm enrollment identity; ML-DSA uses prior unsigned prepare15 and exact64-byte identity); only this authorization allows action <=4096. Inline tag147 remaining accounts are sorted signerW/policyW pairs. Inline tag148 remaining accounts are sorted signerRO/policyW pairs then refundW. Append root ES256 Instructions sysvar last when needed. Inline tags144/145 (signed kinds16/17) require policyW/controlRO after signer and before vault; unscoped records are rejected. Scoped nonce is policy sequence. PDA derivation, policy hash and parent identity must be checked with the SDK/runtime." +
	revocationDocs;
const subaccountDocs =
	"Root-only subaccount management and execution. Create requires the subaccount record keypair signer. Actions bind the subaccount address. Execution remaining accounts follow the readonly subaccount: subaccount vault then executable target then exactly the signed CPI account metas. Only the subaccount vault may be the synthesized CPI signer. For root ES256 append the canonical readonly Instructions sysvar LAST and prepend its verifier immediately before this instruction. Supply the runtime program address explicitly.";
const signerDocs =
	"Additional signer records have immutable enrollment identities and execute-only authority. Winternitz marker3 rotates its current key on successful activation and execution; supply signer writable for 16/17 and their inline forms. Only root may enroll a scoped grant, revoke or close. Activation proves the pending signer key. All consume the wallet nonce and bind the full action including signer address. For ES256 append canonical readonly Instructions sysvar LAST and prepend its verifier immediately before this instruction. Execution remaining accounts follow signer: vault then target/action accounts or batch table." +
	revocationDocs;
const closeSignerDocs =
	"Root-only signer-record cleanup. Closes the record and refunds all of its lamports to the canonical wallet vault. A prepared record with zero policy pointer may be closed. A scoped record must reference its canonical policy PDA, and that policy account must already be closed (System-owned, empty, non-executable); this prevents stranding a live grant. Supply the writable signer record, readonly policy account or System program sentinel for a prepared record, and writable vault. Consumes the shared wallet nonce and emits signerClosed (event19).";
const nativeDocs =
	"Scoped native runtime authority only. The exact enrolled authority must be an actual transaction signer or CPI signer supplied by its invoking program. Native authorities are not wallet roots or WebAuthn algorithms. No payload account, proof, high-bit inline form or possession activation. Data is tag, policy sequence:u64, expiry:i64 and u16-prefixed inner action (at most1587 bytes), without a signer-record prefix. Remaining accounts are executable target then exactly the signed CPI metas, or the canonical batch table. Policy, epoch, parent and account-role validation remain runtime/SDK responsibilities. Only tags23/24 accept CPI entry; root and cryptographic proof operations remain top-level only.";
const specs = [
	["execute", 2, [wallet], []],
	// Tags 3, 4 and 5 are retired and must never be reused.
	[
		"initializeMultiOrigin",
		PROTOCOL_ALGORITHMS.mlDsa.initializationTag,
		[account("wallet", true, true)],
		[arg("initializationHash", raw(32))],
	],
	[
		"initializeEs256",
		PROTOCOL_ALGORITHMS.es256.initializationTag,
		[account("wallet", true, true)],
		[arg("initializationHash", raw(32))],
	],
	["activate", 9, [wallet], []],
	["executeBatch", 10, [wallet], []],
	[
		"initializeFalcon512",
		PROTOCOL_ALGORITHMS.falcon512.initializationTag,
		[account("wallet", true, true)],
		[arg("initializationHash", raw(32))],
	],
	["revokeSigner", 13, [wallet, account("signer", true)], []],
	["activateSigner", 14, [wallet, account("signer", true)], []],
	["prepareSigner", 15, [wallet, account("signer", true, true)], [arg("actionHash", raw(32))]],
	["executeSigner", 16, [wallet, account("signer")], []],
	["executeSignerBatch", 17, [wallet, account("signer")], []],
	[
		"enrollScopedSigner",
		18,
		[
			wallet,
			account("signer", true, true),
			account("policy", true),
			account("control", true),
			account("payer", true, true),
			account("systemProgram"),
		],
		[],
	],
	["revokeScopedSigners", 19, [wallet], []],
	["closeInactivePolicies", 20, [wallet, account("control")], []],
	["revokeAllScoped", 21, [wallet, account("control", true)], []],
	[
		"closeExpiredPolicy",
		22,
		[wallet, account("signer"), account("policy", true), account("vault", true)],
		[],
	],
	...(
		[
			["executeNativeSigner", 23],
			["executeNativeSignerBatch", 24],
		] as const
	).map(
		([name, tag]) =>
			[
				name,
				tag,
				[
					wallet,
					account("authority", false, true),
					account("signer"),
					account("policy", true),
					account("control"),
					account("vault", true),
				],
				[
					arg("sequence", num("u64")),
					arg("expiry", num("i64")),
					arg(
						"action",
						c.sizePrefixTypeNode(raw(), num("u16")),
						"Exact inner CPI or batch action, 1..1587 bytes. No signer-record prefix.",
					),
				],
			] as const,
	),
	["createSubaccount", 40, [wallet, account("subaccount", true, true)], []],
	["setSubaccountEnabled", 41, [wallet, account("subaccount", true)], []],
	["executeSubaccount", 42, [wallet, account("subaccount")], []],
	[
		"closeSigner",
		43,
		[wallet, account("signer", true), account("policy"), account("vault", true)],
		[],
	],
] as const;
export const eventSpecs = [
	[
		"walletInitialized",
		1,
		[
			["wallet", 32],
			["vault", 32],
			["algorithm", "u8"],
			["originMode", "u8"],
			["policyCommitment", 32],
		],
	],
	[
		"walletActivated",
		2,
		[
			["wallet", 32],
			["consumedNonce", "u64"],
			["genesisHash", 32],
			["policyCommitment", 32],
		],
	],
	[
		"rootExecuted",
		3,
		[
			["wallet", 32],
			["consumedNonce", "u64"],
			["target", 32],
			["actionHash", 32],
			["accountCount", "u8"],
			["dataLength", "u16"],
		],
	],
	// Event tags 4..9 are retired and must never be reused.
	[
		"batchExecuted",
		10,
		[
			["wallet", 32],
			["consumedNonce", "u64"],
			["actionHash", 32],
			["instructionCount", "u8"],
			["accountCount", "u8"],
		],
	],
	[
		"signerChanged",
		11,
		[
			["wallet", 32],
			["consumedNonce", "u64"],
			["signer", 32],
			["status", "u8"],
		],
	],
	[
		"signerUsed",
		12,
		[
			["wallet", 32],
			["consumedNonce", "u64"],
			["signer", 32],
			["operation", "u8"],
		],
	],
	[
		"signerClosed",
		19,
		[
			["wallet", 32],
			["consumedNonce", "u64"],
			["signer", 32],
			["lamports", "u64"],
		],
	],
	[
		"grantCreated",
		13,
		[
			["wallet", 32],
			["grantId", "u64"],
			["signer", 32],
			["policy", 32],
			["epoch", "u64"],
			["sharedNonce", "u64"],
			["sequence", "u64"],
			["policyHash", 32],
			["remainingTransactions", "u64"],
			["remainingInstructions", "u64"],
			["remainingNative", "u64"],
			["remainingTokens", 64],
		],
	],
	[
		"grantRevoked",
		14,
		[
			["wallet", 32],
			["grantId", "u64"],
			["signer", 32],
			["policy", 32],
			["epoch", "u64"],
			["sharedNonce", "u64"],
			["sequence", "u64"],
			["policyHash", 32],
			["remainingTransactions", "u64"],
			["remainingInstructions", "u64"],
			["remainingNative", "u64"],
			["remainingTokens", 64],
		],
	],
	[
		"grantExecuted",
		15,
		[
			["wallet", 32],
			["grantId", "u64"],
			["signer", 32],
			["policy", 32],
			["epoch", "u64"],
			["sharedNonce", "u64"],
			["sequence", "u64"],
			["policyHash", 32],
			["remainingTransactions", "u64"],
			["remainingInstructions", "u64"],
			["remainingNative", "u64"],
			["remainingTokens", 64],
		],
	],
	[
		"grantClosed",
		16,
		[
			["wallet", 32],
			["grantId", "u64"],
			["signer", 32],
			["policy", 32],
			["epoch", "u64"],
			["sharedNonce", "u64"],
			["sequence", "u64"],
			["policyHash", 32],
			["remainingTransactions", "u64"],
			["remainingInstructions", "u64"],
			["remainingNative", "u64"],
			["remainingTokens", 64],
		],
	],
	[
		"epochChanged",
		17,
		[
			["wallet", 32],
			["control", 32],
			["newEpoch", "u64"],
			["consumedSharedNonce", "u64"],
		],
	],
	[
		"expiredGrantClosed",
		18,
		[
			["wallet", 32],
			["grantId", "u64"],
			["signer", 32],
			["policy", 32],
			["epoch", "u64"],
			["sharedNonce", "u64"],
			["sequence", "u64"],
			["policyHash", 32],
			["remainingTransactions", "u64"],
			["remainingInstructions", "u64"],
			["remainingNative", "u64"],
			["remainingTokens", 64],
		],
	],
	[
		"subaccountChanged",
		40,
		[
			["wallet", 32],
			["consumedNonce", "u64"],
			["subaccount", 32],
			["vault", 32],
			["enabled", "u8"],
		],
	],
	[
		"subaccountExecuted",
		41,
		[
			["wallet", 32],
			["consumedNonce", "u64"],
			["subaccount", 32],
			["target", 32],
			["actionHash", 32],
			["accountCount", "u8"],
			["dataLength", "u16"],
		],
	],
] as const;
export function eventTypes() {
	return eventSpecs.map(([name, kind, fields]) => ({
		name,
		kind,
		data: c.structTypeNode([
			c.structFieldTypeNode({
				name: "magic",
				type: raw(8),
				defaultValue: c.bytesValueNode("utf8", "VGEVENT1"),
				defaultValueStrategy: "omitted",
			}),
			c.structFieldTypeNode({
				name: "version",
				type: num("u8"),
				defaultValue: c.numberValueNode(1),
				defaultValueStrategy: "omitted",
			}),
			c.structFieldTypeNode({
				name: "kind",
				type: num("u8"),
				defaultValue: c.numberValueNode(kind),
				defaultValueStrategy: "omitted",
			}),
			...fields.map(([fieldName, type]) =>
				field(fieldName, typeof type === "number" ? raw(type) : num(type)),
			),
		]),
	}));
}
function wireTypes(): c.DefinedTypeNode[] {
	const lengthBytes = () => c.sizePrefixTypeNode(raw(), num("u16"));
	const types: c.DefinedTypeNode[] = [];
	for (const { suffix, keySize } of algorithms) {
		types.push(
			c.definedTypeNode({
				name: `initialization${suffix}`,
				type: c.structTypeNode([
					field("domain", raw(32)),
					field("rpIdHash", raw(32)),
					field(
						"origins",
						lengthBytes(),
						"Exact UTF8 origin or LF-separated origin list, 1..192 bytes.",
					),
					field("publicKey", raw(keySize)),
				]),
			}),
		);
	}
	for (const { suffix, signatureSize } of delegateAlgorithms) {
		types.push(
			c.definedTypeNode({
				name: `authorization${suffix}`,
				type: c.structTypeNode([
					field("nonce", num("u64")),
					field("expiry", num("i64")),
					field("action", lengthBytes()),
					c.structFieldTypeNode({
						name: "authenticatorLength",
						type: num("u16"),
						defaultValue: c.numberValueNode(37),
						defaultValueStrategy: "omitted",
					}),
					field("authenticatorData", raw(37)),
					field("clientDataJson", lengthBytes(), "Original JSON bytes, 1..1024 bytes."),
					field(
						"signature",
						raw(signatureSize),
						suffix === "Winternitz"
							? "nextPublicKey[41] || signature[849]. Digest SHA256(vegakey-winternitz-delegate-v1 || signed assertion message[69] || nextPublicKey). Delegate14/16/17 only."
							: undefined,
					),
				]),
			}),
		);
	}
	types.push(
		c.definedTypeNode({
			name: "activationAction",
			type: c.structTypeNode([
				field("genesisHash", raw(32)),
				field("policyCommitment", raw(32)),
				field("ceremonyContext", raw(32)),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "cpiActionAccount",
			type: c.structTypeNode([
				field("key", raw(32)),
				field("flags", num("u8"), "Bit0 signer, bit1 writable. Only vault may be signer."),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "cpiAction",
			type: c.structTypeNode([
				field("targetProgram", raw(32)),
				field(
					"accounts",
					c.arrayTypeNode(
						c.definedTypeLinkNode("cpiActionAccount"),
						c.prefixedCountNode(num("u8")),
					),
					"At most 16 unique signed account metas.",
				),
				field("data", lengthBytes(), "At most 1024 bytes."),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "createSubaccountAction",
			type: c.structTypeNode([field("subaccount", raw(32)), field("vaultBump", num("u8"))]),
		}),
		c.definedTypeNode({
			name: "setSubaccountEnabledAction",
			type: c.structTypeNode([
				field("subaccount", raw(32)),
				field("enabled", num("u8"), "Exactly 0 or 1."),
			]),
		}),
		c.definedTypeNode({
			name: "subaccountCpiAction",
			type: c.structTypeNode([
				field("subaccount", raw(32)),
				field("action", c.definedTypeLinkNode("cpiAction")),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "batchActionMeta",
			type: c.structTypeNode([
				field("accountIndex", num("u8")),
				field("flags", num("u8"), "Bit0 signer, bit1 writable."),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "batchActionInstruction",
			type: c.structTypeNode([
				field("programIndex", num("u8")),
				field(
					"accounts",
					c.arrayTypeNode(c.definedTypeLinkNode("batchActionMeta"), c.prefixedCountNode(num("u8"))),
					"At most 64 account metas per instruction.",
				),
				field("data", lengthBytes(), "At most 1024 bytes per instruction."),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "batchAction",
			type: c.structTypeNode([
				field("tableCount", num("u8"), "At most 64 ordered table keys."),
				field(
					"tableHash",
					raw(32),
					"SHA256(vegakey-passkey-wallet-accounts-v1 || tableCount:u8 || ordered table keys).",
				),
				field(
					"instructions",
					c.arrayTypeNode(
						c.definedTypeLinkNode("batchActionInstruction"),
						c.prefixedCountNode(num("u8")),
					),
					"1..255 instructions (u8 count); at most 64 unique table entries across the batch and at most 1587 action bytes.",
				),
			]),
		}),
	);

	types.push(
		c.definedTypeNode({
			name: "signerPreparationAction",
			type: c.structTypeNode([
				field("signer", raw(32)),
				field("algorithm", num("u8"), "Must be 0"),
				field(
					"publicKey",
					raw(1312),
					"Raw ML-DSA public key; scoped enrollment binds its prepared 64-byte identity",
				),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({ name: "signerAction", type: c.structTypeNode([field("signer", raw(32))]) }),
	);
	types.push(
		c.definedTypeNode({
			name: "signerCpiAction",
			type: c.structTypeNode([
				field("signer", raw(32)),
				field("action", c.definedTypeLinkNode("cpiAction")),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "signerBatchAction",
			type: c.structTypeNode([
				field("signer", raw(32)),
				field("action", c.definedTypeLinkNode("batchAction")),
			]),
		}),
	);

	for (const { suffix, keySize, id } of [...delegateAlgorithms, NATIVE_AUTHORITY]) {
		types.push(
			c.definedTypeNode({
				name: `scopedSignerEnrollment${suffix}Action`,
				type: c.structTypeNode([
					field("signer", raw(32)),
					field("grantId", num("u64"), "Must equal root authorization nonce"),
					field("algorithm", num("u8")),
					field("publicKey", raw(id === 0 ? 64 : keySize)),
					field(
						"policy",
						lengthBytes(),
						"Canonical v3 policy bytes, 26-byte common header and at most 1280 bytes",
					),
				]),
			}),
		);
		if (id >= 3) continue; // Scoped enrollment always uses the cryptographic root.
		const authorization = types.find((t) => t.name === `authorization${suffix}`)!;
		types.push(
			c.definedTypeNode({
				name: `scopedSignerAuthorization${suffix}`,
				type: authorization.type,
				docs: "Tag18 only. Existing envelope and signature format; action at most4096. Other authorization codecs retain prior limits.",
			}),
		);
	}
	types.push(
		c.definedTypeNode({
			name: "nativeSignerExecution",
			docs: "Tags23/24 data after the tag. Native runtime authority, no proof or WebAuthn bytes. Inner action at most1587 bytes.",
			type: c.structTypeNode([
				field("sequence", num("u64")),
				field("expiry", num("i64")),
				field("action", lengthBytes()),
			]),
		}),
	);
	const signers = c.arrayTypeNode(raw(32), c.prefixedCountNode(num("u8")));
	types.push(
		c.definedTypeNode({
			name: "revokeScopedSignersAction",
			type: c.structTypeNode([field("signers", signers, "1..8 sorted unique signer addresses")]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "closeInactivePoliciesAction",
			type: c.structTypeNode([field("signers", signers), field("refund", raw(32))]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "revokeAllScopedAction",
			type: c.structTypeNode([field("newEpoch", num("u64"), "Exactly current epoch+1")]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "permissionPolicyBytes",
			docs: "Canonical v3 policy. Common header is 26 bytes; mode body begins at 26. No instruction limit. Account storage layout remains version 1.",
			type: c.structTypeNode([
				field("version", num("u8")),
				field("mode", num("u8")),
				field("validFrom", num("i64")),
				field("validUntil", num("i64")),
				field("maxTransactions", num("u64")),
				field(
					"modeBody",
					raw(),
					"Canonical DirectTransfers, TrustedPrograms or empty FullExecution body. Use SDK canonical policy compiler.",
				),
			]),
		}),
	);
	types.push(
		c.definedTypeNode({
			name: "permissionTokenRule",
			type: c.structTypeNode([
				field("programKind", num("u8")),
				field("mint", raw(32)),
				field("limitKind", num("u8")),
				field("limit", num("u64")),
			]),
		}),
		c.definedTypeNode({
			name: "permissionDirectBody",
			type: c.structTypeNode([
				field("nativeKind", num("u8")),
				field("nativeLimit", num("u64")),
				field("tokenSelector", num("u8")),
				field("programMask", num("u8")),
				field(
					"rules",
					c.arrayTypeNode(
						c.definedTypeLinkNode("permissionTokenRule"),
						c.prefixedCountNode(num("u8")),
					),
				),
				field("recipientKind", num("u8")),
				field("recipients", c.arrayTypeNode(raw(32), c.prefixedCountNode(num("u8")))),
				field("token2022Profile", num("u8")),
			]),
		}),
		c.definedTypeNode({
			name: "permissionProgramRule",
			type: c.structTypeNode([
				field("program", raw(32)),
				field("prefixLength", num("u8")),
				field("prefix", raw(8), "Zero-padded exact prefix of length0..8"),
			]),
		}),
		c.definedTypeNode({
			name: "permissionTrustedBody",
			type: c.structTypeNode([
				field(
					"rules",
					c.arrayTypeNode(
						c.definedTypeLinkNode("permissionProgramRule"),
						c.prefixedCountNode(num("u8")),
					),
				),
			]),
		}),
	);
	return types;
}
export function createWalletIdl() {
	const instructions: c.InstructionNode[] = specs
		.filter(([, tag]) => [22, 23, 24].includes(tag))
		.map(([name, tag, accounts, args]) =>
			c.instructionNode({
				name,
				accounts: [...accounts],
				arguments: [
					c.instructionArgumentNode({
						name: "discriminator",
						type: num("u8"),
						defaultValue: c.numberValueNode(tag),
						defaultValueStrategy: "omitted",
					}),
					...args,
				],
				discriminators: [c.fieldDiscriminatorNode("discriminator")],
				docs: [
					...([23, 24].includes(tag as number)
						? [
								"Transaction or authorized CPI invocation. Explicit runtime program address required.",
								nativeDocs,
							]
						: ["Top-level invocation only. Explicit runtime program address required."]),
					...(tag === 22
						? [
								"Permissionless expired-policy cleanup. Exact one-byte tag22, no inline form or authorization. Chain time must be >= policy validUntil. Validates wallet, signer binding and canonical policy PDA. All policy lamports refund only to the wallet's canonical System-owned empty vault. Signer pointer, sequence and wallet nonce remain unchanged. Emits expiredGrantClosed (event18), reporting enrollment epoch and observed shared nonce.",
							]
						: []),
					...([2, 3, 4, 9, 10].includes(tag) ? [rootDocs] : []),
					...(tag === 15
						? [
								"ML-DSA key preparation only. Requires activated parent and record keypair signature, all-zero storage and exact preparation-action bytes. Grants no authority and consumes no nonce. Root enrollment and possession activation follow separately.",
							]
						: tag === 43
							? [closeSignerDocs]
							: tag >= 40 && tag <= 42
								? [subaccountDocs]
								: tag >= 18 && tag <= 21
									? [permissionDocs]
									: tag >= 12 && tag <= 17
										? [signerDocs]
										: []),
				],
			}),
		);
	const initializationTags = new Set<number>(algorithms.map((a) => a.initializationTag));
	const specsByTag = new Map<number, (typeof specs)[number]>(specs.map((spec) => [spec[1], spec]));
	for (const tag of [
		...initializationTags,
		2,
		9,
		10,
		13,
		14,
		15,
		16,
		17,
		18,
		19,
		20,
		21,
		40,
		41,
		42,
		43,
	].toSorted((a, b) => a - b)) {
		const spec = specsByTag.get(tag)!;
		const init = initializationTags.has(tag);
		instructions.push(
			c.instructionNode({
				name: `inline${spec[0][0]!.toUpperCase()}${spec[0].slice(1)}`,
				accounts: [
					init ? account("wallet", true, true) : wallet,
					...spec[2].filter((a) => a.name !== "wallet"),
				],
				arguments: [
					c.instructionArgumentNode({
						name: "discriminator",
						type: num("u8"),
						defaultValue: c.numberValueNode(128 | tag),
						defaultValueStrategy: "omitted",
					}),
					arg(
						init
							? "initializationPayload"
							: tag === 15
								? "enrollmentAction"
								: "authorizationPayload",
						raw(),
						tag === 15
							? "Exact preparation action: signer address[32], algorithm 0 and raw ML-DSA key[1312]. No nonce or proof."
							: init
								? "Exact raw initialization bytes: domain[32], rpIdHash[32], originLength:u16, origins, raw key. No hash or vector prefix."
								: `Exact raw authorization envelope. Signature length is selected by immutable state: 2420 ML-DSA, 64 ES256 or 666 Falcon-512${[14, 16, 17].includes(tag) ? "; marker3 delegates use an exact890-byte Winternitz proof" : ""}. No vector prefix.`,
					),
				],
				discriminators: [c.fieldDiscriminatorNode("discriminator")],
				docs: [
					"Top-level invocation only. Explicit runtime program address required.",
					...(init
						? []
						: [
								tag === 15
									? "ML-DSA preparation only. Exact enrollment action, no proof or nonce. Record keypair must sign. Grants no authority."
									: tag === 43
										? closeSignerDocs
										: tag >= 40 && tag <= 42
											? subaccountDocs
											: tag >= 18 && tag <= 21
												? permissionDocs
												: tag >= 12 && tag <= 17
													? signerDocs
													: rootDocs,
							]),
				],
			}),
		);
	}
	const walletHeader = [
		field("magic", raw(8), "0..8 ASCII VGWAL001"),
		field("busy", num("u8")),
		field("vaultBump", num("u8")),
		field("reserved10", num("u8"), "Zero"),
		field("originMode", num("u8")),
		field("authorityAlgorithm", num("u8")),
		field("activated", num("u8")),
		field("reserved14", raw(2)),
		field("nonce", num("u64"), "16..24"),
		field("domain", raw(32)),
		field("rpIdHash", raw(32)),
		field("originLength", num("u16"), "88..90"),
		field("originStorage", raw(192), "90..282 zero-padded exact origin storage"),
		field("reserved282", raw(6)),
		field("reserved288", raw(80), "Zero. Reserved bytes preserve canonical account offsets."),
		field(
			"ownerSequence",
			num("u64"),
			"368..376 root-only replay sequence; advances on every successful immutable-root operation",
		),
		field("reserved376", raw(8)),
	];

	const signerHeader = [
		field("magic", raw(8), "ASCII VGSIG001"),
		field("reserved8", num("u8")),
		field("vaultBump", num("u8")),
		field(
			"status",
			num("u8"),
			"Pending 0, active 1, revoked 2, prepared 3 (ML-DSA only). Revocation cannot restore authority; root may later close the record.",
		),
		field("originMode", num("u8"), "Always 1"),
		field("authorityAlgorithm", num("u8")),
		field("reserved13", raw(11), "Zero. Nonce belongs to parent wallet only."),
		...walletHeader.slice(9, 13),
		field("reserved282", raw(6)),
		field("wallet", raw(32), "Parent wallet address at 288..320"),
		field("policy", raw(32), "Immutable policy PDA pointer at 320..352; zero only during ML-DSA preparation"),
		field("reserved352", raw(32), "Zero"),
	];
	const signerAccounts = [
		{
			name: "signer",
			size: 20928,
			storage: [
				field(
					"rootStorage",
					raw(20544),
					"Prepared ML-DSA key or SEC1 ES256 key and zero padding, at wallet offsets",
				),
			],
		},
		{
			name: "falconSigner",
			size: 1440,
			storage: [field("preparedVerifyingKey", raw(1024)), field("rawPublicKeyHash", raw(32))],
		},
		{
			name: "winternitzSigner",
			size: 466,
			storage: [
				field("initialPublicKey", raw(41), "Immutable enrollment identity at384..425"),
				field("currentPublicKey", raw(41), "Rotating verification key at425..466"),
			],
		},
		{
			name: "nativeSigner",
			size: NATIVE_AUTHORITY.signerSize,
			storage: [
				field(
					"authority",
					raw(32),
					"Enrolled transaction signer or invoking-program PDA at384..416. Scoped-only marker4; active immediately after root enrollment.",
				),
			],
		},
	].map(({ name, size, storage }) =>
		c.accountNode({
			name,
			size,
			data: c.structTypeNode([...signerHeader, ...storage]),
			discriminators: [
				c.constantDiscriminatorNode(
					c.constantValueNode(raw(8), c.bytesValueNode("utf8", "VGSIG001")),
				),
				c.sizeDiscriminatorNode(size),
			],
		}),
	);
	const walletData = c.structTypeNode([
		...walletHeader,
		field(
			"rootStorage",
			raw(20544),
			"384..20928: opaque prepared ML-DSA key or SEC1 ES256 key[33] and zero padding. Not a raw ML-DSA key.",
		),
	]);
	return c.rootNode(
		c.programNode({
			name: "passkeyWallet",
			publicKey: SCHEMA_PLACEHOLDER,
			version: "1.0.0",
			docs: [
				"SCHEMA PLACEHOLDER ONLY. No deployed ID exists. Generation adapters remove all program address defaults. Source: Rust byte parsers and current public program-client documentation.",
			],
			instructions,
			events: eventTypes().map(({ name, data }) =>
				c.eventNode({
					name,
					data,
					discriminators: [
						c.fieldDiscriminatorNode("magic"),
						c.fieldDiscriminatorNode("version", 8),
						c.fieldDiscriminatorNode("kind", 9),
					],
					docs: "One sol_log_data field. Source: src/events/mod.rs. Only committed successful transaction logs establish a state transition.",
				}),
			),
			definedTypes: [
				...wireTypes(),
				...eventTypes().map(({ name, data }) =>
					c.definedTypeNode({ name: `${name}EventRecord`, type: data }),
				),
			],
			accounts: [
				c.accountNode({
					name: "wallet",
					size: PROTOCOL_ALGORITHMS.mlDsa.walletSize,
					data: walletData,
					discriminators: [
						c.sizeDiscriminatorNode(PROTOCOL_ALGORITHMS.mlDsa.walletSize),
						c.constantDiscriminatorNode(
							c.constantValueNode(raw(8), c.bytesValueNode("utf8", "VGWAL001")),
						),
					],
				}),
				c.accountNode({
					name: "falconWallet",
					size: PROTOCOL_ALGORITHMS.falcon512.walletSize,
					data: c.structTypeNode([
						...walletHeader,
						field(
							"preparedVerifyingKey",
							raw(1024),
							"384..1408: standard SHAKE solana-falcon512 PreparedVerifyingKey<false>, pinned rev 0ee114f669c08bbaa37a607eb596db0214bd762f",
						),
						field(
							"rawPublicKeyHash",
							raw(32),
							"1408..1440: SHA256(raw897 public key), activation root identity",
						),
					]),
					discriminators: [
						c.constantDiscriminatorNode(
							c.constantValueNode(raw(8), c.bytesValueNode("utf8", "VGWAL001")),
						),
						c.sizeDiscriminatorNode(PROTOCOL_ALGORITHMS.falcon512.walletSize),
						c.constantDiscriminatorNode(
							c.constantValueNode(num("u8"), c.numberValueNode(PROTOCOL_ALGORITHMS.falcon512.id)),
							12,
						),
					],
				}),
				c.accountNode({
					name: "subaccount",
					size: 128,
					data: c.structTypeNode([
						field("magic", raw(8), "0..8 ASCII VGSUB001"),
						field("vaultBump", num("u8"), "8: subaccount vault PDA bump"),
						field("enabled", num("u8"), "9: exactly 0 or 1"),
						field("reserved10", raw(6), "10..16 zero"),
						field("wallet", raw(32), "16..48 nonzero immutable parent wallet"),
						field("createdNonce", num("u64"), "48..56 root nonce consumed by creation"),
						field("reserved56", raw(72), "56..128 zero"),
					]),
					discriminators: [
						c.constantDiscriminatorNode(
							c.constantValueNode(raw(8), c.bytesValueNode("utf8", "VGSUB001")),
						),
						c.sizeDiscriminatorNode(128),
					],
				}),
				...signerAccounts,
				...[
					{
						name: "permissionControl",
						size: 64,
						magic: "VGGC0001",
						fields: [
							field("version", num("u8")),
							field("bump", num("u8")),
							field("reserved10", raw(6)),
							field("wallet", raw(32)),
							field("epoch", num("u64")),
							field("reserved56", raw(8)),
						],
					},
					{
						name: "permissionPolicy",
						size: 1536,
						magic: "VGGRT001",
						fields: [
							field("version", num("u8")),
							field("status", num("u8")),
							field("bump", num("u8")),
							field("algorithm", num("u8")),
							field("policyLength", num("u16")),
							field("flags", num("u8")),
							field("reserved15", num("u8")),
							field("wallet", raw(32)),
							field("grantId", num("u64")),
							field("signer", raw(32)),
							field("validFrom", num("i64")),
							field("validUntil", num("i64")),
							field("sequence", num("u64")),
							field("remainingTransactions", num("u64")),
							field("remainingInstructions", num("u64")),
							field("remainingNative", num("u64")),
							field("remainingTokens", c.arrayTypeNode(num("u64"), c.fixedCountNode(8))),
							field("policyHash", raw(32)),
							field("enrollmentEpoch", num("u64")),
							field("reserved240", raw(16)),
							field("policyStorage", raw(1280)),
						],
					},
				].map(({ name, size, magic, fields }) =>
					c.accountNode({
						name,
						size,
						data: c.structTypeNode([field("magic", raw(8)), ...fields]),
						discriminators: [
							c.constantDiscriminatorNode(
								c.constantValueNode(raw(8), c.bytesValueNode("utf8", magic)),
							),
							c.sizeDiscriminatorNode(size),
						],
					}),
				),
			],
			errors: [
				c.errorNode({ name: "badAuth", code: 1, message: "Invalid root authorization" }),
				c.errorNode({ name: "busy", code: 2, message: "Wallet is busy" }),
				c.errorNode({ name: "badNonce", code: 3, message: "Nonce does not match" }),
				c.errorNode({ name: "expired", code: 4, message: "Authorization expired" }),
				c.errorNode({ name: "badPolicy", code: 5, message: "Policy rejected" }),
			],
		}),
	);
}
