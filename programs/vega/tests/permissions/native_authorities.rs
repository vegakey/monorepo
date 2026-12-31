//! Native-address contract fixtures. Top-level flags are Mollusk privileges;
//! the second compiled wallet below establishes actual invoke_signed behavior.
use super::*;

const SINGLE: u8 = 23;
const MANY: u8 = 24;

fn native_action(h: &Harness, g: Grant, authority: Address, policy: &[u8]) -> Vec<u8> {
    let mut action = g.record.as_ref().to_vec();
    action.extend_from_slice(&h.nonce().to_le_bytes());
    action.push(4);
    action.extend_from_slice(authority.as_ref());
    append_bytes(&mut action, policy);
    action
}

fn native_enrollment(
    h: &mut Harness,
    root: &Key,
    g: Grant,
    action: &[u8],
) -> (Signed, Instruction) {
    let proof = Signed::new(h, root, ENROLL_SCOPED, action);
    let payer = h.payer;
    let ix = operation(
        h,
        ENROLL_SCOPED,
        &proof,
        Some((g.record, true, true)),
        vec![
            AccountMeta::new(g.policy, false),
            AccountMeta::new(g.control, false),
            AccountMeta::new(payer, true),
            AccountMeta::new_readonly(SYSTEM, false),
        ],
        true,
    );
    (proof, ix)
}

pub(super) fn enroll_native(
    h: &mut Harness,
    root: &Key,
    record: Address,
    authority: Address,
    policy: &[u8],
) -> Grant {
    let g = grant(h, record);
    create_record(h, record, 416);
    vacant(h, authority);
    vacant(h, g.policy);
    vacant(h, g.control);
    let action = native_action(h, g, authority, policy);
    let (proof, ix) = native_enrollment(h, root, g, &action);
    let nonce = h.nonce();
    h.accept(&transaction(&proof, ix));
    let d = &h.account(record).data;
    assert_eq!(d.len(), 416);
    assert_eq!(&d[..8], b"VGSIG001");
    assert_eq!(d[12], 4);
    assert_eq!(d[10], 1, "native enrollment is immediately active");
    assert_eq!(&d[288..320], h.wallet.as_ref());
    assert_eq!(&d[320..352], g.policy.as_ref());
    assert!(d[352..384].iter().all(|b| *b == 0));
    assert_eq!(&d[384..416], authority.as_ref());
    assert_eq!(h.account(g.policy).data[11], 4);
    assert_eq!(u64_at(h, g.policy, 48), nonce);
    assert_eq!(&h.account(g.policy).data[256..256 + policy.len()], policy);
    assert_eq!(h.nonce(), nonce + 1);
    g
}

pub(super) fn native_execution(
    h: &Harness,
    g: Grant,
    authority: Address,
    kind: u8,
    inner: &[u8],
    metas: Vec<AccountMeta>,
) -> Instruction {
    let mut data = vec![kind];
    data.extend_from_slice(&u64_at(h, g.policy, 104).to_le_bytes());
    data.extend_from_slice(&(NOW + 100).to_le_bytes());
    append_bytes(&mut data, inner);
    let mut accounts = vec![
        AccountMeta::new(h.wallet, false),
        AccountMeta::new_readonly(authority, true),
        AccountMeta::new_readonly(g.record, false),
        AccountMeta::new(g.policy, false),
        AccountMeta::new_readonly(g.control, false),
        AccountMeta::new(h.vault, false),
    ];
    accounts.extend(metas);
    Instruction::new_with_bytes(h.program, &data, accounts)
}

fn sol(h: &Harness, g: Grant, authority: Address, amount: u64) -> Instruction {
    native_execution(
        h,
        g,
        authority,
        SINGLE,
        &sol_transfer(h.vault, h.recipient, amount),
        sol_metas(h),
    )
}

