//! Independent root proofs exercise the compiled program's custody boundary.
use super::*;

const RECORD_LEN: usize = 128;
const CHILD_SEED: &[u8] = b"vegakey-subvault-v1";

fn initialized() -> Harness {
    let mut h = Harness::uninitialized();
    h.accept(&[h.inline_init(7, &h.initialization())]);
    h
}

fn activated() -> Harness {
    let mut h = initialized();
    let initialization = h.initialization();
    let policy = &initialization[..initialization.len() - 1312];
    let state = &h.account(h.wallet).data;
    let commitment = hashv(&[
        b"vegakey-passkey-wallet-activation-v1",
        &policy[..64],
        &[1],
        &policy[64..],
        &[0],
        &state[WALLET_LEN - 64..],
    ]);
    let action = [[91; 32].as_slice(), commitment.as_ref(), &[92; 32]].concat();
    let proof = h.authorization(9, &action, h.nonce(), EXPIRY);
    h.accept(&[h.inline_root(9, &proof, vec![])]);
    h
}

fn allocate(h: &mut Harness, record: Address) -> (Address, u8) {
    h.accounts.push((record, Account::default()));
    h.accept(&[create_account(
        &h.payer,
        &record,
        h.svm.sysvars.rent.minimum_balance(RECORD_LEN),
        RECORD_LEN as u64,
        &h.program,
    )]);
    let (vault, bump) = Address::find_program_address(&[CHILD_SEED, record.as_ref()], &h.program);
    h.accounts
        .push((vault, Account::new(2_000_000, 0, &SYSTEM)));
    (vault, bump)
}

fn operation(
    h: &mut Harness,
    kind: u8,
    action: &[u8],
    record: Address,
    trailing: Vec<AccountMeta>,
    inline: bool,
) -> Instruction {
    let proof = h.authorization(kind, action, h.nonce(), EXPIRY);
    let mut accounts = vec![AccountMeta::new(h.wallet, false)];
    assert!(inline, "subaccount proofs are inline only");
    accounts.push(if kind == 42 {
        AccountMeta::new_readonly(record, false)
    } else {
        AccountMeta::new(record, kind == 40)
    });
    accounts.extend(trailing);
    let mut data = vec![kind | 0x80];
    data.extend_from_slice(&proof);
    Instruction::new_with_bytes(h.program, &data, accounts)
}

fn management(record: Address, value: u8) -> Vec<u8> {
    [record.as_ref(), &[value]].concat()
}

fn execution(record: Address, call: &[u8]) -> Vec<u8> {
    [record.as_ref(), call].concat()
}

fn transfer_metas(vault: Address, recipient: Address) -> Vec<AccountMeta> {
    vec![
        AccountMeta::new(vault, false),
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new(vault, false),
        AccountMeta::new(recipient, false),
    ]
}

fn create(h: &mut Harness, record: Address, bump: u8, inline: bool) {
    let ix = operation(h, 40, &management(record, bump), record, vec![], inline);
    h.accept(&[ix]);
}

#[test]
fn root_subaccount_lifecycle_preserves_parent_funds_and_shared_nonce() {
    {
        let inline = true;
        let mut h = activated();
        let record = address(110);
        let (vault, bump) = allocate(&mut h, record);
        let created_nonce = h.nonce();
        create(&mut h, record, bump, inline);
        let state = &h.account(record).data;
        assert_eq!(&state[..8], b"VGSUB001");
        assert_eq!(state[8], bump);
        assert_eq!(state[9], 1);
        assert_eq!(&state[16..48], h.wallet.as_ref());
        assert_eq!(
            u64::from_le_bytes(state[48..56].try_into().unwrap()),
            created_nonce
        );
        let main_balance = h.balance(h.vault);
        let recipient = h.recipient;
        let recipient_balance = h.balance(recipient);
        let action = execution(record, &sol_transfer(vault, recipient, 123_456));
        let ix = operation(
            &mut h,
            42,
            &action,
            record,
            transfer_metas(vault, recipient),
            inline,
        );
        h.accept(std::slice::from_ref(&ix));
        assert_eq!(h.balance(vault), 2_000_000 - 123_456);
        assert_eq!(h.balance(recipient), recipient_balance + 123_456);
        assert_eq!(h.balance(h.vault), main_balance);
        assert_eq!(h.account(h.wallet).data[8], 0);
        h.reject(ix);
        let disable = operation(&mut h, 41, &management(record, 0), record, vec![], inline);
        h.accept(&[disable]);
        let disabled = operation(
            &mut h,
            42,
            &action,
            record,
            transfer_metas(vault, recipient),
            inline,
        );
        h.reject(disabled);
        let enable = operation(&mut h, 41, &management(record, 1), record, vec![], inline);
        h.accept(&[enable]);
        let enabled = operation(
            &mut h,
            42,
            &action,
            record,
            transfer_metas(vault, recipient),
            inline,
        );
        h.accept(&[enabled]);
        assert_eq!(h.nonce(), created_nonce + 5);
        let recreate = operation(
            &mut h,
            40,
            &management(record, bump),
            record,
            vec![],
            inline,
        );
        h.reject(recreate);
    }
}

