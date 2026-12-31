use super::*;

#[test]
fn native_authority_canonical_token_single_and_batch_share_budget() {
    use super::native_authorities::{enroll_native, native_execution};
    for (kind, profile) in [(0, 0), (1, 1), (1, 2)] {
        let (mut h, root) = es_root(true);
        let authority = h.delegate;
        let a = asset(&mut h, kind, 6, profile);
        let p = token_policy(a, 6, Some(h.recipient), profile, 0);
        let g = enroll_native(&mut h, &root, address(100), authority, &p);
        let nonce = h.nonce();
        let single = native_execution(
            &h,
            g,
            authority,
            23,
            &token_call(&h, a, a.source, 2),
            token_metas(&h, a, a.source),
        );
        h.accept(std::slice::from_ref(&single));
        reject(&h, &[single]);
        let table = [
            a.program,
            a.source,
            a.second,
            a.mint,
            a.destination,
            h.vault,
        ];
        let action = batch(
            &table,
            &[
                (
                    0,
                    vec![(1, 2), (3, 0), (4, 2), (5, 1)],
                    checked(2, a.decimals),
                ),
                (
                    0,
                    vec![(2, 2), (3, 0), (4, 2), (5, 1)],
                    checked(2, a.decimals),
                ),
            ],
        );
        let metas = vec![
            AccountMeta::new_readonly(a.program, false),
            AccountMeta::new(a.source, false),
            AccountMeta::new(a.second, false),
            AccountMeta::new_readonly(a.mint, false),
            AccountMeta::new(a.destination, false),
            AccountMeta::new_readonly(h.vault, false),
        ];
        let multiple = native_execution(&h, g, authority, 24, &action, metas);
        h.accept(&[multiple]);
        assert_eq!(amount(&h, a.source), 16);
        assert_eq!(amount(&h, a.second), 18);
        assert_eq!(amount(&h, a.destination), 6);
        assert_eq!(u64_at(&h, g.policy, 136), 0);
        assert_eq!(u64_at(&h, g.policy, 104), 2);
        assert_eq!(h.nonce(), nonce + 2);
        let over = native_execution(
            &h,
            g,
            authority,
            23,
            &token_call(&h, a, a.second, 1),
            token_metas(&h, a, a.second),
        );
        reject(&h, &[over]);
    }
}

#[derive(Clone, Copy)]
struct Asset {
    program: Address,
    kind: u8,
    mint: Address,
    source: Address,
    second: Address,
    destination: Address,
    decimals: u8,
}

fn put(h: &mut Harness, key: Address, owner: Address, data: Vec<u8>, lamports: Option<u64>) {
    let mut account = Account::new(
        lamports.unwrap_or_else(|| h.svm.sysvars.rent.minimum_balance(data.len())),
        0,
        &owner,
    );
    account.data = data;
    if let Some((_, existing)) = h.accounts.iter_mut().find(|(k, _)| *k == key) {
        *existing = account;
    } else {
        h.accounts.push((key, account));
    }
}

fn mint_data(decimals: u8) -> Vec<u8> {
    let mut d = vec![0; 82];
    d[36..44].copy_from_slice(&100u64.to_le_bytes());
    d[44] = decimals;
    d[45] = 1;
    d
}

fn token_data(mint: Address, owner: Address, amount: u64) -> Vec<u8> {
    let mut d = vec![0; 165];
    d[..32].copy_from_slice(mint.as_ref());
    d[32..64].copy_from_slice(owner.as_ref());
    d[64..72].copy_from_slice(&amount.to_le_bytes());
    d[108] = 1;
    d
}

fn extension_mint(decimals: u8, extension: u16, body: &[u8]) -> Vec<u8> {
    let mut d = mint_data(decimals);
    d.resize(165, 0);
    d.push(1);
    d.extend_from_slice(&extension.to_le_bytes());
    d.extend_from_slice(&(body.len() as u16).to_le_bytes());
    d.extend_from_slice(body);
    d
}

