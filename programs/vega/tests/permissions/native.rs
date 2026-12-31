use super::*;

#[test]
fn scoped_atomic_enrollment_possession_and_all_adapters_preserve_shared_nonce() {
    for (index, key) in [
        Key::falcon(),
        Key::ml_dsa(67),
        Key::Es256(es256::P256::generate()),
    ]
    .iter()
    .enumerate()
    {
        {
            let inline = true;
            let (mut h, root) = es_root(inline);
            let policy = native_policy(21, 2);
            let g = enroll_grant(
                &mut h,
                &root,
                address(100 + index as u8),
                key,
                &policy,
                inline,
            );
            let proof = scoped_proof(&h, g, key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
            let metas = sol_metas(&h);
            let ix = execution(&mut h, g, &proof, EXECUTE, metas, inline);
            reject(&h, &transaction(&proof, ix));
            activate_grant(&mut h, g, key, inline);
            let nonce = h.nonce();
            let before = h.balance(h.recipient);
            send_sol(&mut h, g, key, 4, inline);
            assert_eq!(h.nonce(), nonce + 1);
            assert_eq!(u64_at(&h, g.policy, 104), 1);
            assert_eq!(u64_at(&h, g.policy, 112), 1);
            assert_eq!(u64_at(&h, g.policy, 120), 0);
            assert_eq!(u64_at(&h, g.policy, 128), 17);
            assert_eq!(h.balance(h.recipient), before + 4);
            let proof = scoped_proof(&h, g, key, BATCH, &sol_batch(&h, &[1; 17]));
            let metas = sol_metas(&h);
            let ix = execution(&mut h, g, &proof, BATCH, metas, inline);
            let units = h.accept(&transaction(&proof, ix.clone()));
            eprintln!(
                "Scoped17 algorithm={} inline={inline}: {units} CU",
                key.algorithm()
            );
            assert_eq!(h.nonce(), nonce + 2);
            assert_eq!(u64_at(&h, g.policy, 104), 2);
            assert_eq!(u64_at(&h, g.policy, 112), 0);
            assert_eq!(u64_at(&h, g.policy, 120), 0);
            assert_eq!(u64_at(&h, g.policy, 128), 0);
            assert_eq!(h.balance(h.recipient), before + 21);
            reject(&h, &transaction(&proof, ix));
        }
    }
}

#[test]
fn scoped_enrollment_is_atomic_and_never_attaches_to_existing_signer() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = grant(&h, address(100));
    create_record(&mut h, g.record, key.storage_len());
    vacant(&mut h, g.policy);
    vacant(&mut h, g.control);
    let (proof, ix) = enrollment(&mut h, &root, g, &key, &[], true);
    reject(&h, &transaction(&proof, ix));
    let mut malformed = native_policy(10, 1);
    malformed.push(0); // strict policy lengths
    let (proof, ix) = enrollment(&mut h, &root, g, &key, &malformed, true);
    reject(&h, &transaction(&proof, ix));
    assert!(h.account(g.record).data.iter().all(|b| *b == 0));
    assert!(h.account(g.policy).data.is_empty());
    assert!(h.account(g.control).data.is_empty());
    let p = native_policy(10, 1);
    let (proof, ix) = enrollment(&mut h, &root, g, &key, &p, true);
    h.accept(&transaction(&proof, ix));
    let (proof, ix) = enrollment(&mut h, &root, g, &key, &p, true);
    reject(&h, &transaction(&proof, ix));
}