#[test]
fn subaccount_execution_rejects_parent_sponsor_sibling_and_state_privileges() {
    let mut h = activated();
    let record = address(110);
    let (vault, bump) = allocate(&mut h, record);
    create(&mut h, record, bump, true);
    let sibling = address(111);
    let (sibling_vault, sibling_bump) = allocate(&mut h, sibling);
    create(&mut h, sibling, sibling_bump, true);
    let recipient = h.recipient;
    for source in [h.vault, h.payer, sibling_vault, h.wallet, record, sibling] {
        let action = execution(record, &sol_transfer(source, recipient, 1));
        let source_is_payer = source == h.payer;
        let ix = operation(
            &mut h,
            42,
            &action,
            record,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new(source, source_is_payer),
                AccountMeta::new(recipient, false),
            ],
            true,
        );
        h.reject(ix);
    }
    // A requested write must not be obtained from a readonly outer account.
    let action = execution(record, &sol_transfer(vault, recipient, 1));
    let mut metas = transfer_metas(vault, recipient);
    metas[0].is_writable = false;
    metas[2].is_writable = false;
    let ix = operation(&mut h, 42, &action, record, metas, true);
    h.reject(ix);
}

#[test]
fn subaccount_cpi_failure_and_vault_assignment_roll_back_all_state() {
    let mut h = activated();
    let record = address(110);
    let (vault, bump) = allocate(&mut h, record);
    create(&mut h, record, bump, true);
    let recipient = h.recipient;
    let action = execution(record, &sol_transfer(vault, recipient, 3_000_000));
    let ix = operation(
        &mut h,
        42,
        &action,
        record,
        transfer_metas(vault, recipient),
        true,
    );
    h.reject(ix);
    // System assign succeeds under the child signature, then the final custody
    // check rejects its non-System owner and rolls back nonce, lock and owner.
    let assign = solana_system_interface::instruction::assign(&vault, &address(249));
    let mut call = SYSTEM.as_ref().to_vec();
    call.push(1);
    call.extend_from_slice(vault.as_ref());
    call.push(3);
    append_bytes(&mut call, &assign.data);
    let action = execution(record, &call);
    let ix = operation(
        &mut h,
        42,
        &action,
        record,
        vec![
            AccountMeta::new(vault, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new(vault, false),
        ],
        true,
    );
    h.reject(ix);
}

#[test]
fn subaccount_creation_and_record_validation_fail_closed() {
    let mut h = initialized();
    let record = address(110);
    let (_, bump) = allocate(&mut h, record);
    let ix = operation(&mut h, 40, &management(record, bump), record, vec![], true);
    h.reject(ix); // Possession activation is mandatory.

    let mut h = activated();
    let (vault, bump) = allocate(&mut h, record);
    let mut ix = operation(&mut h, 40, &management(record, bump), record, vec![], true);
    ix.accounts[1].is_signer = false;
    h.reject(ix);
    let wrong = address(111);
    let ix = operation(&mut h, 40, &management(wrong, bump), record, vec![], true);
    h.reject(ix);
    create(&mut h, record, bump, true);
    let ix = operation(&mut h, 41, &management(record, 2), record, vec![], true);
    h.reject(ix);
    for (offset, value) in [(10, 1), (16, 250), (56, 1), (9, 2)] {
        let original = h.account(record).data.clone();
        h.accounts
            .iter_mut()
            .find(|(key, _)| *key == record)
            .unwrap()
            .1
            .data[offset] = value;
        let recipient = h.recipient;
        let action = execution(record, &sol_transfer(vault, recipient, 1));
        let ix = operation(
            &mut h,
            42,
            &action,
            record,
            transfer_metas(vault, recipient),
            true,
        );
        h.reject(ix);
        h.accounts
            .iter_mut()
            .find(|(key, _)| *key == record)
            .unwrap()
            .1
            .data = original;
    }
}

#[test]
fn subaccount_toggle_and_execute_compose_with_transaction_writable_union() {
    let mut h = activated();
    let record = address(110);
    let (vault, bump) = allocate(&mut h, record);
    create(&mut h, record, bump, true);
    let disable = operation(&mut h, 41, &management(record, 0), record, vec![], true);
    h.accept(&[disable]);

    let nonce = h.nonce();
    let recipient = h.recipient;
    let before = h.balance(recipient);
    let action = execution(record, &sol_transfer(vault, recipient, 123));
    let enable = operation(&mut h, 41, &management(record, 1), record, vec![], true);
    let mut execute = operation(
        &mut h,
        42,
        &action,
        record,
        transfer_metas(vault, recipient),
        true,
    );
    execute.data[1..].copy_from_slice(&h.authorization(42, &action, nonce + 1, EXPIRY));
    assert!(enable.accounts[1].is_writable);
    assert!(!execute.accounts[1].is_writable);
    // Solana's compiled transaction unions the record's writable privilege.
    // Execution must accept that surplus outer privilege without forwarding it.
    h.accept(&[enable, execute]);
    assert_eq!(h.account(record).data[9], 1);
    assert_eq!(h.balance(recipient), before + 123);
    assert_eq!(h.balance(vault), 2_000_000 - 123);
    assert_eq!(h.nonce(), nonce + 2);

    let nonce = h.nonce();
    let disable = operation(&mut h, 41, &management(record, 0), record, vec![], true);
    let mut execute = operation(
        &mut h,
        42,
        &action,
        record,
        transfer_metas(vault, recipient),
        true,
    );
    execute.data[1..].copy_from_slice(&h.authorization(42, &action, nonce + 1, EXPIRY));
    let result =
        h.svm
            .process_transaction_instructions(&[disable, execute], &h.accounts, Some(&h.payer));
    assert!(result.raw_result.is_err());
    assert!(matches!(
        result.program_result,
        mollusk_svm::result::types::TransactionProgramResult::Failure(1, _)
    ));
    assert_eq!(result.resulting_accounts, h.accounts);
    assert_eq!(h.account(record).data[9], 1);
    assert_eq!(h.nonce(), nonce);
}