fn asset(h: &mut Harness, kind: u8, decimals: u8, profile: u8) -> Asset {
    let (program, account) = sbpf::add_token(&mut h.svm, kind != 0);
    h.accounts.push((program, account));
    let a = Asset {
        program,
        kind,
        mint: address(110),
        source: address(111),
        second: address(112),
        destination: address(113),
        decimals,
    };
    let mint = if kind == 1 && profile == 2 {
        extension_mint(decimals, 18, &[0; 64])
    } else {
        mint_data(decimals)
    };
    put(h, a.mint, program, mint, None);
    for key in [a.source, a.second] {
        put(h, key, program, token_data(a.mint, h.vault, 20), None);
    }
    let mut destination = token_data(a.mint, h.recipient, 0);
    if kind == 1 {
        destination.push(2); // Token2022 account type
        destination.extend_from_slice(&7u16.to_le_bytes()); // ImmutableOwner
        destination.extend_from_slice(&0u16.to_le_bytes());
    }
    put(h, a.destination, program, destination, None);
    a
}

fn token_policy(a: Asset, cap: u64, owner: Option<Address>, profile: u8, native: u64) -> Vec<u8> {
    let mut p = common(0, NOW, NOW + 100, 0);
    p.push(if native == 0 { 0 } else { 2 });
    p.extend_from_slice(&native.to_le_bytes());
    p.extend_from_slice(&[1, 1 << a.kind, 1, a.kind]);
    p.extend_from_slice(a.mint.as_ref());
    p.push(2);
    p.extend_from_slice(&cap.to_le_bytes());
    if let Some(owner) = owner {
        p.extend_from_slice(&[1, 1]);
        p.extend_from_slice(owner.as_ref());
    } else {
        p.extend_from_slice(&[0, 0]);
    }
    p.push(profile);
    p
}

fn checked(amount: u64, decimals: u8) -> Vec<u8> {
    let mut d = vec![12];
    d.extend_from_slice(&amount.to_le_bytes());
    d.push(decimals);
    d
}

fn token_call(h: &Harness, a: Asset, source: Address, amount: u64) -> Vec<u8> {
    call(
        a.program,
        &[(source, 2), (a.mint, 0), (a.destination, 2), (h.vault, 1)],
        &checked(amount, a.decimals),
    )
}

fn token_metas(h: &Harness, a: Asset, source: Address) -> Vec<AccountMeta> {
    vec![
        AccountMeta::new_readonly(a.program, false),
        AccountMeta::new(source, false),
        AccountMeta::new_readonly(a.mint, false),
        AccountMeta::new(a.destination, false),
        AccountMeta::new_readonly(h.vault, false),
    ]
}

fn amount(h: &Harness, key: Address) -> u64 {
    u64_at(h, key, 64)
}

fn token_attempt(
    h: &mut Harness,
    g: Grant,
    key: &Key,
    inner: &[u8],
    metas: Vec<AccountMeta>,
    accepted: bool,
) {
    let proof = scoped_proof(h, g, key, EXECUTE, inner);
    let ix = execution(h, g, &proof, EXECUTE, metas, true);
    let tx = transaction(&proof, ix);
    if accepted {
        let units = h.accept(&tx);
        eprintln!("Canonical TransferChecked scoped CPI: {units} CU");
    } else {
        reject(h, &tx);
    }
}

#[test]
fn canonical_spl_and_token2022_profiles_transfer_raw_fungible_and_amount_one_nft() {
    for (kind, profile, decimals, transfer_amount) in [(0, 0, 6, 4), (1, 1, 6, 4), (1, 2, 0, 1)] {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let a = asset(&mut h, kind, decimals, profile);
        let p = token_policy(a, transfer_amount, Some(h.recipient), profile, 0);
        let g = enroll_grant(&mut h, &root, address(100), &key, &p, true);
        activate_grant(&mut h, g, &key, true);
        let inner = token_call(&h, a, a.source, transfer_amount);
        let metas = token_metas(&h, a, a.source);
        token_attempt(&mut h, g, &key, &inner, metas, true);
        assert_eq!(amount(&h, a.source), 20 - transfer_amount);
        assert_eq!(amount(&h, a.destination), transfer_amount);
        assert_eq!(u64_at(&h, g.policy, 136), 0);
        let inner = token_call(&h, a, a.second, 1);
        let metas = token_metas(&h, a, a.second);
        token_attempt(&mut h, g, &key, &inner, metas, false);
    }
}

