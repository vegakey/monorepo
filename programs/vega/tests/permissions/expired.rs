//! Permissionless cleanup runs against the actual wallet ELF with no root proof.
use super::*;

fn cleanup(h: &Harness, g: Grant) -> Instruction {
    Instruction {
        program_id: h.program,
        accounts: vec![
            AccountMeta::new(h.wallet, false),
            AccountMeta::new_readonly(g.record, false),
            AccountMeta::new(g.policy, false),
            AccountMeta::new(h.vault, false),
        ],
        data: vec![22],
    }
}

fn account_mut(h: &mut Harness, key: Address) -> &mut Account {
    &mut h.accounts.iter_mut().find(|(k, _)| *k == key).unwrap().1
}

fn reject_at(
    h: &Harness,
    instructions: &[Instruction],
    index: usize,
    error: solana_program_error::ProgramError,
) {
    let result = h
        .svm
        .process_transaction_instructions(instructions, &h.accounts, Some(&h.payer));
    assert_eq!(
        result.program_result,
        mollusk_svm::result::types::TransactionProgramResult::Failure(index, error)
    );
    assert_eq!(
        result.resulting_accounts, h.accounts,
        "must roll back all accounts"
    );
}

// Encode independently from the program's private encoder and compare the entire
// fixed record, including pre-close sequence, counters and policy hash.
fn expected_event(h: &Harness, g: Grant) -> String {
    let d = &h.account(g.policy).data;
    let mut bytes = b"VGEVENT1".to_vec();
    bytes.extend_from_slice(&[1, 18]);
    bytes.extend_from_slice(h.wallet.as_ref());
    bytes.extend_from_slice(&d[48..56]);
    bytes.extend_from_slice(g.record.as_ref());
    bytes.extend_from_slice(g.policy.as_ref());
    bytes.extend_from_slice(&d[232..240]); // enrollment epoch, no control lookup
    bytes.extend_from_slice(&h.nonce().to_le_bytes()); // observed, not consumed
    bytes.extend_from_slice(&d[104..112]);
    bytes.extend_from_slice(&d[200..232]);
    bytes.extend_from_slice(&d[112..200]);
    assert_eq!(bytes.len(), 258);
    let mut encoded = b64url(&bytes).replace('-', "+").replace('_', "/");
    while !encoded.len().is_multiple_of(4) {
        encoded.push('=');
    }
    format!("Program data: {encoded}")
}

fn assert_cleanup_event(h: &Harness, expected: String) {
    let logger = h.svm.logger.as_ref().unwrap().borrow();
    let records: Vec<_> = logger
        .get_recorded_content()
        .iter()
        .filter(|line| line.starts_with("Program data: "))
        .cloned()
        .collect();
    assert_eq!(records, vec![expected]);
}

fn policy_for_mode(mode: u8) -> Vec<u8> {
    match mode {
        0 => native_policy(20, 2),
        1 => {
            let mut p = common(1, NOW, NOW + 100, 2);
            p.push(1);
            p.extend_from_slice(SYSTEM.as_ref());
            p.push(0);
            p.extend_from_slice(&[0; 8]);
            p
        }
        _ => common(2, NOW, NOW + 100, 2),
    }
}