#[test]
fn scoped_inline_execution_rejects_absent_wrong_and_closed_policy_or_control() {
    for inline in [true] {
        let (mut h, root) = es_root(inline);
        let key = Key::falcon();
        let g = enroll_grant(
            &mut h,
            &root,
            address(100),
            &key,
            &native_policy(20, 0),
            inline,
        );
        activate_grant(&mut h, g, &key, inline);
        for kind in [EXECUTE, BATCH] {
            let inner = if kind == EXECUTE {
                sol_transfer(h.vault, h.recipient, 1)
            } else {
                sol_batch(&h, &[1])
            };
            let proof = scoped_proof(&h, g, &key, kind, &inner);
            let metas = sol_metas(&h);
            let good = execution(&mut h, g, &proof, kind, metas, inline);
            let policy_index = 2;
            for index in [policy_index, policy_index + 1] {
                let mut missing = good.clone();
                missing.accounts.remove(index);
                reject(&h, &transaction(&proof, missing));
                let mut wrong = good.clone();
                wrong.accounts[index].pubkey = h.recipient;
                reject(&h, &transaction(&proof, wrong));
                let saved = h.accounts.clone();
                let key = good.accounts[index].pubkey;
                *h.accounts.iter_mut().find(|(k, _)| *k == key).unwrap() =
                    (key, Account::default());
                reject(&h, &transaction(&proof, good.clone()));
                h.accounts = saved;
            }
            // Exact old unrestricted ordering cannot turn a scoped record into a full signer.
            let mut old = good;
            old.accounts.drain(policy_index..policy_index + 2);
            reject(&h, &transaction(&proof, old));
        }
        send_sol(&mut h, g, &key, 1, inline);
    }
}

#[test]
fn scoped_count_ten_start_and_expiry_enforce_half_open_clock_interval() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let mut p = native_policy(100, 10);
    p[2..10].copy_from_slice(&(NOW + 1).to_le_bytes());
    let g = enroll_grant(&mut h, &root, address(100), &key, &p, true);
    activate_grant(&mut h, g, &key, true);
    let attempt = |h: &mut Harness| {
        let proof = scoped_proof(h, g, &key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
        let metas = sol_metas(h);
        let ix = execution(h, g, &proof, EXECUTE, metas, true);
        reject(h, &transaction(&proof, ix));
    };
    attempt(&mut h);
    h.svm.sysvars.clock.unix_timestamp = NOW + 1;
    for _ in 0..10 {
        send_sol(&mut h, g, &key, 1, true);
    }
    assert_eq!(u64_at(&h, g.policy, 104), 10);
    attempt(&mut h);
    let other = enroll_grant(
        &mut h,
        &root,
        address(101),
        &key,
        &native_policy(10, 0),
        true,
    );
    activate_grant(&mut h, other, &key, true);
    h.svm.sysvars.clock.unix_timestamp = NOW + 100;
    let proof = scoped_proof(
        &h,
        other,
        &key,
        EXECUTE,
        &sol_transfer(h.vault, h.recipient, 1),
    );
    let metas = sol_metas(&h);
    let ix = execution(&mut h, other, &proof, EXECUTE, metas, true);
    reject(&h, &transaction(&proof, ix));
}

#[test]
fn sibling_sequences_coexist_and_revocation_survives_delegate_execution() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let a = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &native_policy(10, 0),
        true,
    );
    activate_grant(&mut h, a, &key, true);
    let b = enroll_grant(
        &mut h,
        &root,
        address(101),
        &key,
        &native_policy(10, 0),
        true,
    );
    activate_grant(&mut h, b, &key, true);
    let stale = Signed::new(&h, &root, REVOKE_EPOCH, &1u64.to_le_bytes());
    let stale_ix = operation(
        &mut h,
        REVOKE_EPOCH,
        &stale,
        None,
        vec![AccountMeta::new(a.control, false)],
        true,
    );
    let mut transactions = vec![];
    for g in [a, b] {
        let proof = scoped_proof(&h, g, &key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
        let metas = sol_metas(&h);
        let ix = execution(&mut h, g, &proof, EXECUTE, metas, true);
        transactions.push(transaction(&proof, ix));
    }
    let nonce = h.nonce();
    for tx in &transactions {
        h.accept(tx);
    }
    assert_eq!(
        h.nonce(),
        nonce + 2,
        "must increment current nonce rather than overwrite with grant sequence+1"
    );
    assert_eq!(u64_at(&h, a.policy, 104), 1);
    assert_eq!(u64_at(&h, b.policy, 104), 1);
    for tx in &transactions {
        reject(&h, tx);
    }
    let revoke_tx = transaction(&stale, stale_ix);
    h.accept(&revoke_tx);
    assert_eq!(h.nonce(), nonce + 3);
    assert_eq!(u64_at(&h, a.control, 48), 1);
    reject(&h, &revoke_tx);
}

