//! Frozen permission contract tests against v3 wallet and upstream token ELFs.
//! Register as a child of `signer_tests` so cryptographic fixtures remain shared.

use super::*;

mod expired;
mod native;
mod native_authorities;
mod revocation;
mod tokens;
#[path = "../signers/winternitz.rs"]
mod winternitz;

const ENROLL_SCOPED: u8 = 18;
const REVOKE_SCOPED: u8 = 19;
const CLOSE_POLICIES: u8 = 20;
const REVOKE_EPOCH: u8 = 21;

#[derive(Clone, Copy)]
pub(super) struct Grant {
    pub(super) record: Address,
    pub(super) policy: Address,
    pub(super) control: Address,
}

pub(super) fn grant(h: &Harness, record: Address) -> Grant {
    Grant {
        record,
        policy: Address::find_program_address(
            &[b"vegakey-grant-v1", h.wallet.as_ref(), record.as_ref()],
            &h.program,
        )
        .0,
        control: Address::find_program_address(
            &[b"vegakey-grants-v1", h.wallet.as_ref()],
            &h.program,
        )
        .0,
    }
}

pub(super) fn common(mode: u8, from: i64, until: i64, txs: u64) -> Vec<u8> {
    let mut out = vec![3, mode];
    out.extend_from_slice(&from.to_le_bytes());
    out.extend_from_slice(&until.to_le_bytes());
    out.extend_from_slice(&txs.to_le_bytes());
    out
}

fn native_policy(cap: u64, txs: u64) -> Vec<u8> {
    let mut out = common(0, NOW, NOW + 100, txs);
    out.push(2);
    out.extend_from_slice(&cap.to_le_bytes());
    out.extend_from_slice(&[0, 0, 0, 0, 0, 0]); // no tokens, any recipient, profile0
    out
}

pub(super) fn enrollment_action(h: &Harness, g: Grant, key: &Key, policy: &[u8]) -> Vec<u8> {
    let mut action = g.record.as_ref().to_vec();
    action.extend_from_slice(&h.nonce().to_le_bytes());
    action.push(key.algorithm());
    // Match the existing prepared15 -> identity64 enrollment contract.
    action.extend_from_slice(&enroll_action(g.record, key)[33..]);
    append_bytes(&mut action, policy);
    action
}

pub(super) fn vacant(h: &mut Harness, key: Address) {
    if !h.accounts.iter().any(|(k, _)| *k == key) {
        h.accounts.push((key, Account::default()));
    }
}

fn enrollment(
    h: &mut Harness,
    root: &Key,
    g: Grant,
    key: &Key,
    policy: &[u8],
    inline: bool,
) -> (Signed, Instruction) {
    let proof = Signed::new(
        h,
        root,
        ENROLL_SCOPED,
        &enrollment_action(h, g, key, policy),
    );
    let ix = operation(
        h,
        ENROLL_SCOPED,
        &proof,
        Some((g.record, true, true)),
        vec![
            AccountMeta::new(g.policy, false),
            AccountMeta::new(g.control, false),
            AccountMeta::new(h.payer, true),
            AccountMeta::new_readonly(SYSTEM, false),
        ],
        inline,
    );
    (proof, ix)
}

pub(super) fn enroll_grant(
    h: &mut Harness,
    root: &Key,
    record: Address,
    key: &Key,
    policy: &[u8],
    inline: bool,
) -> Grant {
    let g = grant(h, record);
    create_record(h, record, key.storage_len());
    if key.algorithm() == 0 {
        prepare(h, record, key, inline);
    }
    vacant(h, g.policy);
    vacant(h, g.control);
    let nonce = h.nonce();
    let (proof, ix) = enrollment(h, root, g, key, policy, inline);
    let units = h.accept(&transaction(&proof, ix));
    eprintln!(
        "Scoped18 algorithm={} inline={inline}: {units} CU",
        key.algorithm()
    );
    assert_eq!(h.nonce(), nonce + 1);
    assert_eq!(
        h.account(record).data[10],
        0,
        "enrollment must remain pending"
    );
    assert_eq!(&h.account(record).data[320..352], g.policy.as_ref());
    assert!(h.account(record).data[352..384].iter().all(|b| *b == 0));
    let d = &h.account(g.policy).data;
    assert_eq!(d.len(), 1536);
    assert_eq!(&d[..8], b"VGGRT001");
    assert_eq!(&d[16..48], h.wallet.as_ref());
    assert_eq!(u64_at(h, g.policy, 48), nonce);
    assert_eq!(&d[56..88], record.as_ref());
    assert_eq!(
        &d[200..232],
        hashv(&[b"vegakey-grant-policy-v1", policy]).as_ref()
    );
    assert_eq!(&d[256..256 + policy.len()], policy);
    assert!(d[256 + policy.len()..].iter().all(|b| *b == 0));
    assert_eq!(h.account(g.control).data.len(), 64);
    assert_eq!(&h.account(g.control).data[..8], b"VGGC0001");
    g
}

