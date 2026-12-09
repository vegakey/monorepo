use vegakey_passkey_wallet::{
    authority::Authority,
    permissions::policy::Policy,
    wire::{Authorization, MAX_ACTION},
};

fn envelope(action: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend(0u64.to_le_bytes());
    bytes.extend(10i64.to_le_bytes());
    bytes.extend((action.len() as u16).to_le_bytes());
    bytes.extend(action);
    bytes.extend(37u16.to_le_bytes());
    bytes.extend([0; 37]);
    bytes.extend(1u16.to_le_bytes());
    bytes.push(b'x');
    bytes.extend([0; 64]);
    bytes
}
#[test]
fn scoped_enrollment_bound_does_not_expand_legacy_authorizations() {
    let bytes = envelope(&vec![0; MAX_ACTION + 1]);
    assert!(Authorization::parse_for_authority(&bytes, Authority::ES256).is_err());
    assert!(Authorization::parse_for_signer(
        &envelope(&vec![0; MAX_ACTION + 33]),
        Authority::ES256,
        true
    )
    .is_err());
    assert!(Authorization::parse_for_scoped_enrollment(&bytes, Authority::ES256).is_ok());
    assert!(Authorization::parse_for_scoped_enrollment(
        &envelope(&vec![0; 4096]),
        Authority::ES256
    )
    .is_ok());
    assert!(Authorization::parse_for_scoped_enrollment(
        &envelope(&vec![0; 4097]),
        Authority::ES256
    )
    .is_err());
}
fn common(mode: u8) -> Vec<u8> {
    let mut b = vec![3, mode];
    b.extend(0i64.to_le_bytes());
    b.extend(100i64.to_le_bytes());
    b.extend(0u64.to_le_bytes());
    b
}
#[test]
fn trusted_overlap_is_checked_across_nonadjacent_length_sorted_rules() {
    let mut b = common(1);
    b.push(3);
    for prefix in [&b"a"[..], &b"b"[..], &b"aa"[..]] {
        b.extend([1; 32]);
        b.push(prefix.len() as u8);
        let mut padded = [0; 8];
        padded[..prefix.len()].copy_from_slice(prefix);
        b.extend(padded);
    }
    assert!(Policy::parse(&b).is_err());
}
#[test]
fn unlimited_limits_and_exhausted_finite_limits_have_distinct_flags() {
    let mut b = common(2);
    let p = Policy::parse(&b).unwrap();
    assert_eq!(p.flags(), 0);
    b[18..26].copy_from_slice(&1u64.to_le_bytes());
    assert_eq!(Policy::parse(&b).unwrap().flags(), 1);
    b[18..26].copy_from_slice(&u64::MAX.to_le_bytes());
    assert!(Policy::parse(&b).is_err());
}

#[test]
fn policy_requires_current_version_and_canonical_header() {
    let current = common(2);
    assert_eq!(current.len(), 26);
    let p = Policy::parse_for_enrollment(&current).unwrap();
    assert_eq!(p.version, 3);
    assert_eq!(p.bytes, current);
    assert_eq!(p.flags(), 0);

    // A version byte selects exactly one layout, never a fallback decoder.
    for version in [0, 1, 2, 4, 255] {
        let mut wrong = current.clone();
        wrong[0] = version;
        assert!(Policy::parse(&wrong).is_err());
        assert!(Policy::parse_for_enrollment(&wrong).is_err());
    }
    let mut trailing = current;
    trailing.extend(0u64.to_le_bytes());
    assert!(Policy::parse(&trailing).is_err());
    assert!(Policy::parse_for_enrollment(&trailing).is_err());
}