#[test]
fn native_authority_single_batch_exact_privileges_replay_and_caps() {
    let (mut h, root) = es_root(true);
    let authority = h.payer; // Writable fee payer still never becomes an inner signer.
    let g = enroll_native(&mut h, &root, address(100), authority, &native_policy(6, 2));
    let before = h.balance(h.recipient);
    let nonce = h.nonce();
    let ix = sol(&h, g, authority, 2);
    for index in [0, 3, 5, 7, 8] {
        let mut bad = ix.clone();
        bad.accounts[index].is_writable = false;
        // The duplicate vault's merged privilege must be removed at both slots.
        if index == 5 || index == 7 {
            bad.accounts[5].is_writable = false;
            bad.accounts[7].is_writable = false;
        }
        reject(&h, &[bad]);
    }
    let mut missing = ix.clone();
    missing.accounts[1].is_signer = false;
    // Payer has ambient signer privilege, so use another approved address below for missing signer.
    missing.accounts[1].pubkey = h.delegate;
    reject(&h, &[missing]);
    let mut wrong = ix.clone();
    wrong.accounts[1].pubkey = h.delegate;
    reject(&h, &[wrong]);
    let mut absent = ix.clone();
    absent.accounts.remove(1);
    reject(&h, &[absent]);
    h.accept(std::slice::from_ref(&ix));
    reject(&h, &[ix]);
    assert_eq!(h.nonce(), nonce + 1);
    assert_eq!(u64_at(&h, g.policy, 104), 1);
    assert_eq!(u64_at(&h, g.policy, 128), 4);
    let over = native_execution(
        &h,
        g,
        authority,
        MANY,
        &sol_batch(&h, &[2, 3]),
        sol_metas(&h),
    );
    reject(&h, &[over]);
    let batch = native_execution(
        &h,
        g,
        authority,
        MANY,
        &sol_batch(&h, &[2, 2]),
        sol_metas(&h),
    );
    h.accept(std::slice::from_ref(&batch));
    assert_eq!(h.balance(h.recipient), before + 6);
    assert_eq!(h.nonce(), nonce + 2);
    assert_eq!(u64_at(&h, g.policy, 104), 2);
    assert_eq!(u64_at(&h, g.policy, 112), 0);
    assert_eq!(u64_at(&h, g.policy, 128), 0);
    reject(&h, &[batch]);
    reject(&h, &[sol(&h, g, authority, 1)]);
}

#[test]
fn native_authority_root18_exact_commitment_lengths_marker_nonce_and_aliases() {
    let (mut h, root) = es_root(true);
    let g = grant(&h, address(100));
    create_record(&mut h, g.record, 416);
    vacant(&mut h, g.policy);
    vacant(&mut h, g.control);
    let good = native_action(&h, g, h.delegate, &native_policy(10, 0));
    let mut invalid = Vec::new();
    let mut a = good.clone();
    a[32] ^= 1;
    invalid.push(a);
    let mut a = good.clone();
    a[40] = 5;
    invalid.push(a);
    let mut a = good.clone();
    a.push(0);
    invalid.push(a);
    invalid.push(good[..good.len() - 1].to_vec());
    let mut a = good.clone();
    a[73] ^= 1;
    invalid.push(a);
    let mut a = good.clone();
    a[75] = 2;
    invalid.push(a); // v2 policy forbidden
    for alias in [
        h.wallet,
        h.vault,
        g.record,
        g.policy,
        g.control,
        h.program,
        Address::default(),
    ] {
        let mut a = good.clone();
        a[41..73].copy_from_slice(alias.as_ref());
        invalid.push(a);
    }
    for action in invalid {
        let (p, ix) = native_enrollment(&mut h, &root, g, &action);
        reject(&h, &transaction(&p, ix));
    }
    let (p, mut ix) = native_enrollment(&mut h, &root, g, &good);
    // Mutate only the committed address after signing.
    ix.data[1 + 18 + 41] ^= 1;
    reject(&h, &transaction(&p, ix));
    let (p, ix) = native_enrollment(&mut h, &root, g, &good);
    h.accept(&transaction(&p, ix));
    assert_eq!(h.account(g.record).data[10], 1);
}