#[test]
fn revocation_epoch_and_policy_close_preserve_permanent_signer_tombstones() {
    for mode in 0..3 {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let g = enroll_grant(
            &mut h,
            &root,
            address(100),
            &key,
            &native_policy(10, 0),
            true,
        );
        activate_grant(&mut h, g, &key, true);
        let proof = scoped_proof(&h, g, &key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
        let metas = sol_metas(&h);
        let spend = execution(&mut h, g, &proof, EXECUTE, metas, true);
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
        reject(&h, &transaction(&proof, spend.clone()));
        let record = h.account(g.record).clone();
        let rent = h.balance(g.policy);
        let before = h.balance(h.recipient);
        let action = [&[1][..], g.record.as_ref(), h.recipient.as_ref()].concat();
        let refund = h.recipient;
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
        assert_eq!(h.balance(h.recipient), before + rent);
        assert_eq!(h.account(g.record), &record);
        assert_eq!(&record.data[320..352], g.policy.as_ref());
        assert_eq!(h.balance(g.policy), 0);
        reject(&h, &transaction(&proof, spend));
        let (proof, ix) = enrollment(&mut h, &root, g, &key, &native_policy(10, 0), true);
        reject(&h, &transaction(&proof, ix));
    }
}

#[test]
fn root_closes_scoped_signer_record_only_after_policy_rent_is_reclaimed() {
    {
        let inline = true;
        let (mut h, root) = es_root(inline);
        let key = Key::falcon();
        let g = enroll_grant(
            &mut h,
            &root,
            address(100),
            &key,
            &native_policy(10, 1),
            inline,
        );
        activate_grant(&mut h, g, &key, inline);
        let vault = h.vault;
        let live = Signed::new(&h, &root, 43, g.record.as_ref());
        let live_ix = operation(
            &mut h,
            43,
            &live,
            Some((g.record, true, false)),
            vec![
                AccountMeta::new_readonly(g.policy, false),
                AccountMeta::new(vault, false),
            ],
            inline,
        );
        reject(&h, &transaction(&live, live_ix));
        revoke(&mut h, &root, g.record, inline);

        let refund = h.recipient;
        admin(
            &mut h,
            &root,
            CLOSE_POLICIES,
            &[&[1][..], g.record.as_ref(), refund.as_ref()].concat(),
            vec![
                AccountMeta::new_readonly(g.control, false),
                AccountMeta::new_readonly(g.record, false),
                AccountMeta::new(g.policy, false),
                AccountMeta::new(refund, false),
            ],
            inline,
        );
        assert!(h.account(g.policy).data.is_empty());

        let before = h.balance(vault);
        let rent = h.balance(g.record);
        let nonce = h.nonce();
        let proof = Signed::new(&h, &root, 43, g.record.as_ref());
        let ix = operation(
            &mut h,
            43,
            &proof,
            Some((g.record, true, false)),
            vec![
                AccountMeta::new_readonly(g.policy, false),
                AccountMeta::new(vault, false),
            ],
            inline,
        );
        h.accept(&transaction(&proof, ix));
        assert_eq!(h.balance(vault), before + rent);
        assert_eq!(h.nonce(), nonce + 1);
        assert_eq!(h.balance(g.record), 0);
        assert!(h.account(g.record).data.is_empty());
    }
}

#[test]
fn full_and_trusted_modes_bound_transactions_without_claiming_asset_caps() {
    for mode in [1, 2] {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let mut p = common(mode, NOW, NOW + 100, 1);
        if mode == 1 {
            p.push(1);
            p.extend_from_slice(SYSTEM.as_ref());
            p.push(4);
            p.extend_from_slice(&[2, 0, 0, 0, 0, 0, 0, 0]);
        }
        let g = enroll_grant(&mut h, &root, address(100), &key, &p, true);
        activate_grant(&mut h, g, &key, true);
        if mode == 1 {
            let assign = solana_system_interface::instruction::assign(&h.vault, &SYSTEM);
            let inner = call(SYSTEM, &[(h.vault, 3)], &assign.data);
            let proof = scoped_proof(&h, g, &key, EXECUTE, &inner);
            let vault = h.vault;
            let ix = execution(
                &mut h,
                g,
                &proof,
                EXECUTE,
                vec![
                    AccountMeta::new_readonly(SYSTEM, false),
                    AccountMeta::new(vault, false),
                ],
                true,
            );
            let result = h.svm.process_transaction_instructions(
                &transaction(&proof, ix),
                &h.accounts,
                Some(&h.payer),
            );
            assert_eq!(
                result.program_result,
                mollusk_svm::result::types::TransactionProgramResult::Failure(
                    0,
                    solana_program_error::ProgramError::Custom(5)
                )
            );
            assert_eq!(result.resulting_accounts, h.accounts);
        }
        let proof = scoped_proof(&h, g, &key, BATCH, &sol_batch(&h, &[100; 17]));
        let metas = sol_metas(&h);
        let ix = execution(&mut h, g, &proof, BATCH, metas, true);
        let before = h.balance(h.recipient);
        h.accept(&transaction(&proof, ix));
        assert_eq!(h.balance(h.recipient), before + 1700);
        assert_eq!(u64_at(&h, g.policy, 112), 0);
        assert_eq!(u64_at(&h, g.policy, 120), 0);
        let proof = scoped_proof(&h, g, &key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
        let metas = sol_metas(&h);
        let ix = execution(&mut h, g, &proof, EXECUTE, metas, true);
        reject(&h, &transaction(&proof, ix));
    }
}

#[test]
fn later_real_system_cpi_failure_rolls_back_counters_nonce_and_prior_transfer() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &native_policy(100_000_000, 2),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    let mut amounts = vec![1; 16];
    amounts.push(h.balance(h.vault));
    let inner = sol_batch(&h, &amounts);
    for n in [1, h.balance(h.vault)] {
        let control = h.svm.process_transaction_instructions(
            &[transfer(&h.vault, &h.recipient, n)],
            &h.accounts,
            Some(&h.payer),
        );
        assert!(
            control.raw_result.is_ok(),
            "each transfer must work independently"
        );
    }
    let proof = scoped_proof(&h, g, &key, BATCH, &inner);
    let metas = sol_metas(&h);
    let ix = execution(&mut h, g, &proof, BATCH, metas, true);
    reject_downstream_insufficient_funds(&h, &transaction(&proof, ix));
    // Same sequence succeeds after the failing amount is corrected.
    send_sol(&mut h, g, &key, 1, true);
    assert_eq!(u64_at(&h, g.policy, 104), 1);
    assert_eq!(u64_at(&h, g.policy, 128), 99_999_999);
}

#[test]
fn gross_batch_budget_rejection_preserves_state_and_exact_exhaustion_charges_once() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &native_policy(10, 2),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    let nonce = h.nonce();
    let before = h.balance(h.recipient);

    // Every call fits alone, but either ordering exceeds the gross batch cap.
    for amounts in [[6, 5], [5, 6]] {
        let proof = scoped_proof(&h, g, &key, BATCH, &sol_batch(&h, &amounts));
        let metas = sol_metas(&h);
        let ix = execution(&mut h, g, &proof, BATCH, metas, true);
        reject(&h, &transaction(&proof, ix));
        assert_eq!(u64_at(&h, g.policy, 104), 0);
        assert_eq!(u64_at(&h, g.policy, 112), 2);
        assert_eq!(u64_at(&h, g.policy, 128), 10);
        assert_eq!(h.nonce(), nonce);
        assert_eq!(h.balance(h.recipient), before);
    }

    let proof = scoped_proof(&h, g, &key, BATCH, &sol_batch(&h, &[6, 4]));
    let metas = sol_metas(&h);
    let ix = execution(&mut h, g, &proof, BATCH, metas, true);
    h.accept(&transaction(&proof, ix));
    assert_eq!(u64_at(&h, g.policy, 104), 1);
    assert_eq!(u64_at(&h, g.policy, 112), 1);
    assert_eq!(u64_at(&h, g.policy, 120), 0);
    assert_eq!(u64_at(&h, g.policy, 128), 0);
    assert_eq!(h.nonce(), nonce + 1);
    assert_eq!(h.balance(h.recipient), before + 10);

    let proof = scoped_proof(&h, g, &key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
    let metas = sol_metas(&h);
    let ix = execution(&mut h, g, &proof, EXECUTE, metas, true);
    reject(&h, &transaction(&proof, ix));
}

#[test]
fn v3_large_batches_have_no_lifetime_instruction_budget() {
    for txs in [1, 0] {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let g = enroll_grant(
            &mut h,
            &root,
            address(100),
            &key,
            &native_policy(100, txs),
            true,
        );
        activate_grant(&mut h, g, &key, true);
        let nonce = h.nonce();
        let before = h.balance(h.recipient);
        for attempt in 0..2 {
            let proof = scoped_proof(&h, g, &key, BATCH, &sol_batch(&h, &[1; 40]));
            let metas = sol_metas(&h);
            let ix = execution(&mut h, g, &proof, BATCH, metas, true);
            if attempt == 1 && txs != 0 {
                reject(&h, &transaction(&proof, ix));
            } else {
                h.accept(&transaction(&proof, ix));
                assert_eq!(u64_at(&h, g.policy, 104), attempt + 1);
                assert_eq!(h.nonce(), nonce + attempt + 1);
                assert_eq!(h.balance(h.recipient), before + 40 * (attempt + 1));
                assert_eq!(u64_at(&h, g.policy, 128), 100 - 40 * (attempt + 1));
            }
            assert_eq!(u64_at(&h, g.policy, 112), 0);
            assert_eq!(u64_at(&h, g.policy, 120), 0);
        }
    }
}

#[test]
fn execution_rejects_unsupported_policy_versions_in_every_mode() {
    for mode in [0, 1, 2] {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let mut current = if mode == 0 {
            native_policy(100, 0)
        } else {
            common(mode, NOW, NOW + 100, 0)
        };
        if mode == 1 {
            current.push(1);
            current.extend_from_slice(SYSTEM.as_ref());
            current.push(0);
            current.extend_from_slice(&[0; 8]);
        }
        let g = enroll_grant(&mut h, &root, address(100), &key, &current, true);
        activate_grant(&mut h, g, &key, true);
        let saved = h.account(g.policy).clone();
        for version in [1, 2] {
            let data = &mut h
                .accounts
                .iter_mut()
                .find(|(k, _)| *k == g.policy)
                .unwrap()
                .1
                .data;
            data[256] = version;
            let policy_len = u16::from_le_bytes(data[12..14].try_into().unwrap()) as usize;
            let hash = hashv(&[b"vegakey-grant-policy-v1", &data[256..256 + policy_len]]);
            data[200..232].copy_from_slice(hash.as_ref());
            for kind in [EXECUTE, BATCH] {
                let inner = if kind == EXECUTE {
                    sol_transfer(h.vault, h.recipient, 1)
                } else {
                    sol_batch(&h, &[1, 1])
                };
                let proof = scoped_proof(&h, g, &key, kind, &inner);
                let metas = sol_metas(&h);
                let ix = execution(&mut h, g, &proof, kind, metas, true);
                reject(&h, &transaction(&proof, ix));
            }
            h.accounts
                .iter_mut()
                .find(|(k, _)| *k == g.policy)
                .unwrap()
                .1 = saved.clone();
        }
        send_sol(&mut h, g, &key, 1, true);
        assert_eq!(u64_at(&h, g.policy, 120), 0);
    }
}

#[test]
fn enrollment_rejects_unsupported_versions_and_noncanonical_counter_state() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let current = native_policy(100, 0);
    let g = grant(&h, address(100));
    create_record(&mut h, g.record, key.storage_len());
    vacant(&mut h, g.policy);
    vacant(&mut h, g.control);
    for version in [1, 2] {
        let mut invalid = current.clone();
        invalid[0] = version;
        let (proof, ix) = enrollment(&mut h, &root, g, &key, &invalid, true);
        reject(&h, &transaction(&proof, ix));
    }
    let g = enroll_grant(&mut h, &root, address(101), &key, &current, true);
    activate_grant(&mut h, g, &key, true);
    let saved = h.account(g.policy).clone();
    // Flags, reserved/unlimited counters, and finite counters are canonical.
    for (offset, value) in [(14, 2), (120, 2), (112, 1), (128, 101)] {
        h.accounts
            .iter_mut()
            .find(|(k, _)| *k == g.policy)
            .unwrap()
            .1
            .data[offset] = value;
        let proof = scoped_proof(&h, g, &key, EXECUTE, &sol_transfer(h.vault, h.recipient, 1));
        let metas = sol_metas(&h);
        let ix = execution(&mut h, g, &proof, EXECUTE, metas, true);
        reject(&h, &transaction(&proof, ix));
        h.accounts
            .iter_mut()
            .find(|(k, _)| *k == g.policy)
            .unwrap()
            .1 = saved.clone();
    }
    send_sol(&mut h, g, &key, 1, true);
}