#[test]
fn expired_cleanup_exact_boundary_all_adapters() {
    for (mode, key) in [
        Key::ml_dsa(68),
        Key::Es256(es256::P256::generate()),
        Key::falcon(),
    ]
    .iter()
    .enumerate()
    {
        let (mut h, root) = es_root(true);
        let policy = policy_for_mode(mode as u8);
        let g = enroll_grant(&mut h, &root, address(100), key, &policy, true);
        activate_grant(&mut h, g, key, true);
        send_sol(&mut h, g, key, 1, true);
        let proof = scoped_proof(&h, g, key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
        let metas = sol_metas(&h);
        let spend = execution(&mut h, g, &proof, EXECUTE, metas, true);
        let ix = cleanup(&h, g);
        h.svm.sysvars.clock.unix_timestamp = NOW + 99;
        reject_at(
            &h,
            std::slice::from_ref(&ix),
            0,
            solana_program_error::ProgramError::Custom(5),
        );
        let wallet = h.account(h.wallet).clone();
        let record = h.account(g.record).clone();
        let control = h.account(g.control).clone();
        let payer = h.account(h.payer).clone();
        let recipient = h.account(h.recipient).clone();
        let rent = h.balance(g.policy);
        let vault = h.balance(h.vault);
        let expected = expected_event(&h, g);
        h.svm.sysvars.clock.unix_timestamp = NOW + 100;
        capture_events(&mut h);
        h.accept(std::slice::from_ref(&ix));
        assert_cleanup_event(&h, expected);
        assert_eq!(h.balance(h.vault), vault + rent);
        assert_eq!(h.account(h.wallet), &wallet);
        assert_eq!(h.account(g.record), &record);
        assert_eq!(h.account(g.control), &control);
        assert_eq!(h.account(h.payer), &payer);
        assert_eq!(h.account(h.recipient), &recipient);
        assert_eq!(&record.data[320..352], g.policy.as_ref());
        assert_eq!(h.account(g.policy).owner, SYSTEM);
        assert_eq!(h.balance(g.policy), 0);
        assert!(h.account(g.policy).data.is_empty());
        reject(&h, &[ix]);
        // Rewind only the test clock: closure must independently block a
        // fresh, otherwise valid assertion even when expiry cannot reject it.
        h.svm.sysvars.clock.unix_timestamp = NOW + 99;
        reject(&h, &transaction(&proof, spend.clone()));
        let mut without_policy = spend.clone();
        without_policy.accounts.drain(2..4);
        reject(&h, &transaction(&proof, without_policy));
        let (proof, reenroll) = enrollment(&mut h, &root, g, key, &policy, true);
        reject(&h, &transaction(&proof, reenroll));
    }
}

#[test]
fn expired_cleanup_rejects_wrong_accounts_privileges_wire_and_state() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &native_policy(20, 2),
        true,
    );
    let other = enroll_grant(
        &mut h,
        &root,
        address(101),
        &key,
        &native_policy(20, 2),
        true,
    );
    h.svm.sysvars.clock.unix_timestamp = NOW + 100;
    let good = cleanup(&h, g);
    for bytes in [
        vec![],
        vec![22, 0],
        vec![22, 0, 0],
        vec![0x96],
        vec![0x96, 0],
    ] {
        let mut ix = good.clone();
        ix.data = bytes;
        reject(&h, &[ix]);
    }
    // Payload, proof, control, refund and optional trailing accounts are absent
    // from this exact four-account contract.
    let mut extra = good.clone();
    extra
        .accounts
        .push(AccountMeta::new_readonly(g.control, false));
    reject(&h, &[extra]);
    for index in 0..4 {
        let mut missing = good.clone();
        missing.accounts.remove(index);
        reject(&h, &[missing]);
        let mut wrong = good.clone();
        wrong.accounts[index].pubkey = match index {
            1 => other.record,
            2 => other.policy,
            _ => h.recipient,
        };
        reject(&h, &[wrong]);
    }
    for index in [0, 2, 3] {
        let mut readonly = good.clone();
        readonly.accounts[index].is_writable = false;
        reject(&h, &[readonly]);
    }
    let mut writable_signer = good.clone();
    writable_signer.accounts[1].is_writable = true;
    reject(&h, &[writable_signer]);
    for index in 0..4 {
        for alias in 0..index {
            let mut ix = good.clone();
            ix.accounts[index].pubkey = ix.accounts[alias].pubkey;
            reject(&h, &[ix]);
        }
    }
    // Every account role rejects foreign ownership, nonempty/executable vaults
    // and executable state. Restore each fixture so one defect cannot mask another.
    let saved = h.accounts.clone();
    for address in [h.wallet, g.record, g.policy, h.vault] {
        account_mut(&mut h, address).owner = h.recipient;
        reject(&h, std::slice::from_ref(&good));
        h.accounts = saved.clone();
        account_mut(&mut h, address).executable = true;
        reject(&h, std::slice::from_ref(&good));
        h.accounts = saved.clone();
    }
    let vault = h.vault;
    account_mut(&mut h, vault).data.push(0);
    reject(&h, std::slice::from_ref(&good));
    h.accounts = saved.clone();
    for (address, offset) in [
        (g.record, 288),  // wrong parent
        (g.record, 320),  // immutable pointer
        (g.policy, 10),   // noncanonical bump
        (g.policy, 11),   // wrong signer algorithm
        (g.policy, 16),   // wrong parent
        (g.policy, 56),   // wrong signer
        (g.policy, 96),   // duplicated expiry differs from canonical policy
        (g.policy, 200),  // policy hash
        (g.policy, 256),  // unsupported policy version
        (g.policy, 1535), // nonzero padding
        (h.wallet, 9),    // wrong vault bump
    ] {
        account_mut(&mut h, address).data[offset] ^= 1;
        reject(&h, std::slice::from_ref(&good));
        h.accounts = saved.clone();
    }
    // A valid wallet for another parent cannot be substituted around this pair.
    let impostor = address(110);
    h.accounts.push((impostor, h.account(h.wallet).clone()));
    let mut wrong_parent = good.clone();
    wrong_parent.accounts[0].pubkey = impostor;
    reject(&h, &[wrong_parent]);
    h.accounts = saved;
    h.accept(&[good]); // positive control for the untouched pending signer
}

