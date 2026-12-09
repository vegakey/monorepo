/** Deterministic renderer adaptations for the explicit-address wallet wire program. */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { type RootNode, pascalCase, snakeCase } from "codama";
import { join } from "node:path";
import { PROTOCOL_ALGORITHMS, DELEGATE_ALGORITHMS, NATIVE_AUTHORITY } from "./wallet-idl";
export async function adaptClients(base: string, root: RootNode) {
	const ts = join(base, "clients/typescript/src/generated");
	const algorithms = Object.values(PROTOCOL_ALGORITHMS);
	const falcon = PROTOCOL_ALGORITHMS.falcon512;
	const delegates = Object.values(DELEGATE_ALGORITHMS);
	const commonWalletAlgorithms = algorithms.filter((a) => a.accountName === "wallet");
	const knownAlgorithmTs = algorithms.map((a) => `value.algorithm === ${a.id}`).join(" || ");
	const knownAlgorithmRust = algorithms.map((a) => `value.algorithm == ${a.id}`).join(" || ");
	const accountSpecs: { file: string; name: string; size: number; ts: string; rust: string }[] = [
		...new Set(algorithms.map((a) => a.accountName)),
	].map((file) => {
		const variants = algorithms.filter((a) => a.accountName === file);
		return {
			file,
			name: pascalCase(file),
			size: variants[0]!.walletSize,
			ts:
				"(" +
				variants
					.map(
						(a) =>
							`(value.authorityAlgorithm === ${a.id}${a.originMode === null ? "" : ` && value.originMode === ${a.originMode}`})`,
					)
					.join(" || ") +
				") && value.reserved10 === 0 && value.reserved288.every(b => b === 0)",
			rust:
				"(" +
				variants
					.map(
						(a) =>
							`(value.authority_algorithm == ${a.id}${a.originMode === null ? "" : ` && value.origin_mode == ${a.originMode}`})`,
					)
					.join(" || ") +
				") && value.reserved10 == 0 && value.reserved288 == [0;80]",
		};
	});

	for (const file of ["signer", "falconSigner", "winternitzSigner"]) {
		const isFalcon = file === "falconSigner";
		const isWinternitz = file === "winternitzSigner";
		accountSpecs.push({
			file,
			name: pascalCase(file),
			size: isWinternitz ? 466 : isFalcon ? 1440 : 20928,
			ts: `(${isWinternitz ? "value.authorityAlgorithm === 3" : isFalcon ? "value.authorityAlgorithm === 2" : "(value.authorityAlgorithm === 0 || value.authorityAlgorithm === 1)"}) && value.originMode === 1 && value.reserved8 === 0 && ${isFalcon || isWinternitz ? "value.status <= 2" : "(value.status <= 2 || (value.status === 3 && value.authorityAlgorithm === 0))"} && value.reserved13.every(b=>b===0) && value.reserved282.every(b=>b===0) && value.reserved352.every(b=>b===0) && ${isFalcon || isWinternitz ? "value.policy.some(b=>b!==0)" : "((value.status === 3) === value.policy.every(b=>b===0))"}`,
			rust: `(${isWinternitz ? "value.authority_algorithm == 3" : isFalcon ? "value.authority_algorithm == 2" : "(value.authority_algorithm == 0 || value.authority_algorithm == 1)"}) && value.origin_mode == 1 && value.reserved8 == 0 && (value.status <= 2 || (value.status == 3 && value.authority_algorithm == 0)) && value.reserved13 == [0;11] && value.reserved282 == [0;6] && value.reserved352 == [0;32] && ((value.status == 3) == (value.policy == [0;32]))`,
		});
	}
	accountSpecs.push({
		file: "nativeSigner",
		name: "NativeSigner",
		size: NATIVE_AUTHORITY.signerSize,
		ts: "value.authorityAlgorithm === 4 && value.originMode === 1 && value.reserved8 === 0 && (value.status === 1 || value.status === 2) && value.reserved13.every(b=>b===0) && value.reserved282.every(b=>b===0) && value.reserved352.every(b=>b===0) && value.policy.some(b=>b!==0) && value.authority.some(b=>b!==0)",
		rust: "value.authority_algorithm == 4 && value.origin_mode == 1 && value.reserved8 == 0 && (value.status == 1 || value.status == 2) && value.reserved13 == [0;11] && value.reserved282 == [0;6] && value.reserved352 == [0;32] && value.policy != [0;32] && value.authority != [0;32]",
	});
	accountSpecs.push({
		file: "permissionControl",
		name: "PermissionControl",
		size: 64,
		ts: "value.version === 1 && value.reserved10.every(b=>b===0) && value.reserved56.every(b=>b===0)",
		rust: "value.version == 1 && value.reserved10 == [0;6] && value.reserved56 == [0;8]",
	});
	accountSpecs.push({
		file: "permissionPolicy",
		name: "PermissionPolicy",
		size: 1536,
		ts: `value.version === 1 && (value.status === 1 || value.status === 2) && value.algorithm <= 4 && value.policyLength >= 26 && value.policyLength <= 1280 && value.flags <= 1 && value.reserved15 === 0 && value.reserved240.every(b=>b===0) && value.policyStorage.slice(value.policyLength).every(b=>b===0) && value.policyStorage[0] === 3 && value.policyStorage[1]! <= 2 && value.validFrom >= 0n && value.validUntil > value.validFrom && new DataView(value.policyStorage.buffer,value.policyStorage.byteOffset).getBigInt64(2,true) === value.validFrom && new DataView(value.policyStorage.buffer,value.policyStorage.byteOffset).getBigInt64(10,true) === value.validUntil && value.flags === (new DataView(value.policyStorage.buffer,value.policyStorage.byteOffset).getBigUint64(18,true) === 0n ? 0 : 1) && ((value.flags & 1) !== 0 || value.remainingTransactions === 0n) && value.remainingInstructions === 0n && (value.policyStorage[1] !== 2 || value.policyLength === 26) && validPermissionCounters(value)`,
		rust: `value.version == 1 && (value.status == 1 || value.status == 2) && value.algorithm <= 4 && value.policy_length >= 26 && value.policy_length <= 1280 && value.flags <= 1 && value.reserved15 == 0 && value.reserved240 == [0;16] && value.policy_storage[value.policy_length as usize..].iter().all(|b| *b == 0) && value.policy_storage[0] == 3 && value.policy_storage[1] <= 2 && value.valid_from >= 0 && value.valid_until > value.valid_from && i64::from_le_bytes(value.policy_storage[2..10].try_into().unwrap()) == value.valid_from && i64::from_le_bytes(value.policy_storage[10..18].try_into().unwrap()) == value.valid_until && value.flags == (if u64::from_le_bytes(value.policy_storage[18..26].try_into().unwrap()) == 0 {0} else {1}) && (value.flags & 1 != 0 || value.remaining_transactions == 0) && value.remaining_instructions == 0 && (value.policy_storage[1] != 2 || value.policy_length == 26) && valid_permission_counters(&value)`,
	});
	accountSpecs.push({
		file: "subaccount",
		name: "Subaccount",
		size: 128,
		ts: "value.enabled <= 1 && value.reserved10.every(b => b === 0) && value.reserved56.every(b => b === 0) && value.wallet.some(b => b !== 0)",
		rust: "value.enabled <= 1 && value.reserved10 == [0;6] && value.reserved56 == [0;72] && value.wallet != [0;32]",
	});
	for (const file of await readdir(join(ts, "instructions"))) {
		if (file === "index.ts") continue;
		const path = join(ts, "instructions", file);
		let src = await readFile(path, "utf8");
		src = src.replace(
			"TRemainingAccounts extends readonly AccountMeta<string>[] = []",
			"TRemainingAccounts extends readonly AccountMeta<string>[] = readonly AccountMeta<string>[]",
		);
		src = src
			.replace(
				/TProgram extends string = typeof PASSKEY_WALLET_PROGRAM_ADDRESS/g,
				"TProgram extends string = string",
			)
			.replace(
				/TProgramAddress extends Address = typeof PASSKEY_WALLET_PROGRAM_ADDRESS/g,
				"TProgramAddress extends Address = Address",
			);
		src = src.replace(
			/config\?: \{\s*programAddress\?: TProgramAddress \| \{ readonly address: TProgramAddress \};\s*\}/g,
			"config: { programAddress: TProgramAddress | { readonly address: TProgramAddress }; remainingAccounts?: readonly AccountMeta[] }",
		);
		src = src.replace(
			/config\?\.programAddress \?\? PASSKEY_WALLET_PROGRAM_ADDRESS/g,
			"config.programAddress",
		);
		// Add caller-owned account tail directly to the emitted instruction. Never infer a CPI or sysvar.
		src = src.replace(
			/accounts: \[([\s\S]*?)\],\s*data: get/,
			"accounts: [$1, ...(config.remainingAccounts ?? [])],\n    data: get",
		);
		src = src.replace(/,\s*, \.\.\./g, ", ...");
		src = src.replace('import { PASSKEY_WALLET_PROGRAM_ADDRESS } from "../programs";', "");
		if (["executeNativeSigner.ts", "executeNativeSignerBatch.ts"].includes(file)) {
			const name = pascalCase(file.slice(0, -3));
			src = 'import { createDecoder as createNativeDecoder } from "@solana/kit";\n' + src;
			const encoderStart = src.indexOf(`export function get${name}InstructionDataEncoder`);
			const decoderStart = src.indexOf(`export function get${name}InstructionDataDecoder`);
			const codecStart = src.indexOf(`export function get${name}InstructionDataCodec`);
			const encoder = src
				.slice(encoderStart, decoderStart)
				.replace(
					"return transformEncoder(",
					`const encoder: Encoder<${name}InstructionDataArgs> = transformEncoder(`,
				)
				.replace(
					/\n}\s*$/,
					`
 return transformEncoder(encoder, value => {
 if(value.action.length < 1 || value.action.length > 1587) throw new Error("Invalid native action length");
 return value;
 });
}
`,
				);
			const decoder = src
				.slice(decoderStart, codecStart)
				.replace("return getStructDecoder([", "const decoder = getStructDecoder([");
			const checkedDecoder = decoder.replace(
				/\n}\s*$/,
				`
 return createNativeDecoder({...decoder, read(bytes,offset) {
 const [value,end] = decoder.read(bytes,offset);
 if(end !== bytes.length || value.discriminator !== ${file === "executeNativeSigner.ts" ? 23 : 24} || value.action.length < 1 || value.action.length > 1587) throw new Error("Invalid native execution fields or length");
 return [value,end];
 }});
}
`,
			);
			src = src.slice(0, encoderStart) + encoder + checkedDecoder + src.slice(codecStart);
		}
		if (
			[
				"executeSigner.ts",
				"executeSignerBatch.ts",
				"inlineExecuteSigner.ts",
				"inlineExecuteSignerBatch.ts",
			].includes(file)
		) {
			src = src.replace(
				"remainingAccounts?: readonly AccountMeta[]",
				"remainingAccounts?: readonly AccountMeta[]; signerWritable?: boolean",
			);
			src = src.replace(
				"signer: { value: input.signer ?? null, isSigner: false, isWritable: false }",
				"signer: { value: input.signer ?? null, isSigner: false, isWritable: config.signerWritable ?? false }",
			);
		}
		await writeFile(path, src);
	}
	// The generated convenience plugin assumes a deployed default and erases account-tail config.
	// Keep instruction identification and types, but omit that plugin for this undeployed program.
	const programPath = join(ts, "programs/passkeyWallet.ts");
	let program = await readFile(programPath, "utf8");
	const pluginStart = program.indexOf("export type PasskeyWalletPlugin");
	if (pluginStart !== -1) program = program.slice(0, pluginStart);
	program = program.replace(
		/export const PASSKEY_WALLET_PROGRAM_ADDRESS =[\s\S]*?;/,
		"/** No deployed identity. Each builder requires its runtime programAddress. */",
	);
	program = program.replaceAll(`= "${root.program.publicKey}"`, "= string");
	// Removing the deployment plugin also removes its imports.
	const programBody = program.replace(/import \{[\s\S]*?\} from "[^"]+";/g, "");
	program = program.replace(
		/import \{([\s\S]*?)\} from "([^"]+)";/g,
		(_match, names: string, moduleName: string) => {
			if (moduleName === "../accounts") return "";
			const kept = names
				.split(",")
				.map((name) => name.trim())
				.filter(Boolean)
				.filter((name) => new RegExp(`\\b${name.replace(/^type /, "")}\\b`).test(programBody));
			if (moduleName === "../instructions") {
				return kept
					.map((name) => {
						const match = /^(?:type Parsed|parse)(.+)Instruction$/.exec(name);
						if (!match) throw new Error(`Unexpected instruction import: ${name}`);
						const instruction = match[1]!;
						const file = instruction[0]!.toLowerCase() + instruction.slice(1);
						return `import {${name}} from "../instructions/${file}";`;
					})
					.join("\n");
			}
			return kept.length ? `import {${kept.join(",")}} from "${moduleName}";` : "";
		},
	);
	// Reserved wallet storage has no public authority interpretation.
	program = program.replace(
		'const data = "data" in account ? account.data : account;',
		`const data = "data" in account ? account.data : account;
 if(data.length >= 368 && [86,71,87,65,76,48,48,49].every((byte,i)=>data[i]===byte) && (data[10] !== 0 || data[11] !== 1 || data.slice(288,368).some(byte=>byte!==0))) throw new Error("Invalid reserved wallet storage or origin mode");`,
	);
	// Magic is shared: length and immutable algorithm jointly determine the account kind.
	program = program.replace(
		"return PasskeyWalletAccount.Wallet;",
		`if(data.length === ${commonWalletAlgorithms[0]!.walletSize} && (${commonWalletAlgorithms.map((a) => `data[12] === ${a.id}`).join(" || ")})) return PasskeyWalletAccount.Wallet;
        throw new Error("Invalid wallet algorithm or length");`,
	);

	program = program.replace(
		"return PasskeyWalletAccount.Signer;",
		`if(data.length === 20928 && (data[12] === 0 || data[12] === 1)) return PasskeyWalletAccount.Signer; throw new Error("Invalid signer algorithm or length");`,
	);
	program = program.replace(
		"return PasskeyWalletAccount.FalconSigner;",
		`if(data.length === 1440 && data[12] === 2) return PasskeyWalletAccount.FalconSigner; throw new Error("Invalid Falcon signer algorithm");`,
	);
	program = program.replace(
		"return PasskeyWalletAccount.WinternitzSigner;",
		`if(data.length === 466 && data[12] === 3) return PasskeyWalletAccount.WinternitzSigner; throw new Error("Invalid Winternitz signer algorithm or length");`,
	);
	program = program.replace(
		"return PasskeyWalletAccount.NativeSigner;",
		`if(data.length === 416 && data[12] === 4) return PasskeyWalletAccount.NativeSigner; throw new Error("Invalid native signer marker or length");`,
	);

	await writeFile(programPath, program);
	const errorsPath = join(ts, "errors/passkeyWallet.ts");
	let errors = await readFile(errorsPath, "utf8");
	errors = errors
		.replace("code?: TProgramErrorCode,", "code: TProgramErrorCode | undefined,")
		.replace(
			"config: { programAddress?: Address | HasAddress } = {}",
			"config: { programAddress: Address | HasAddress }",
		)
		.replace("config.programAddress ?? PASSKEY_WALLET_PROGRAM_ADDRESS", "config.programAddress");
	errors = errors.replace('import { PASSKEY_WALLET_PROGRAM_ADDRESS } from "../programs";', "");
	await writeFile(errorsPath, errors);
	for (const { file, name, size, ts: algorithm } of accountSpecs) {
		const magic =
			file === "subaccount"
				? [...new TextEncoder().encode("VGSUB001")]
				: file === "permissionControl"
					? [...new TextEncoder().encode("VGGC0001")]
					: file === "permissionPolicy"
						? [...new TextEncoder().encode("VGGRT001")]
						: file.toLowerCase().includes("signer")
							? [86, 71, 83, 73, 71, 48, 48, 49]
							: [86, 71, 87, 65, 76, 48, 48, 49];
		const path = join(ts, "accounts", `${file}.ts`);
		let source = await readFile(path, "utf8");
		source = 'import { createDecoder } from "@solana/kit";\n' + source;
		const start = source.indexOf(`export function get${name}Decoder`);
		const end = source.indexOf("/** Gets the codec", start);
		let decoder = source
			.slice(start, end)
			.replace("return getStructDecoder([", "const decoder = getStructDecoder([");
		decoder = decoder.replace(
			/\n}\s*$/,
			`
 return createDecoder({fixedSize:${size}, read(bytes,offset) {
 if(bytes.length-offset !== ${size}) throw new Error("Invalid wallet length");
 const [value,end] = decoder.read(bytes,offset);
 if(!(${algorithm}) || ${magic.map((byte, index) => `value.magic[${index}] !== ${byte}`).join(" || ")}) throw new Error("Invalid wallet format");
 return [value,end];
 }});
}
`,
		);
		await writeFile(path, source.slice(0, start) + decoder + source.slice(end));
	}
	const policyPath = join(ts, "accounts/permissionPolicy.ts");
	await writeFile(
		policyPath,
		(await readFile(policyPath, "utf8")) +
			`
function validPermissionCounters(value: PermissionPolicy): boolean {
 const p=value.policyStorage, view=new DataView(p.buffer,p.byteOffset,p.byteLength), max=(1n<<64n)-1n;
 const body=26;
 const tx=view.getBigUint64(18,true);
 if(tx===max || (tx!==0n && value.remainingTransactions>tx)) return false;
 if(p[1]!==0) return value.remainingNative===0n && value.remainingTokens.every(n=>n===0n);
 // Mode body offsets follow the canonical v3 header.
 if(value.policyLength<body+15 || p[body]!>2 || p[body+9]!>2 || p[body+11]!>8) return false;
 const native=view.getBigUint64(body+1,true);
 if(p[body]!==2 ? value.remainingNative!==0n || native!==0n : native===0n || value.remainingNative>native) return false;
 const count=p[body+11]!;
 if(body+12+count*42+3>value.policyLength) return false;
 return value.remainingTokens.every((n,i)=>{
  if(i>=count || p[body+9]!==1) return n===0n;
  const start=body+12+i*42, kind=p[start+33], limit=view.getBigUint64(start+34,true);
  return kind===1 ? n===0n && limit===0n : kind===2 && limit>0n && n<=limit;
 });
}
/** Structural parent binding. Caller must additionally derive canonical PDAs, verify owner and compare policy hash. */
export function assertPermissionPolicyParents(value: PermissionPolicy, context: {wallet: ReadonlyUint8Array; signer: ReadonlyUint8Array; policyAddress: ReadonlyUint8Array; signerPolicy: ReadonlyUint8Array; signerAlgorithm: number; controlWallet: ReadonlyUint8Array; epoch: bigint}) {
 const equal = (a: ReadonlyUint8Array,b: ReadonlyUint8Array) => a.length === b.length && a.length === 32 && a.every((byte,i)=>byte===b[i]);
 if(!equal(value.wallet,context.wallet) || !equal(value.signer,context.signer) || !equal(context.policyAddress,context.signerPolicy) || !context.signerPolicy.some(b=>b!==0) || !equal(context.controlWallet,context.wallet) || value.algorithm !== context.signerAlgorithm || value.enrollmentEpoch !== context.epoch) throw new Error("Invalid permission parent binding");
}
`,
	);
	// Fixed byte fields from Codama otherwise pad or truncate inputs. Validate exact wire fields.
	for (const [file, name, validation] of [
		[
			"nativeSignerExecution",
			"NativeSignerExecution",
			"value.action.length >= 1 && value.action.length <= 1587",
		],
		[
			"authorizationWinternitz",
			"AuthorizationWinternitz",
			"value.authenticatorData.length === 37 && value.clientDataJson.length >= 1 && value.clientDataJson.length <= 1024 && value.action.length <= 1619 && value.signature.length === 890",
		],
		[
			"permissionPolicyBytes",
			"PermissionPolicyBytes",
			"value.version === 3 && value.mode <= 2 && (value.mode !== 2 || value.modeBody.length === 0)",
		],
		[
			"initializationFalcon512",
			"InitializationFalcon512",
			`value.domain.length === 32 && value.rpIdHash.length === 32 && value.origins.length >= 1 && value.origins.length <= 192 && value.publicKey.length === ${falcon.keySize} && value.publicKey[0] === 9`,
		],
		[
			"authorizationFalcon512",
			"AuthorizationFalcon512",
			`value.authenticatorData.length === 37 && value.clientDataJson.length >= 1 && value.clientDataJson.length <= 1024 && value.action.length <= 1619 && value.signature.length === ${falcon.signatureSize} && value.signature[0] === 0x39`,
		],
		...["revokeScopedSignersAction", "closeInactivePoliciesAction"].map(
			(file) =>
				[
					file,
					pascalCase(file),
					`value.signers.length >= 1 && value.signers.length <= 8 && value.signers.every((key,i)=>key.length === 32 && (i===0 || key.some((byte,j)=>byte > value.signers[i-1]![j]! && key.slice(0,j).every((prefix,k)=>prefix===value.signers[i-1]![k]))))${file === "closeInactivePoliciesAction" ? " && value.refund.length === 32" : ""}`,
				] as const,
		),
		...[...delegates, NATIVE_AUTHORITY].map(
			(a) =>
				[
					`scopedSignerEnrollment${a.suffix}Action`,
					`ScopedSignerEnrollment${a.suffix}Action`,
					`value.signer.length === 32 && value.algorithm === ${a.id} && value.publicKey.length === ${a.id === 0 ? 64 : a.keySize} && value.policy.length >= 26 && value.policy.length <= 1280`,
				] as const,
		),
		...algorithms.map(
			(a) =>
				[
					`scopedSignerAuthorization${a.suffix}`,
					`ScopedSignerAuthorization${a.suffix}`,
					`value.authenticatorData.length === 37 && value.clientDataJson.length >= 1 && value.clientDataJson.length <= 1024 && value.action.length <= 4096 && value.signature.length === ${a.signatureSize}${a.id === 2 ? " && value.signature[0] === 0x39" : ""}`,
				] as const,
		),
	] as const) {
		const path = join(ts, "types", `${file}.ts`);
		let source = await readFile(path, "utf8");
		const fixedSize = false;
		source =
			`import { createDecoder, transformEncoder as validateEncoder${fixedSize ? "" : ", type Encoder as WireEncoder"} } from "@solana/kit";\n` +
			source;
		const encoderStart = source.indexOf(`export function get${name}Encoder`);
		const decoderStart = source.indexOf(`export function get${name}Decoder`);
		let encoder = source.slice(encoderStart, decoderStart);
		encoder = encoder.replace(
			"return ",
			`const encoder: ${fixedSize ? "FixedSizeEncoder" : "WireEncoder"}<${name}Args> = `,
		);
		encoder = encoder.replace(
			/\n}\s*$/,
			`
 return validateEncoder(encoder, value => {
 if(!(${validation})) throw new Error("Invalid ${name === "PermissionPolicyBytes" ? "permission policy" : "Falcon"} wire fields");
 return value;
 });
}
`,
		);
		const codecStart = source.indexOf(`export function get${name}Codec`);
		let decoder = source
			.slice(decoderStart, codecStart)
			.replace("return getStructDecoder([", "const decoder = getStructDecoder([");
		const extra = name.includes("Authorization") ? " || value.authenticatorLength !== 37" : "";
		decoder = decoder.replace(
			/\n}\s*$/,
			`
 return createDecoder({...decoder, read(bytes,offset) {
 const [value,end] = decoder.read(bytes,offset);
 if(end !== bytes.length || !(${validation})${extra}) throw new Error("Invalid ${name === "PermissionPolicyBytes" ? "permission policy" : "Falcon"} wire fields or length");
 return [value,end];
 }});
}
`,
		);
		await writeFile(
			path,
			source.slice(0, encoderStart) + encoder + decoder + source.slice(codecStart),
		);
	}
	const rust = join(base, "clients/rust/src/generated");
	for (const file of await readdir(join(rust, "instructions"))) {
		if (file === "mod.rs") continue;
		const path = join(rust, "instructions", file);
		let src = await readFile(path, "utf8");
		// Keep low-level instruction constructors; callers invoke native tags23/24 through their own CPI code.
		src = src.split("/// Instruction builder for")[0]!;
		src = src.replace(
			/pub struct (\w+) \{/,
			"pub struct $1 {\n    pub program_address: solana_address::Address,",
		);
		src = src.replaceAll(
			"program_id: crate::PASSKEY_WALLET_ID",
			"program_id: self.program_address",
		);
		if (
			[
				"execute_signer.rs",
				"execute_signer_batch.rs",
				"inline_execute_signer.rs",
				"inline_execute_signer_batch.rs",
			].includes(file)
		) {
			const name = pascalCase(file.slice(0, -3));
			const inline = file.startsWith("inline_");
			src += `
impl ${name} {
 /// Winternitz execution rotates the current key. Existing instruction methods retain readonly signer defaults.
 pub fn instruction_with_writable_signer(&self, ${inline ? `args: ${name}InstructionArgs, ` : ""}remaining_accounts: &[solana_instruction::AccountMeta]) -> solana_instruction::Instruction {
 let mut instruction = self.instruction_with_remaining_accounts(${inline ? "args, " : ""}remaining_accounts);
 instruction.accounts[${inline ? 1 : 2}].is_writable = true;
 instruction
 }
}
`;
		}
		await writeFile(path, src);
	}
	for (const file of await readdir(join(rust, "accounts"))) {
		if (file === "mod.rs") continue;
		const path = join(rust, "accounts", file);
		let source = (await readFile(path, "utf8")).split('#[cfg(feature = "fetch")]')[0]!;
		const accountSpec = accountSpecs.find((a) => `${snakeCase(a.file)}.rs` === file);
		if (accountSpec) {
			const algorithm = accountSpec.rust;
			const magic =
				accountSpec.file === "subaccount"
					? "VGSUB001"
					: accountSpec.file === "permissionControl"
						? "VGGC0001"
						: accountSpec.file === "permissionPolicy"
							? "VGGRT001"
							: accountSpec.file.toLowerCase().includes("signer")
								? "VGSIG001"
								: "VGWAL001";
			source = source.replace(
				/let mut data = data;\s*Self::deserialize\(&mut data\)/,
				`let value: Self = borsh::from_slice(data)?;
            if data.len() != Self::LEN || value.magic != *b"${magic}" || !(${algorithm}) { return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "Invalid wallet format")); }
            Ok(value)`,
			);
			source = source.replace(
				/let mut data: &\[u8\] = &\(\*account_info.data\).borrow\(\);\s*Self::deserialize\(&mut data\)/,
				"Self::from_bytes(&account_info.data.borrow())",
			);
		}
		await writeFile(path, source);
	}
	const permissionRustPath = join(rust, "accounts/permission_policy.rs");
	await writeFile(
		permissionRustPath,
		(await readFile(permissionRustPath, "utf8")) +
			`
fn valid_permission_counters(value: &PermissionPolicy) -> bool {
 let p=&value.policy_storage;
 let read=|at:usize| u64::from_le_bytes(p[at..at+8].try_into().unwrap());
 let body=26;
 let tx=read(18);
 if tx==u64::MAX || (tx!=0 && value.remaining_transactions>tx) { return false; }
 if p[1]!=0 { return value.remaining_native==0 && value.remaining_tokens.iter().all(|n| *n==0); }
 // Mode body offsets follow the canonical v3 header.
 if (value.policy_length as usize)<body+15 || p[body]>2 || p[body+9]>2 || p[body+11]>8 { return false; }
 let native=read(body+1);
 if if p[body]!=2 {value.remaining_native!=0 || native!=0} else {native==0 || value.remaining_native>native} { return false; }
 let count=p[body+11] as usize;
 if body+12+count*42+3>value.policy_length as usize {return false;}
 value.remaining_tokens.iter().enumerate().all(|(i,n)| {
 if i>=count || p[body+9]!=1 {return *n==0;}
 let start=body+12+i*42; let kind=p[start+33]; let limit=read(start+34);
 if kind==1 {*n==0 && limit==0} else {kind==2 && limit>0 && *n<=limit}
 })
}
impl PermissionPolicy {
 /// Structural binding only. Derive canonical PDAs and verify owner/hash separately.
 pub fn validate_parents(&self, wallet: &[u8;32], signer: &[u8;32], policy_address: &[u8;32], signer_policy: &[u8;32], signer_algorithm: u8, control_wallet: &[u8;32], epoch: u64) -> bool {
 self.wallet == *wallet && self.signer == *signer && policy_address == signer_policy && *signer_policy != [0;32] && control_wallet == wallet && self.algorithm == signer_algorithm && self.enrollment_epoch == epoch
 }
}
`,
	);
	const policyWireRustPath = join(rust, "types/permission_policy_bytes.rs");
	await writeFile(
		policyWireRustPath,
		(await readFile(policyWireRustPath, "utf8")).replace(
			"BorshSerialize, BorshDeserialize, Clone",
			"Clone",
		) +
			`
impl BorshDeserialize for PermissionPolicyBytes {
 fn deserialize_reader<R: std::io::Read>(reader: &mut R) -> std::io::Result<Self> {
 let version = u8::deserialize_reader(reader)?;
 if version != 3 { return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Expected v3 permission policy")); }
 let value = Self { version, mode: u8::deserialize_reader(reader)?, valid_from: i64::deserialize_reader(reader)?, valid_until: i64::deserialize_reader(reader)?, max_transactions: u64::deserialize_reader(reader)?, mode_body: TrailingVec::<u8>::deserialize_reader(reader)? };
 if value.mode > 2 || (value.mode == 2 && !value.mode_body.is_empty()) { return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Invalid permission policy mode or length")); }
 Ok(value)
 }
}
impl BorshSerialize for PermissionPolicyBytes {
 fn serialize<W: std::io::Write>(&self, writer: &mut W) -> std::io::Result<()> {
 if self.version != 3 || self.mode > 2 || (self.mode == 2 && !self.mode_body.is_empty()) { return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Invalid v3 permission policy mode or length")); }
 self.version.serialize(writer)?;
 self.mode.serialize(writer)?;
 self.valid_from.serialize(writer)?;
 self.valid_until.serialize(writer)?;
 self.max_transactions.serialize(writer)?;
 self.mode_body.serialize(writer)
 }
}
`,
	);

	for (const name of [
		"RevokeScopedSignersAction",
		"CloseInactivePoliciesAction",
		"RevokeAllScopedAction",
	]) {
		const path = join(rust, "types", `${snakeCase(name)}.rs`);
		await writeFile(
			path,
			(await readFile(path, "utf8")) +
				`
impl ${name} {
 pub fn from_bytes(data: &[u8]) -> Result<Self,std::io::Error> {
 let value: Self = borsh::from_slice(data)?;
 ${name !== "RevokeAllScopedAction" ? 'if value.signers.is_empty() || value.signers.len() > 8 || !value.signers.windows(2).all(|pair| pair[0] < pair[1]) { return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Invalid sorted signer list")); }' : ""}
 Ok(value)
 }
}
`,
		);
	}
	for (const a of delegates) {
		for (const [name, validation] of [
			[
				`${a.id === 3 ? "Authorization" : "ScopedSignerAuthorization"}${a.suffix}`,
				`value.action.len() <= ${a.id === 3 ? 1619 : 4096} && value.authenticator_length == 37 && !value.client_data_json.is_empty() && value.client_data_json.len() <= 1024${a.id === 2 ? " && value.signature[0] == 0x39" : ""}`,
			],
			[
				`ScopedSignerEnrollment${a.suffix}Action`,
				`value.algorithm == ${a.id} && value.policy.len() >= 26 && value.policy.len() <= 1280`,
			],
		]) {
			const path = join(rust, "types", `${snakeCase(name!)}.rs`);
			await writeFile(
				path,
				(await readFile(path, "utf8")) +
					`
impl ${name} {
 pub fn from_bytes(data: &[u8]) -> Result<Self,std::io::Error> {
 let value: Self = borsh::from_slice(data)?;
 if !(${validation}) { return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Invalid scoped wire fields")); }
 Ok(value)
 }
}
`,
			);
		}
	}
	for (const [name, validation] of [
		[
			"ScopedSignerEnrollmentNativeAction",
			"value.algorithm == 4 && value.policy.len() >= 26 && value.policy.len() <= 1280",
		],
		["NativeSignerExecution", "!value.action.is_empty() && value.action.len() <= 1587"],
	]) {
		const path = join(rust, "types", `${snakeCase(name!)}.rs`);
		await writeFile(
			path,
			(await readFile(path, "utf8")) +
				`
impl ${name} {
 pub fn from_bytes(data: &[u8]) -> Result<Self,std::io::Error> {
 let value: Self = borsh::from_slice(data)?;
 if !(${validation}) { return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Invalid native authority wire fields")); }
 Ok(value)
 }
}
`,
		);
	}

	await writeFile(
		join(rust, "shared.rs"),
		"//! Low-level codecs do not include RPC fetch helpers.\n",
	);
	// Identity placeholder stays in the IDL only and must never become an execution default.
	const modPath = join(rust, "mod.rs");
	await writeFile(
		modPath,
		(await readFile(modPath, "utf8")).replace("pub(crate) use programs::*;", ""),
	);
	for (const event of root.program.events ?? []) {
		if (event.data.kind !== "structTypeNode") throw new Error("Expected fixed event struct");
		const name = pascalCase(event.name),
			filename = String(event.name);
		const fields = event.data.fields ?? [];
		const kindField = fields.find((f) => f.name === "kind");
		if (kindField?.defaultValue?.kind !== "numberValueNode") throw new Error("Expected event kind");
		const kind = kindField.defaultValue.number;
		const size = fields.reduce(
			(sum, f) =>
				sum +
				(f.type.kind === "fixedSizeTypeNode"
					? f.type.size
					: f.type.kind === "numberTypeNode"
						? ({ u8: 1, u16: 2, u64: 8, i64: 8 }[f.type.format as "u8"] ?? 0)
						: 0),
			0,
		);
		const extra =
			kind === 1
				? ` || !(${knownAlgorithmRust}) || value.origin_mode > 1`
				: kind === 6
					? " || value.was_active > 1"
					: kind === 11
						? " || value.status > 2"
						: kind === 12
							? " || (value.operation != 16 && value.operation != 17 && value.operation != 23 && value.operation != 24)"
							: kind === 40
								? " || value.enabled > 1"
								: "";
		const rustPath = join(rust, "types", `${snakeCase(event.name)}_event_record.rs`);
		let record = await readFile(rustPath, "utf8");
		record += `
impl ${name}EventRecord {
 pub fn from_bytes(data: &[u8]) -> Result<Self, std::io::Error> {
 let value: Self = borsh::from_slice(data)?;
 if data.len() != ${size} || value.magic != *b"VGEVENT1" || value.version != 1 || value.kind != ${kind}${extra} { return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"Invalid event record")); }
 Ok(value)
 }
}
`;
		await writeFile(rustPath, record);
		const eventPath = join(ts, "events", `${filename}.ts`);
		let eventSource = await readFile(eventPath, "utf8");
		eventSource = 'import { createDecoder } from "@solana/kit";\n' + eventSource;
		const start = eventSource.indexOf(`export function get${name}EventDecoder`);
		const end = eventSource.indexOf("/** Gets the codec", start);
		let decoder = eventSource
			.slice(start, end)
			.replace("return getStructDecoder([", "const decoder = getStructDecoder([");
		const tsExtra =
			kind === 1
				? ` || !(${knownAlgorithmTs}) || value.originMode > 1`
				: kind === 6
					? " || value.wasActive > 1"
					: kind === 11
						? " || value.status > 2"
						: kind === 12
							? " || (value.operation !== 16 && value.operation !== 17 && value.operation !== 23 && value.operation !== 24)"
							: kind === 40
								? " || value.enabled > 1"
								: "";
		decoder = decoder.replace(
			/\n}\s*$/,
			`
 return createDecoder({fixedSize:${size}, read(bytes,offset) {
 if(bytes.length-offset !== ${size}) throw new Error("Invalid event length");
 const [value,end] = decoder.read(bytes,offset);
 if(value.version!==1 || value.kind!==${kind} || ${[86, 71, 69, 86, 69, 78, 84, 49].map((byte, index) => `value.magic[${index}] !== ${byte}`).join(" || ")}${tsExtra}) throw new Error("Invalid event record");
 return [value,end];
 }});
}

`,
		);
		eventSource = eventSource.slice(0, start) + decoder + eventSource.slice(end);
		await writeFile(eventPath, eventSource);
	}
	await writeFile(
		join(rust, "programs.rs"),
		"//! No deployed program identity. Supply program_address to each instruction.\n",
	);
}