#[test]
fn native_authority_strict_wire_deadlines_missing_signer_and_counter_exhaustion() {
    let (mut h, root) = es_root(true);
    let authority = h.delegate;
    let g = enroll_native(
        &mut h,
        &root,
        address(100),
        authority,
        &native_policy(100, 0),
    );
    let good = sol(&h, g, authority, 1);
    let mut bad = good.clone();
    bad.accounts[1].is_signer = false;
    reject(&h, &[bad]);
    for offset in [1, 17] {
        let mut bad = good.clone();
        bad.data[offset] ^= 1;
        reject(&h, &[bad]);
    }
    let mut bad = good.clone();
    bad.data.push(0);
    reject(&h, &[bad]);
    let mut bad = good.clone();
    bad.data.pop();
    reject(&h, &[bad]);
    for tag in [0x80 | SINGLE, 0x80 | MANY] {
        let mut bad = good.clone();
        bad.data[0] = tag;
        reject(&h, &[bad]);
    }
    for deadline in [NOW, NOW - 1] {
        let mut bad = good.clone();
        bad.data[9..17].copy_from_slice(&deadline.to_le_bytes());
        reject(&h, &[bad]);
    }
    h.svm.sysvars.clock.unix_timestamp = NOW + 100;
    reject(&h, std::slice::from_ref(&good));
    h.svm.sysvars.clock.unix_timestamp = NOW;
    // The instruction deadline and policy lifetime are independent. Chain time
    // must precede both, even when this deadline extends beyond policy expiry.
    let mut later_deadline = good.clone();
    later_deadline.data[9..17].copy_from_slice(&(NOW + 101).to_le_bytes());
    let r = h
        .svm
        .process_transaction_instructions(&[later_deadline], &h.accounts, Some(&h.payer));
    assert!(
        r.raw_result.is_ok(),
        "independent deadline control failed: {:?}",
        r.raw_result
    );
    for (account, offset) in [(g.policy, 104), (h.wallet, 16)] {
        let saved = h.accounts.clone();
        h.accounts
            .iter_mut()
            .find(|(k, _)| *k == account)
            .unwrap()
            .1
            .data[offset..offset + 8]
            .copy_from_slice(&u64::MAX.to_le_bytes());
        reject(&h, &[sol(&h, g, authority, 1)]);
        h.accounts = saved;
    }
    h.accept(&[good]); // Deadline equal to policy expiry is valid.
}

#[test]
fn native_authority_revoke_epoch_cleanup_preserve_immutable_record() {
    for mode in 0..3 {
        let (mut h, root) = es_root(true);
        let authority = h.delegate;
        let g = enroll_native(
            &mut h,
            &root,
            address(100),
            authority,
            &native_policy(10, 0),
        );
        let ix = sol(&h, g, authority, 1);
        match mode {
            0 => revoke(&mut h, &root, g.record, true),
            1 => admin(
                &mut h,
                &root,
                REVOKE_SCOPED,
                &[&[1][..], g.record.as_ref()].concat(),
                vec![
                    AccountMeta::new(g.record, false),
                    AccountMeta::new(g.policy, false),
                ],
                true,
            ),
            _ => admin(
                &mut h,
                &root,
                REVOKE_EPOCH,
                &1u64.to_le_bytes(),
                vec![AccountMeta::new(g.control, false)],
                true,
            ),
        }
        reject(&h, std::slice::from_ref(&ix));
        let record = h.account(g.record).clone();
        let refund = h.recipient;
        let action = [&[1][..], g.record.as_ref(), refund.as_ref()].concat();
        admin(
            &mut h,
            &root,
            CLOSE_POLICIES,
            &action,
            vec![
                AccountMeta::new_readonly(g.control, false),
                AccountMeta::new_readonly(g.record, false),
                AccountMeta::new(g.policy, false),
                AccountMeta::new(refund, false),
            ],
            true,
        );
        assert_eq!(h.account(g.record), &record);
        assert_eq!(&record.data[320..352], g.policy.as_ref());
        assert_eq!(&record.data[384..416], authority.as_ref());
        reject(&h, &[ix]);
    }
}