#[test]
fn scoped_batches_keep_the_32_key_table_bound_with_larger_call_counts() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &common(2, NOW, NOW + 100, 1),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    let mut table = vec![SYSTEM, h.vault, h.recipient];
    for n in 110..140 {
        let key = address(n);
        table.push(key);
        h.accounts.push((key, Account::new(1, 0, &SYSTEM)));
    }
    for table_count in [33, 32] {
        let table = &table[..table_count];
        let mut wide = vec![(1, 3), (2, 2)];
        wide.extend((3..table_count as u8).map(|index| (index, 0)));
        let mut calls = vec![(0, wide, transfer(&h.vault, &h.recipient, 1).data)];
        calls.extend((1..17).map(|_| {
            (
                0,
                vec![(1, 3), (2, 2)],
                transfer(&h.vault, &h.recipient, 1).data,
            )
        }));
        let proof = scoped_proof(&h, g, &key, BATCH, &batch(table, &calls));
        let metas = table
            .iter()
            .enumerate()
            .map(|(index, key)| {
                if index == 1 || index == 2 {
                    AccountMeta::new(*key, false)
                } else {
                    AccountMeta::new_readonly(*key, false)
                }
            })
            .collect();
        let ix = execution(&mut h, g, &proof, BATCH, metas, true);
        if table_count == 33 {
            reject(&h, &transaction(&proof, ix));
        } else {
            let before = h.balance(h.recipient);
            h.accept(&transaction(&proof, ix));
            assert_eq!(h.balance(h.recipient), before + 17);
            assert_eq!(u64_at(&h, g.policy, 120), 0);
        }
    }
}