#[test]
fn gross_token_budget_is_shared_across_multiple_non_ata_sources_and_batch_calls() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let a = asset(&mut h, 0, 6, 0);
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &token_policy(a, 6, None, 0, 0),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    let table = [
        a.program,
        a.source,
        a.mint,
        a.destination,
        h.vault,
        a.second,
    ];
    let metas = vec![
        AccountMeta::new_readonly(a.program, false),
        AccountMeta::new(a.source, false),
        AccountMeta::new_readonly(a.mint, false),
        AccountMeta::new(a.destination, false),
        AccountMeta::new_readonly(h.vault, false),
        AccountMeta::new(a.second, false),
    ];
    for (last, accepted) in [(4, false), (3, true)] {
        let inner = batch(
            &table,
            &[
                (0, vec![(1, 2), (2, 0), (3, 2), (4, 1)], checked(3, 6)),
                (0, vec![(5, 2), (2, 0), (3, 2), (4, 1)], checked(last, 6)),
            ],
        );
        let proof = scoped_proof(&h, g, &key, BATCH, &inner);
        let ix = execution(&mut h, g, &proof, BATCH, metas.clone(), true);
        let tx = transaction(&proof, ix);
        if accepted {
            h.accept(&tx);
        } else {
            reject(&h, &tx);
        }
    }
    assert_eq!(amount(&h, a.source), 17);
    assert_eq!(amount(&h, a.second), 17);
    assert_eq!(amount(&h, a.destination), 6);
    assert_eq!(u64_at(&h, g.policy, 136), 0);
}

#[test]
fn direct_token_executor_rejects_noncanonical_calls_and_mutated_asset_identity() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let a = asset(&mut h, 0, 6, 0);
    let p = token_policy(a, 20, Some(h.recipient), 0, 0);
    let g = enroll_grant(&mut h, &root, address(100), &key, &p, true);
    activate_grant(&mut h, g, &key, true);
    let canonical = [(a.source, 2), (a.mint, 0), (a.destination, 2), (h.vault, 1)];
    // Real token controls establish Approve and SetAuthority are valid canonical
    // token operations when invoked by the vault, before scoped policy rejects them.
    let mut approve = vec![4];
    approve.extend_from_slice(&1u64.to_le_bytes());
    let mut authority = vec![6, 2, 1]; // AccountOwner + Some(new owner)
    authority.extend_from_slice(h.recipient.as_ref());
    for (data, signed, outer) in [
        (
            approve,
            vec![(a.source, 2), (h.recipient, 0), (h.vault, 1)],
            vec![
                AccountMeta::new(a.source, false),
                AccountMeta::new_readonly(h.recipient, false),
                AccountMeta::new_readonly(h.vault, true),
            ],
        ),
        (
            authority,
            vec![(a.source, 2), (h.vault, 1)],
            vec![
                AccountMeta::new(a.source, false),
                AccountMeta::new_readonly(h.vault, true),
            ],
        ),
    ] {
        let control = h.svm.process_transaction_instructions(
            &[Instruction::new_with_bytes(a.program, &data, outer)],
            &h.accounts,
            Some(&h.payer),
        );
        assert!(
            control.raw_result.is_ok(),
            "canonical token control failed: {control:?}"
        );
        let inner = call(a.program, &signed, &data);
        let mut metas = vec![AccountMeta::new_readonly(a.program, false)];
        metas.extend(signed.iter().map(|(key, flags)| {
            if flags & 2 != 0 {
                AccountMeta::new(*key, false)
            } else {
                AccountMeta::new_readonly(*key, false)
            }
        }));
        token_attempt(&mut h, g, &key, &inner, metas, false);
    }
    for case in 0..6 {
        let mut signed = canonical.to_vec();
        let mut data = checked(1, 6);
        match case {
            0 => signed.push((h.recipient, 0)),
            1 => signed[1].1 = 2, // writable mint
            2 => data[9] = 5,
            3 => data.push(0),
            4 => data[1..9].fill(0),
            _ => signed[2].0 = a.source,
        }
        let inner = call(a.program, &signed, &data);
        let mut metas = vec![AccountMeta::new_readonly(a.program, false)];
        metas.extend(signed.iter().map(|(key, flags)| {
            if flags & 2 != 0 {
                AccountMeta::new(*key, false)
            } else {
                AccountMeta::new_readonly(*key, false)
            }
        }));
        token_attempt(&mut h, g, &key, &inner, metas, false);
    }
    for case in 0..9 {
        let original = h.accounts.clone();
        let target = if case == 0 || case == 7 {
            a.mint
        } else if case == 1 || case == 2 {
            a.destination
        } else {
            a.source
        };
        let account = &mut h.accounts.iter_mut().find(|(k, _)| *k == target).unwrap().1;
        match case {
            0 => account.owner = SYSTEM,
            1 => account.data[..32].copy_from_slice(address(119).as_ref()),
            2 => account.data[32..64].copy_from_slice(address(119).as_ref()),
            3 => account.data[32..64].copy_from_slice(address(119).as_ref()),
            4 => {
                account.data[72..76].copy_from_slice(&1u32.to_le_bytes());
                account.data[76..108].copy_from_slice(address(119).as_ref());
            }
            5 => {
                account.data[129..133].copy_from_slice(&1u32.to_le_bytes());
                account.data[133..165].copy_from_slice(address(119).as_ref());
            }
            6 => account.data[108] = 2,
            7 => account.data[45] = 0,
            _ => account.owner = SYSTEM,
        }
        let inner = token_call(&h, a, a.source, 1);
        let metas = token_metas(&h, a, a.source);
        token_attempt(&mut h, g, &key, &inner, metas, false);
        h.accounts = original;
    }
    let inner = token_call(&h, a, a.source, 1);
    let metas = token_metas(&h, a, a.source);
    token_attempt(&mut h, g, &key, &inner, metas, true);
}