#[test]
fn native_authority_batch_downstream_failure_rolls_back_both_counters_and_exact_retry() {
    let (mut h, root) = es_root(true);
    let caller = add_caller(&mut h);
    let caller_nonce = u64_at(&h, caller.wallet, 16);
    let authority = caller.vault;
    let g = enroll_native(
        &mut h,
        &root,
        address(100),
        authority,
        &native_policy(100_000_000, 3),
    );
    let amount = h.balance(h.vault) / 2 + 1;
    // Both component calls independently reach and pass the real System program.
    for _ in 0..2 {
        let inner = sol(&h, g, authority, amount);
        let outer = through_caller(&mut h, caller, &inner);
        let r = h
            .svm
            .process_transaction_instructions(&[outer], &h.accounts, Some(&h.payer));
        assert!(
            r.raw_result.is_ok(),
            "invalid downstream component: {:?}",
            r.raw_result
        );
    }
    let ix = native_execution(
        &h,
        g,
        authority,
        MANY,
        &sol_batch(&h, &[amount, amount]),
        sol_metas(&h),
    );
    let ix = through_caller(&mut h, caller, &ix);
    let nonce = h.nonce();
    let before = h.balance(h.recipient);
    reject_downstream_insufficient_funds(&h, std::slice::from_ref(&ix));
    assert_eq!(h.nonce(), nonce);
    assert_eq!(u64_at(&h, g.policy, 104), 0);
    assert_eq!(u64_at(&h, g.policy, 112), 3);
    assert_eq!(u64_at(&h, g.policy, 128), 100_000_000);
    assert_eq!(h.account(h.wallet).data[8], 0);
    assert_eq!(u64_at(&h, caller.wallet, 16), caller_nonce);
    assert_eq!(h.account(caller.wallet).data[8], 0);
    h.accept(&[transfer(&h.payer, &h.vault, amount)]);
    h.accept(&[ix]);
    assert_eq!(h.balance(h.recipient), before + 2 * amount);
    assert_eq!(h.nonce(), nonce + 1);
    assert_eq!(u64_at(&h, g.policy, 104), 1);
    assert_eq!(u64_at(&h, g.policy, 112), 2);
    assert_eq!(u64_at(&h, g.policy, 128), 100_000_000 - 2 * amount);
    assert_eq!(h.account(h.wallet).data[8], 0);
    assert_eq!(u64_at(&h, caller.wallet, 16), caller_nonce + 1);
    assert_eq!(h.account(caller.wallet).data[8], 0);
}

#[derive(Clone, Copy)]
struct Caller {
    program: Address,
    wallet: Address,
    vault: Address,
}

fn add_caller(h: &mut Harness) -> Caller {
    let caller = Caller {
        program: address(7),
        wallet: address(8),
        vault: Address::find_program_address(&[VAULT_SEED, address(8).as_ref()], &address(7)).0,
    };
    sbpf::add_wallet(&mut h.svm, &caller.program);
    h.accounts.push((
        h.program,
        mollusk_svm::program::create_program_account_loader_v3(&h.program),
    ));
    h.accounts.push((
        caller.program,
        mollusk_svm::program::create_program_account_loader_v3(&caller.program),
    ));
    vacant(h, caller.wallet);
    h.accounts
        .push((caller.vault, Account::new(1_000_000, 0, &SYSTEM)));
    let saved = (h.program, h.wallet, h.vault);
    (h.program, h.wallet, h.vault) = (caller.program, caller.wallet, caller.vault);
    h.accept(&[create_account(
        &h.payer,
        &h.wallet,
        h.svm.sysvars.rent.minimum_balance(WALLET_LEN),
        WALLET_LEN as u64,
        &h.program,
    )]);
    h.accept(&[h.inline_init(7, &h.initialization())]);
    activate_wallet(h, &Key::ml_dsa(42), true);
    (h.program, h.wallet, h.vault) = saved;
    caller
}