#[test]
fn v1_policy_bytes_reject_at_enrollment_and_when_read_from_existing_state() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let mut old_policy = native_policy(100, 1);
    old_policy[0] = 1;
    old_policy.splice(26..26, 17u64.to_le_bytes());
    old_policy.insert(34, 8);
    let g = grant(&h, address(100));
    create_record(&mut h, g.record, key.storage_len());
    vacant(&mut h, g.policy);
    vacant(&mut h, g.control);
    let (proof, ix) = enrollment(&mut h, &root, g, &key, &old_policy, true);
    reject(&h, &transaction(&proof, ix));

    let g = enroll_grant(
        &mut h,
        &root,
        address(101),
        &key,
        &native_policy(100, 1),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    let saved = h.account(g.policy).clone();
    let data = &mut h
        .accounts
        .iter_mut()
        .find(|(k, _)| *k == g.policy)
        .unwrap()
        .1
        .data;
    data[12..14].copy_from_slice(&(old_policy.len() as u16).to_le_bytes());
    data[200..232].copy_from_slice(hashv(&[b"vegakey-grant-policy-v1", &old_policy]).as_ref());
    data[256..].fill(0);
    data[256..256 + old_policy.len()].copy_from_slice(&old_policy);
    let proof = scoped_proof(&h, g, &key, BATCH, &sol_batch(&h, &[1; 17]));
    let metas = sol_metas(&h);
    let ix = execution(&mut h, g, &proof, BATCH, metas, true);
    reject(&h, &transaction(&proof, ix));
    h.accounts
        .iter_mut()
        .find(|(k, _)| *k == g.policy)
        .unwrap()
        .1 = saved;
    send_sol(&mut h, g, &key, 1, true);
}