#[test]
fn token2022_unknown_fee_and_profile_widening_reject_before_cpi() {
    for profile in [1, 2] {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let a = asset(&mut h, 1, 6, profile);
        let g = enroll_grant(
            &mut h,
            &root,
            address(100),
            &key,
            &token_policy(a, 20, None, profile, 0),
            true,
        );
        activate_grant(&mut h, g, &key, true);
        let original = h.accounts.clone();
        for (extension, body) in [
            (65000, vec![]),
            (1, vec![0; 108]),
            (18, vec![0; 63]),
            (7, vec![]),
        ] {
            put(
                &mut h,
                a.mint,
                a.program,
                extension_mint(6, extension, &body),
                None,
            );
            let inner = token_call(&h, a, a.source, 1);
            let metas = token_metas(&h, a, a.source);
            token_attempt(&mut h, g, &key, &inner, metas, false);
            h.accounts = original.clone();
        }
        if profile == 1 {
            put(
                &mut h,
                a.mint,
                a.program,
                extension_mint(6, 18, &[0; 64]),
                None,
            );
            let inner = token_call(&h, a, a.source, 1);
            let metas = token_metas(&h, a, a.source);
            token_attempt(&mut h, g, &key, &inner, metas, false);
            h.accounts = original;
        }
        let inner = token_call(&h, a, a.source, 1);
        let metas = token_metas(&h, a, a.source);
        token_attempt(&mut h, g, &key, &inner, metas, true);
    }
}

#[test]
fn failed_later_canonical_token_cpi_restores_all_balances_and_permission_state() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let a = asset(&mut h, 0, 6, 0);
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &token_policy(a, 100, None, 0, 0),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    for n in [3, 18] {
        let control = h.svm.process_transaction_instructions(
            &[Instruction::new_with_bytes(
                a.program,
                &checked(n, 6),
                vec![
                    AccountMeta::new(a.source, false),
                    AccountMeta::new_readonly(a.mint, false),
                    AccountMeta::new(a.destination, false),
                    AccountMeta::new_readonly(h.vault, true),
                ],
            )],
            &h.accounts,
            Some(&h.payer),
        );
        assert!(
            control.raw_result.is_ok(),
            "each canonical transfer must work independently"
        );
    }
    let inner = batch(
        &[a.program, a.source, a.mint, a.destination, h.vault],
        &[
            (0, vec![(1, 2), (2, 0), (3, 2), (4, 1)], checked(3, 6)),
            (0, vec![(1, 2), (2, 0), (3, 2), (4, 1)], checked(18, 6)),
        ],
    );
    let proof = scoped_proof(&h, g, &key, BATCH, &inner);
    let metas = token_metas(&h, a, a.source);
    let ix = execution(&mut h, g, &proof, BATCH, metas, true);
    reject_downstream_insufficient_funds(&h, &transaction(&proof, ix));
    assert_eq!(u64_at(&h, g.policy, 104), 0);
    assert_eq!(u64_at(&h, g.policy, 136), 100);
    assert_eq!(amount(&h, a.source), 20);
    assert_eq!(amount(&h, a.destination), 0);
    let inner = token_call(&h, a, a.source, 3);
    let metas = token_metas(&h, a, a.source);
    token_attempt(&mut h, g, &key, &inner, metas, true);
}