// Root kind10's compact table represents repeated target-wallet vault indices.
// Only the caller vault is synthesized as signer by the compiled outer program.
fn through_caller(h: &mut Harness, caller: Caller, inner: &Instruction) -> Instruction {
    let mut table = vec![AccountMeta::new_readonly(inner.program_id, false)];
    let mut metas = Vec::new();
    for m in &inner.accounts {
        let index = if let Some(index) = table.iter().position(|x| x.pubkey == m.pubkey) {
            table[index].is_writable |= m.is_writable;
            index
        } else {
            table.push(AccountMeta {
                pubkey: m.pubkey,
                is_signer: false,
                is_writable: m.is_writable,
            });
            table.len() - 1
        };
        metas.push((
            index as u8,
            u8::from(m.is_signer) | (u8::from(m.is_writable) << 1),
        ));
    }
    let keys: Vec<_> = table.iter().map(|x| x.pubkey).collect();
    let action = batch(&keys, &[(0, metas, inner.data.clone())]);
    let saved = (h.program, h.wallet, h.vault);
    (h.program, h.wallet, h.vault) = (caller.program, caller.wallet, caller.vault);
    let proof = h.authorization(10, &action, h.nonce(), EXPIRY);
    let ix = h.batch_root(&proof, table);
    (h.program, h.wallet, h.vault) = saved;
    ix
}

#[test]
fn native_authority_real_compiled_pda_cpi_single_batch_and_foreign_or_unsigned_fail() {
    let (mut h, root) = es_root(true);
    let caller = add_caller(&mut h);
    let caller_nonce = u64_at(&h, caller.wallet, 16);
    let g = enroll_native(
        &mut h,
        &root,
        address(100),
        caller.vault,
        &native_policy(20, 0),
    );
    // This is a real PDA belonging to a different program. The caller cannot sign it.
    let foreign =
        Address::find_program_address(&[VAULT_SEED, caller.wallet.as_ref()], &address(9)).0;
    vacant(&mut h, foreign);
    let other = enroll_native(&mut h, &root, address(101), foreign, &native_policy(20, 0));
    let wrong = sol(&h, other, caller.vault, 1);
    let wrong = through_caller(&mut h, caller, &wrong);
    reject(&h, &[wrong]);
    let unsigned = sol(&h, g, caller.vault, 1);
    let mut unsigned = unsigned;
    unsigned.accounts[1].is_signer = false;
    let unsigned = through_caller(&mut h, caller, &unsigned);
    reject(&h, &[unsigned]);
    let unowned = sol(&h, other, foreign, 1);
    let unowned = through_caller(&mut h, caller, &unowned);
    reject(&h, &[unowned]);
    let before = h.balance(h.recipient);
    let nonce = h.nonce();
    for (kind, action) in [
        (SINGLE, sol_transfer(h.vault, h.recipient, 2)),
        (MANY, sol_batch(&h, &[3, 4])),
    ] {
        let inner = native_execution(&h, g, caller.vault, kind, &action, sol_metas(&h));
        let outer = through_caller(&mut h, caller, &inner);
        assert!(
            !outer
                .accounts
                .iter()
                .any(|m| m.pubkey == caller.vault && m.is_signer),
            "PDA was falsely marked as transaction signer"
        );
        h.accept(std::slice::from_ref(&outer));
        reject(&h, &[outer]);
    }
    assert_eq!(h.balance(h.recipient), before + 9);
    assert_eq!(h.nonce(), nonce + 2);
    assert_eq!(u64_at(&h, g.policy, 104), 2);
    assert_eq!(u64_at(&h, g.policy, 128), 11);
    assert_eq!(u64_at(&h, other.policy, 104), 0);
    assert_eq!(u64_at(&h, caller.wallet, 16), caller_nonce + 2);
    assert_eq!(h.account(caller.wallet).data[8], 0);
}

