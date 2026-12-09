//! Owner revocations have a distinct signing domain and root-only replay lane.
use super::*;

fn target(g: Grant, kind: u8) -> (Vec<u8>, Vec<AccountMeta>) {
    match kind {
        13 => (
            g.record.as_ref().to_vec(),
            vec![AccountMeta::new(g.record, false)],
        ),
        19 => (
            [&[1][..], g.record.as_ref()].concat(),
            vec![
                AccountMeta::new(g.record, false),
                AccountMeta::new(g.policy, false),
            ],
        ),
        21 => (
            1u64.to_le_bytes().to_vec(),
            vec![AccountMeta::new(g.control, false)],
        ),
        _ => unreachable!(),
    }
}

#[test]
fn all_revocations_survive_delegates_without_rolling_back_nonce_budgets_or_epoch() {
    for inline in [true] {
        for kind in [13, 19, 21] {
            let (mut h, root) = es_root(inline);
            let key = Key::falcon();
            let g = enroll_grant(
                &mut h,
                &root,
                address(100),
                &key,
                &native_policy(10, 5),
                inline,
            );
            activate_grant(&mut h, g, &key, inline);
            let authority = h.payer;
            let native = native_authorities::enroll_native(
                &mut h,
                &root,
                address(101),
                authority,
                &native_policy(10, 5),
            );
            let (action, metas) = target(g, kind);
            let proof = Signed::new(&h, &root, kind, &action);
            let ix = operation(&mut h, kind, &proof, None, metas.clone(), inline);
            let tx = transaction(&proof, ix);
            let owner = h.owner_sequence();
            let nonce = h.nonce();
            // A concurrent root spend must still stale when delegates spend.
            let spend_action = sol_transfer(h.vault, h.recipient, 1);
            let spend = Signed::new(&h, &root, 2, &spend_action);
            let mut spend_metas = vec![AccountMeta::new(h.vault, false)];
            spend_metas.extend(sol_metas(&h));
            let spend_ix = operation(&mut h, 2, &spend, None, spend_metas, inline);
            assert!(
                h.svm
                    .process_transaction_instructions(
                        &transaction(&spend, spend_ix.clone()),
                        &h.accounts,
                        Some(&h.payer)
                    )
                    .raw_result
                    .is_ok(),
                "root spend must be valid before delegate activity"
            );
            send_sol(&mut h, g, &key, 1, inline);
            send_sol(&mut h, g, &key, 1, inline);
            let native_ix = native_authorities::native_execution(
                &h,
                native,
                authority,
                24,
                &sol_batch(&h, &[1]),
                sol_metas(&h),
            );
            h.accept(&[native_ix]);
            assert_eq!(h.nonce(), nonce + 3);
            assert_eq!(h.owner_sequence(), owner);
            reject(&h, &transaction(&spend, spend_ix));
            assert_eq!(u64_at(&h, g.policy, 104), 2);
            assert_eq!(u64_at(&h, g.policy, 112), 3);
            assert_eq!(u64_at(&h, g.policy, 128), 8);
            // Even a valid old-domain approval whose nonce equals the owner
            // lane cannot be accepted after upgrading an existing wallet.
            let old_digest = hashv(&[
                b"vegakey-passkey-wallet-v1",
                h.program.as_ref(),
                h.wallet.as_ref(),
                &DOMAIN,
                &owner.to_le_bytes(),
                &EXPIRY.to_le_bytes(),
                &[kind],
                &(action.len() as u16).to_le_bytes(),
                &action,
            ])
            .to_bytes();
            let old = Signed::digest(&root, &action, owner, &old_digest, 5, ORIGIN);
            let old_ix = operation(&mut h, kind, &old, None, metas, inline);
            reject(&h, &transaction(&old, old_ix));
            h.accept(&tx);
            assert_eq!(h.nonce(), nonce + 4);
            assert_eq!(h.owner_sequence(), owner + 1);
            assert_eq!(u64_at(&h, native.policy, 104), 1);
            assert_eq!(u64_at(&h, native.policy, 128), 9);
            assert_eq!(u64_at(&h, g.policy, 104), 2);
            assert_eq!(u64_at(&h, g.policy, 112), 3);
            assert_eq!(u64_at(&h, g.policy, 128), 8);
            assert_eq!(u64_at(&h, g.control, 48), u64::from(kind == 21));
            assert_eq!(h.account(h.wallet).data[10], 0);
            assert!(h.account(h.wallet).data[288..368].iter().all(|b| *b == 0));
            reject(&h, &tx);
        }
    }
}