fn activate_grant(h: &mut Harness, g: Grant, key: &Key, inline: bool) {
    let proof = Signed::new(h, key, ACTIVATE, g.record.as_ref());
    let ix = operation(
        h,
        ACTIVATE,
        &proof,
        Some((g.record, true, false)),
        vec![],
        inline,
    );
    let units = h.accept(&transaction(&proof, ix));
    eprintln!("Scoped14 algorithm={}: {units} CU", key.algorithm());
    assert_eq!(h.account(g.record).data[10], 1);
    assert_eq!(&h.account(g.record).data[320..352], g.policy.as_ref());
}

pub(super) fn u64_at(h: &Harness, account: Address, offset: usize) -> u64 {
    u64::from_le_bytes(
        h.account(account).data[offset..offset + 8]
            .try_into()
            .unwrap(),
    )
}

fn scoped_proof(h: &Harness, g: Grant, key: &Key, kind: u8, inner: &[u8]) -> Signed {
    Signed::policy(
        h,
        key,
        kind,
        &selected(g.record, inner),
        u64_at(h, g.policy, 104),
        5,
        ORIGIN,
    )
}

fn execution(
    h: &mut Harness,
    g: Grant,
    proof: &Signed,
    kind: u8,
    calls: Vec<AccountMeta>,
    inline: bool,
) -> Instruction {
    let mut trailing = vec![
        AccountMeta::new(g.policy, false),
        AccountMeta::new_readonly(g.control, false),
        AccountMeta::new(h.vault, false),
    ];
    trailing.extend(calls);
    operation(
        h,
        kind,
        proof,
        Some((g.record, false, false)),
        trailing,
        inline,
    )
}

fn sol_metas(h: &Harness) -> Vec<AccountMeta> {
    vec![
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new(h.vault, false),
        AccountMeta::new(h.recipient, false),
    ]
}

fn send_sol(h: &mut Harness, g: Grant, key: &Key, amount: u64, inline: bool) {
    let proof = scoped_proof(
        h,
        g,
        key,
        EXECUTE,
        &sol_transfer(h.vault, h.recipient, amount),
    );
    let metas = sol_metas(h);
    let ix = execution(h, g, &proof, EXECUTE, metas, inline);
    let units = h.accept(&transaction(&proof, ix));
    eprintln!(
        "Scoped16 algorithm={} inline={inline}: {units} CU",
        key.algorithm()
    );
}

fn sol_batch(h: &Harness, amounts: &[u64]) -> Vec<u8> {
    let calls = amounts
        .iter()
        .map(|n| {
            (
                0,
                vec![(1, 3), (2, 2)],
                transfer(&h.vault, &h.recipient, *n).data,
            )
        })
        .collect::<Vec<_>>();
    batch(&[SYSTEM, h.vault, h.recipient], &calls)
}

fn admin(
    h: &mut Harness,
    root: &Key,
    kind: u8,
    action: &[u8],
    metas: Vec<AccountMeta>,
    inline: bool,
) {
    let proof = Signed::new(h, root, kind, action);
    let ix = operation(h, kind, &proof, None, metas, inline);
    h.accept(&transaction(&proof, ix));
}

fn reject_downstream_insufficient_funds(h: &Harness, instructions: &[Instruction]) {
    let result = h
        .svm
        .process_transaction_instructions(instructions, &h.accounts, Some(&h.payer));
    assert_eq!(
        result.program_result,
        mollusk_svm::result::types::TransactionProgramResult::Failure(
            instructions.len() - 1,
            solana_program_error::ProgramError::Custom(1)
        ),
        "must reach downstream insufficient funds rather than fail policy validation"
    );
    assert_eq!(
        result.resulting_accounts, h.accounts,
        "later CPI failed to roll back all accounts"
    );
}