#[test]
fn native_authority_never_forwards_signer_and_rejects_protected_target_or_metas() {
    let (mut h, root) = es_root(true);
    let authority = h.payer;
    let g = enroll_native(
        &mut h,
        &root,
        address(100),
        authority,
        &common(2, NOW, NOW + 100, 0),
    );
    let before = h.balance(authority);
    for flags in [0, 1, 2, 3] {
        let inner = call(
            SYSTEM,
            &[(authority, flags), (h.recipient, 2)],
            &transfer(&authority, &h.recipient, 1).data,
        );
        let ix = native_execution(
            &h,
            g,
            authority,
            SINGLE,
            &inner,
            vec![
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new(authority, false),
                AccountMeta::new(h.recipient, false),
            ],
        );
        reject(&h, &[ix]);
    }
    for alias in [
        h.wallet, authority, g.record, g.policy, g.control, h.program,
    ] {
        let inner = call(
            SYSTEM,
            &[(h.vault, 3), (alias, 0)],
            &transfer(&h.vault, &alias, 1).data,
        );
        let ix = native_execution(
            &h,
            g,
            authority,
            SINGLE,
            &inner,
            vec![
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new(h.vault, false),
                AccountMeta::new_readonly(alias, false),
            ],
        );
        reject(&h, &[ix]);
        let inner = call(alias, &[], &[]);
        let ix = native_execution(
            &h,
            g,
            authority,
            SINGLE,
            &inner,
            vec![AccountMeta::new_readonly(alias, false)],
        );
        reject(&h, &[ix]);
    }
    // Batch tables exclude the same protected aliases, even without signer flags.
    for alias in [
        h.wallet, authority, g.record, g.policy, g.control, h.program,
    ] {
        let table = [SYSTEM, h.vault, alias];
        let inner = batch(
            &table,
            &[(0, vec![(1, 3), (2, 0)], transfer(&h.vault, &alias, 1).data)],
        );
        let ix = native_execution(
            &h,
            g,
            authority,
            MANY,
            &inner,
            vec![
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new(h.vault, false),
                AccountMeta::new_readonly(alias, false),
            ],
        );
        reject(&h, &[ix]);
    }
    // Executable and wallet-program-owned authorities fail even with exact stored identity.
    for (owner, executable) in [(h.program, false), (SYSTEM, true)] {
        let saved = h.accounts.clone();
        let a = &mut h
            .accounts
            .iter_mut()
            .find(|(k, _)| *k == authority)
            .unwrap()
            .1;
        a.owner = owner;
        a.executable = executable;
        reject(&h, &[sol(&h, g, authority, 1)]);
        h.accounts = saved;
    }
    assert_eq!(h.balance(authority), before);
    h.accept(&[sol(&h, g, authority, 1)]);
    let delegate = h.delegate;
    let other = enroll_native(
        &mut h,
        &root,
        address(101),
        delegate,
        &common(2, NOW, NOW + 100, 0),
    );
    let inner = call(
        SYSTEM,
        &[(authority, 3), (h.recipient, 2)],
        &transfer(&authority, &h.recipient, 1).data,
    );
    let ix = native_execution(
        &h,
        other,
        delegate,
        SINGLE,
        &inner,
        vec![
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new(authority, false),
            AccountMeta::new(h.recipient, false),
        ],
    );
    reject(&h, &[ix]); // A distinct fee payer's ambient signature is excluded too.
}

#[test]
fn native_authority_busy_precedes_body_and_sibling_selection() {
    let (mut h, root) = es_root(true);
    let caller = add_caller(&mut h);
    let authority = h.delegate;
    let a = enroll_native(
        &mut h,
        &root,
        address(100),
        authority,
        &native_policy(10, 0),
    );
    let b = enroll_native(
        &mut h,
        &root,
        address(101),
        authority,
        &native_policy(10, 0),
    );
    h.accounts
        .iter_mut()
        .find(|(k, _)| *k == h.wallet)
        .unwrap()
        .1
        .data[8] = 1;
    for g in [a, b] {
        for tag in [SINGLE, MANY] {
            let mut ix = sol(&h, g, authority, 1);
            ix.data = vec![tag];
            ix.accounts.truncate(1);
            let r = h.svm.process_instruction(&ix, &h.accounts);
            assert_eq!(
                r.raw_result,
                Err(solana_instruction::error::InstructionError::Custom(2))
            );
            assert_eq!(r.resulting_accounts, h.accounts);
            // The same malformed entry through a compiled caller must see BUSY
            // before account-count, selected-record or body validation.
            let mut ix = sol(&h, g, authority, 1);
            ix.accounts[1].is_signer = false;
            ix.data = vec![tag];
            let outer = through_caller(&mut h, caller, &ix);
            let r = h
                .svm
                .process_transaction_instructions(&[outer], &h.accounts, Some(&h.payer));
            assert_eq!(
                r.program_result,
                mollusk_svm::result::types::TransactionProgramResult::Failure(
                    0,
                    solana_program_error::ProgramError::Custom(2)
                )
            );
            assert_eq!(r.resulting_accounts, h.accounts);
        }
    }
}