#[test]
fn wrapped_sol_uses_explicit_token_cap_independent_of_native_sol_cap() {
    let (mut h, root) = es_root(true);
    let key = Key::falcon();
    let mut a = asset(&mut h, 0, 9, 0);
    a.mint = Address::from_str_const("So11111111111111111111111111111111111111112");
    put(&mut h, a.mint, a.program, mint_data(9), None);
    let reserve = h.svm.sysvars.rent.minimum_balance(165);
    for (key, owner, tokens) in [(a.source, h.vault, 20), (a.destination, h.recipient, 0)] {
        let mut data = token_data(a.mint, owner, tokens);
        data[109..113].copy_from_slice(&1u32.to_le_bytes());
        data[113..121].copy_from_slice(&reserve.to_le_bytes());
        put(&mut h, key, a.program, data, Some(reserve + tokens));
    }
    let g = enroll_grant(
        &mut h,
        &root,
        address(100),
        &key,
        &token_policy(a, 4, None, 0, 3),
        true,
    );
    activate_grant(&mut h, g, &key, true);
    let inner = token_call(&h, a, a.source, 4);
    let metas = token_metas(&h, a, a.source);
    token_attempt(&mut h, g, &key, &inner, metas, true);
    assert_eq!(u64_at(&h, g.policy, 128), 3);
    assert_eq!(u64_at(&h, g.policy, 136), 0);
    assert_eq!(h.balance(a.source), reserve + 16);
    assert_eq!(h.balance(a.destination), reserve + 4);
    send_sol(&mut h, g, &key, 3, true);
    assert_eq!(u64_at(&h, g.policy, 128), 0);
}

#[test]
fn trusted_and_full_expiry_do_not_revoke_previously_created_token_approvals() {
    for mode in [1, 2] {
        let (mut h, root) = es_root(true);
        let key = Key::falcon();
        let a = asset(&mut h, 0, 6, 0);
        let mut policy = common(mode, NOW, NOW + 100, 1);
        if mode == 1 {
            policy.push(1);
            policy.extend_from_slice(a.program.as_ref());
            policy.push(1);
            policy.extend_from_slice(&[4, 0, 0, 0, 0, 0, 0, 0]); // canonical Approve prefix
        }
        let g = enroll_grant(&mut h, &root, address(100), &key, &policy, true);
        activate_grant(&mut h, g, &key, true);
        let mut data = vec![4];
        data.extend_from_slice(&10u64.to_le_bytes());
        let inner = call(
            a.program,
            &[(a.source, 2), (h.recipient, 0), (h.vault, 1)],
            &data,
        );
        let proof = scoped_proof(&h, g, &key, EXECUTE, &inner);
        let vault = h.vault;
        let recipient = h.recipient;
        let ix = execution(
            &mut h,
            g,
            &proof,
            EXECUTE,
            vec![
                AccountMeta::new_readonly(a.program, false),
                AccountMeta::new(a.source, false),
                AccountMeta::new_readonly(recipient, false),
                AccountMeta::new_readonly(vault, false),
            ],
            true,
        );
        h.accept(&transaction(&proof, ix));
        assert_eq!(
            amount(&h, a.source),
            20,
            "approval has zero immediate token loss"
        );
        assert_eq!(amount(&h, a.destination), 0);
        assert_eq!(u64_at(&h, g.policy, 112), 0);
        assert_eq!(u64_at(&h, g.policy, 120), 0);
        assert_eq!(&h.account(a.source).data[76..108], recipient.as_ref());
        h.svm.sysvars.clock.unix_timestamp = NOW + 100;
        // This real token CPI authority survives the permission's expiry and count.
        // TrustedPrograms and FullExecution offer no financial cap or capability recall.
        h.accept(&[Instruction::new_with_bytes(
            a.program,
            &checked(10, 6),
            vec![
                AccountMeta::new(a.source, false),
                AccountMeta::new_readonly(a.mint, false),
                AccountMeta::new(a.destination, false),
                AccountMeta::new_readonly(recipient, true),
            ],
        )]);
        assert_eq!(amount(&h, a.source), 10);
        assert_eq!(amount(&h, a.destination), 10);
    }
}