#[test]
fn exhausted_scoped_record_does_not_restrict_independent_full_execution_grant() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &native_policy(1, 1),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    send_sol(&mut h, g, &key, 1, true);
    let full = enroll_grant(
        &mut h,
        &root,
        address(101),
        &key,
        &common(2, NOW, NOW + 100, 0),
        true,
    );
    activate_grant(&mut h, full, &key, true);
    let before = h.balance(h.recipient);
    send_sol(&mut h, full, &key, 50, true);
    assert_eq!(h.balance(h.recipient), before + 50);
    assert_eq!(u64_at(&h, g.policy, 128), 0);
    assert_eq!(u64_at(&h, full.policy, 104), 1);
}

#[test]
fn scoped_large_atomic_enrollment_requires_activated_root_and_accepts_prefunded_pdas() {
    for inline in [true] {
        let (mut h, root_key) = Harness::new_es256();
        let root = Key::Es256(root_key);
        let key = Key::falcon();
        let g = grant(&h, address(100));
        create_record(&mut h, g.record, key.storage_len());
        for pda in [g.policy, g.control] {
            h.accounts.push((pda, Account::new(17, 0, &SYSTEM)));
        }
        let mut p = common(0, NOW, NOW + 100, 1);
        p.push(0);
        p.extend_from_slice(&0u64.to_le_bytes());
        p.extend_from_slice(&[1, 1, 8]);
        for n in 110..118 {
            p.push(0);
            p.extend_from_slice(address(n).as_ref());
            p.push(2);
            p.extend_from_slice(&1u64.to_le_bytes());
        }
        p.extend_from_slice(&[1, 8]);
        for n in 120..128 {
            p.extend_from_slice(address(n).as_ref());
        }
        p.push(0);
        assert_eq!(p.len(), 633); // eight exact rules and eight recipients
        assert_eq!(enrollment_action(&h, g, &key, &p).len(), 1573);
        let (proof, ix) = enrollment(&mut h, &root, g, &key, &p, inline);
        reject(&h, &transaction(&proof, ix));
        activate_wallet(&mut h, &root, inline);
        let (proof, ix) = enrollment(&mut h, &root, g, &key, &p, inline);
        let units = h.accept(&transaction(&proof, ix));
        eprintln!("Large scoped18 prefunded PDAs inline={inline}: {units} CU");
        assert_eq!(&h.account(g.record).data[320..352], g.policy.as_ref());
        assert_eq!(h.account(g.policy).data.len(), 1536);
        assert_eq!(h.account(g.control).data.len(), 64);
    }
}