#[test]
fn native_authority_independent_siblings_require_exact_record_policy_control_and_vault() {
    let (mut h, root) = es_root(true);
    let authority = h.delegate;
    let a = enroll_native(&mut h, &root, address(100), authority, &native_policy(3, 0));
    let b = enroll_native(&mut h, &root, address(101), authority, &native_policy(4, 0));
    for g in [a, b] {
        let good = sol(&h, g, authority, 1);
        for index in [2, 3, 4, 5] {
            let mut bad = good.clone();
            bad.accounts.remove(index);
            reject(&h, &[bad]);
            let mut bad = good.clone();
            bad.accounts[index].pubkey = h.recipient;
            reject(&h, &[bad]);
        }
        let mut cross = good.clone();
        cross.accounts[3].pubkey = if g.record == a.record {
            b.policy
        } else {
            a.policy
        };
        reject(&h, &[cross]);
        let saved = h.accounts.clone();
        *h.accounts.iter_mut().find(|(k, _)| *k == g.policy).unwrap() =
            (g.policy, Account::default());
        reject(&h, std::slice::from_ref(&good));
        h.accounts = saved;
        h.accept(&[good]);
    }
    assert_eq!(u64_at(&h, a.policy, 104), 1);
    assert_eq!(u64_at(&h, b.policy, 104), 1);
    assert_eq!(u64_at(&h, a.policy, 128), 2);
    assert_eq!(u64_at(&h, b.policy, 128), 3);
}

#[test]
fn native_authority_retired_wire_and_inline_cpi_guards_reject_before_body() {
    let (mut h, root) = es_root(true);
    let caller = add_caller(&mut h);
    // Both a valid root proof and an invalid body must stop at the CPI guard.
    let g = enroll_native(
        &mut h,
        &root,
        address(100),
        caller.vault,
        &native_policy(10, 0),
    );
    let proof = Signed::new(&h, &root, REVOKE_EPOCH, &1u64.to_le_bytes());
    let valid = operation(
        &mut h,
        REVOKE_EPOCH,
        &proof,
        None,
        vec![AccountMeta::new(g.control, false)],
        true,
    );
    // Retired wire forms fail at top level before account or body parsing.
    for tag in [
        0,
        1,
        2,
        3,
        4,
        5,
        6,
        7,
        8,
        9,
        10,
        11,
        12,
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
        0x80,
        0x81,
        0x83,
        0x84,
        0x85,
        0x86,
        0x8c,
        0x80 | SINGLE,
        0x80 | MANY,
    ] {
        let retired =
            Instruction::new_with_bytes(h.program, &[tag], vec![AccountMeta::new(h.wallet, false)]);
        let r = h
            .svm
            .process_transaction_instructions(&[retired], &h.accounts, Some(&h.payer));
        assert_eq!(
            r.program_result,
            mollusk_svm::result::types::TransactionProgramResult::Failure(
                0,
                solana_program_error::ProgramError::InvalidInstructionData,
            ),
            "retired wire tag {tag} reached body parsing",
        );
        assert_eq!(r.resulting_accounts, h.accounts);
    }
    // The invocation guard precedes wire parsing for every non-native route.
    for tag in [
        0,
        1,
        2,
        3,
        4,
        5,
        6,
        7,
        8,
        9,
        10,
        11,
        12,
        13,
        14,
        15,
        16,
        17,
        18,
        19,
        20,
        21,
        0x80 | SINGLE,
        0x80 | MANY,
        0x82,
        0x87,
        0x88,
        0x89,
        0x8a,
        0x8b,
        0x8d,
        0x8e,
        0x8f,
        0x90,
        0x91,
        0x92,
        0x93,
        0x94,
        0x95,
        0xa8,
        0xa9,
        0xaa,
        0xab,
        22,
    ] {
        let inner =
            Instruction::new_with_bytes(h.program, &[tag], vec![AccountMeta::new(h.wallet, false)]);
        let outer = through_caller(&mut h, caller, &inner);
        let r = h
            .svm
            .process_transaction_instructions(&[outer], &h.accounts, Some(&h.payer));
        assert_eq!(
            r.program_result,
            mollusk_svm::result::types::TransactionProgramResult::Failure(
                0,
                solana_program_error::ProgramError::Custom(5)
            ),
            "non-native tag {tag} did not stop at top-level guard"
        );
        assert_eq!(r.resulting_accounts, h.accounts);
    }
    let control = h.svm.process_transaction_instructions(
        &transaction(&proof, valid.clone()),
        &h.accounts,
        Some(&h.payer),
    );
    assert!(
        control.raw_result.is_ok(),
        "inline revocation positive control failed: {:?}",
        control.raw_result
    );
    let outer = through_caller(&mut h, caller, &valid);
    let r = h.svm.process_transaction_instructions(
        &transaction(&proof, outer),
        &h.accounts,
        Some(&h.payer),
    );
    assert_eq!(
        r.program_result,
        mollusk_svm::result::types::TransactionProgramResult::Failure(
            1,
            solana_program_error::ProgramError::Custom(5)
        )
    );
    assert_eq!(r.resulting_accounts, h.accounts);
}