#[test]
fn expired_cleanup_ignores_control_and_root_nonce_but_never_closes_live_policies() {
    for inactive in 0..3 {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let g = enroll_grant(
            &mut h,
            &root,
            address(100),
            &key,
            &native_policy(20, 2),
            true,
        );
        match inactive {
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
        let wallet_key = h.wallet;
        account_mut(&mut h, wallet_key).data[16..24].copy_from_slice(&u64::MAX.to_le_bytes());
        // No control account is read, even if unavailable or malformed. Event
        // epoch must remain the original enrollment epoch after epoch revocation.
        account_mut(&mut h, g.control).data.fill(0);
        let before = h.accounts.clone();
        let expected = expected_event(&h, g);
        let ix = cleanup(&h, g);
        h.svm.sysvars.clock.unix_timestamp = NOW + 99;
        reject_at(
            &h,
            std::slice::from_ref(&ix),
            0,
            solana_program_error::ProgramError::Custom(5),
        );
        h.svm.sysvars.clock.unix_timestamp = NOW + 101;
        capture_events(&mut h);
        h.accept(&[ix]);
        assert_cleanup_event(&h, expected);
        for (address, account) in before {
            if address != g.policy && address != h.vault {
                assert_eq!(h.account(address), &account);
            }
        }
        assert_eq!(h.nonce(), u64::MAX);
    }
}

#[test]
fn expired_cleanup_overflow_and_busy_lock_fail_without_mutation() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &native_policy(20, 2),
        true,
    );
    h.svm.sysvars.clock.unix_timestamp = NOW + 100;
    let ix = cleanup(&h, g);
    let vault = h.vault;
    let original = h.balance(vault);
    account_mut(&mut h, vault).lamports = u64::MAX;
    reject_at(
        &h,
        std::slice::from_ref(&ix),
        0,
        solana_program_error::ProgramError::ArithmeticOverflow,
    );
    account_mut(&mut h, vault).lamports = original;
    let wallet = h.wallet;
    account_mut(&mut h, wallet).data[8] = 1;
    for data in [vec![22], vec![22, 0]] {
        let mut busy = ix.clone();
        busy.data = data;
        busy.accounts.truncate(1);
        reject_at(
            &h,
            &[busy],
            0,
            solana_program_error::ProgramError::Custom(2),
        );
    }
    account_mut(&mut h, wallet).data[8] = 0;
    h.accept(&[ix]);
}

#[test]
fn expired_cleanup_same_transaction_refund_cannot_revive_policy_or_fallback() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let policy = native_policy(20, 2);
    let g = enroll_grant(&mut h, &root, address(100), &key, &policy, true);
    activate_grant(&mut h, g, &key, true);
    let proof = scoped_proof(&h, g, &key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
    let metas = sol_metas(&h);
    let spend = execution(&mut h, g, &proof, EXECUTE, metas, true);
    // This assertion executes successfully before expiry and has no effect on
    // the harness state, establishing a valid proof/account positive control.
    let control = h.svm.process_transaction_instructions(
        &transaction(&proof, spend.clone()),
        &h.accounts,
        Some(&h.payer),
    );
    assert!(control.raw_result.is_ok());
    let mut without_policy = spend.clone();
    without_policy.accounts.drain(2..4);
    h.svm.sysvars.clock.unix_timestamp = NOW + 100;
    let close = cleanup(&h, g);
    let fund = transfer(&h.payer, &g.policy, 1_000_000);
    // Both components work independently. Closing and refunding within one
    // transaction leaves a System-owned empty policy, never stale program data.
    let before = h.accounts.clone();
    h.accept(&[close.clone(), fund.clone()]);
    assert_eq!(h.account(g.policy).owner, SYSTEM);
    assert!(h.account(g.policy).data.is_empty());
    assert_eq!(h.balance(g.policy), 1_000_000);
    h.svm.sysvars.clock.unix_timestamp = NOW + 99;
    reject(&h, &transaction(&proof, spend.clone()));
    reject(&h, &transaction(&proof, without_policy.clone()));
    // Root-approved recreation with this immutable record still rejects while
    // the refreshed policy would be unexpired. No caller can clear the pointer.
    let (root_proof, reenroll) = enrollment(&mut h, &root, g, &key, &policy, true);
    reject(&h, &transaction(&root_proof, reenroll));
    h.accounts = before;
    h.svm.sysvars.clock.unix_timestamp = NOW + 100;
    for spend in [spend, without_policy] {
        let mut tx = vec![close.clone(), fund.clone()];
        tx.extend(transaction(&proof, spend));
        reject_at(
            &h,
            &tx,
            2,
            solana_program_error::ProgramError::IncorrectProgramId,
        );
    }
    reject_at(
        &h,
        &[close.clone(), fund, close],
        2,
        solana_program_error::ProgramError::IncorrectProgramId,
    );
}