#[test]
fn scoped_execution_requires_inline_tag_and_nonzero_policy_pointer() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &common(2, NOW, NOW + 100, 0),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    for kind in [EXECUTE, BATCH] {
        let inner = if kind == EXECUTE {
            sol_transfer(h.vault, h.recipient, 1)
        } else {
            sol_batch(&h, &[1])
        };
        let proof = scoped_proof(&h, g, &key, kind, &inner);
        let metas = sol_metas(&h);
        let good = execution(&mut h, g, &proof, kind, metas, true);
        let control = h.svm.process_transaction_instructions(
            &transaction(&proof, good.clone()),
            &h.accounts,
            Some(&h.payer),
        );
        assert!(
            control.raw_result.is_ok(),
            "scoped inline positive control must succeed"
        );
        // The complete valid proof cannot make the retired low-bit route valid.
        let mut low_bit = good.clone();
        low_bit.data[0] = kind;
        reject(&h, &transaction(&proof, low_bit));
        // FullExecution still requires its immutable policy; a zero pointer must
        // never recover an unrestricted delegate execution path.
        let saved = h.accounts.clone();
        h.accounts
            .iter_mut()
            .find(|(key, _)| *key == g.record)
            .unwrap()
            .1
            .data[320..352]
            .fill(0);
        reject(&h, &transaction(&proof, good.clone()));
        let mut unscoped = good.clone();
        unscoped.accounts.drain(2..4);
        reject(&h, &transaction(&proof, unscoped));
        h.accounts = saved;
        h.accept(&transaction(&proof, good));
    }
}