#[test]
fn native_authority_is_scoped_only_and_never_uses_signature_activation_or_execution() {
    let (mut h, root) = es_root(true);
    let authority = h.delegate;
    let g = enroll_native(
        &mut h,
        &root,
        address(100),
        authority,
        &native_policy(10, 0),
    );
    let root_proof = Signed::new(&h, &root, REVOKE_EPOCH, &1u64.to_le_bytes());
    let root_ix = operation(
        &mut h,
        REVOKE_EPOCH,
        &root_proof,
        None,
        vec![AccountMeta::new(g.control, false)],
        true,
    );
    for (offset, value) in [(12, 4), (13, 0)] {
        let saved = h.accounts.clone();
        h.accounts
            .iter_mut()
            .find(|(key, _)| *key == h.wallet)
            .unwrap()
            .1
            .data[offset] = value;
        reject(&h, &[sol(&h, g, authority, 1)]);
        let batch = native_execution(&h, g, authority, MANY, &sol_batch(&h, &[1]), sol_metas(&h));
        reject(&h, &[batch]);
        if offset == 12 {
            // A native marker in the wallet header cannot authorize root work.
            reject(&h, &transaction(&root_proof, root_ix.clone()));
        }
        h.accounts = saved;
    }
    for kind in [ACTIVATE, EXECUTE, BATCH] {
        let inner = if kind == BATCH {
            sol_batch(&h, &[1])
        } else if kind == EXECUTE {
            sol_transfer(h.vault, h.recipient, 1)
        } else {
            vec![]
        };
        let action = if kind == ACTIVATE {
            g.record.as_ref().to_vec()
        } else {
            selected(g.record, &inner)
        };
        let proof = Signed::new(&h, &root, kind, &action);
        let metas = if kind == ACTIVATE {
            vec![]
        } else {
            vec![
                AccountMeta::new(g.policy, false),
                AccountMeta::new_readonly(g.control, false),
                AccountMeta::new(h.vault, false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new(h.vault, false),
                AccountMeta::new(h.recipient, false),
            ]
        };
        let ix = operation(
            &mut h,
            kind,
            &proof,
            Some((g.record, kind == ACTIVATE, false)),
            metas,
            true,
        );
        reject(&h, &transaction(&proof, ix));
    }
    let record = address(101);
    create_record(&mut h, record, 416);
    let action = [record.as_ref(), &[4], authority.as_ref()].concat();
    let proof = Signed::new(&h, &root, 12, &action);
    let ix = operation(&mut h, 12, &proof, Some((record, true, true)), vec![], true);
    reject(&h, &transaction(&proof, ix));
    assert!(h.account(record).data.iter().all(|b| *b == 0));
    h.accept(&[sol(&h, g, authority, 1)]);
}