#[test]
fn root_replacement_stales_every_revocation_and_never_resurrects_old_approvals() {
    for kind in [13, 19, 21] {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let g = enroll_grant(
            &mut h,
            &root,
            address(100),
            &key,
            &native_policy(10, 5),
            true,
        );
        let (action, metas) = target(g, kind);
        let proof = Signed::new(&h, &root, kind, &action);
        let ix = operation(&mut h, kind, &proof, None, metas.clone(), true);
        let old = transaction(&proof, ix);
        let sequence = h.owner_sequence();
        // A fresh owner-approved grant invalidates pending root revocations.
        enroll_grant(
            &mut h,
            &root,
            address(101),
            &key,
            &native_policy(20, 5),
            true,
        );
        assert_eq!(h.owner_sequence(), sequence + 1);
        reject(&h, &old);
        // Creating a new scoped grant must also invalidate old epoch approvals.
        enroll_grant(
            &mut h,
            &root,
            address(102),
            &key,
            &native_policy(10, 5),
            true,
        );
        assert_eq!(h.owner_sequence(), sequence + 2);
        reject(&h, &old);
        admin(&mut h, &root, kind, &action, metas, true);
        reject(&h, &old);
    }
}

#[test]
fn failed_root_actions_preserve_owner_sequence_and_revocation_survives_failure() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &native_policy(10, 5),
        true,
    );
    let (action, metas) = target(g, 21);
    let revoke = Signed::new(&h, &root, 21, &action);
    let ix = operation(&mut h, 21, &revoke, None, metas, true);
    let owner = h.owner_sequence();
    let bad_action = 2u64.to_le_bytes();
    let bad = Signed::new(&h, &root, 21, &bad_action);
    let bad_ix = operation(
        &mut h,
        21,
        &bad,
        None,
        vec![AccountMeta::new(g.control, false)],
        true,
    );
    reject(&h, &transaction(&bad, bad_ix));
    assert_eq!(h.owner_sequence(), owner);
    let bad_spend = sol_transfer(h.vault, h.recipient, h.balance(h.vault) + 1);
    let spend_proof = Signed::new(&h, &root, 2, &bad_spend);
    let mut spend_metas = vec![AccountMeta::new(h.vault, false)];
    spend_metas.extend(sol_metas(&h));
    let spend_ix = operation(&mut h, 2, &spend_proof, None, spend_metas, true);
    reject(&h, &transaction(&spend_proof, spend_ix));
    assert_eq!(h.owner_sequence(), owner);
    h.accept(&transaction(&revoke, ix));
    assert_eq!(h.owner_sequence(), owner + 1);
}

#[test]
fn exhausted_owner_or_global_lane_rejects_revocation_without_wrapping() {
    for offset in [16, 368] {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let g = enroll_grant(
            &mut h,
            &root,
            address(100),
            &key,
            &native_policy(10, 5),
            true,
        );
        let (action, metas) = target(g, REVOKE_EPOCH);
        let proof = Signed::new(&h, &root, REVOKE_EPOCH, &action);
        let ix = operation(&mut h, REVOKE_EPOCH, &proof, None, metas.clone(), true);
        let control = h.svm.process_transaction_instructions(
            &transaction(&proof, ix),
            &h.accounts,
            Some(&h.payer),
        );
        assert!(
            control.raw_result.is_ok(),
            "revocation must succeed before lane exhaustion"
        );
        let index = h.accounts.iter().position(|(k, _)| *k == h.wallet).unwrap();
        h.accounts[index].1.data[offset..offset + 8].copy_from_slice(&u64::MAX.to_le_bytes());
        let proof = Signed::new(&h, &root, REVOKE_EPOCH, &action);
        let ix = operation(&mut h, REVOKE_EPOCH, &proof, None, metas, true);
        reject(&h, &transaction(&proof, ix));
    }
}
