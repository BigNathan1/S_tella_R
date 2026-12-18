#![cfg(test)]

extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{
        storage::Persistent as _, Address as _, AuthorizedFunction, AuthorizedInvocation,
        Events as _, Ledger as _,
    },
    token::{Client as TokenClient, StellarAssetClient},
    Address, Env, Event as _, IntoVal, Symbol,
};

fn setup_env() -> (
    Env,
    Address,
    Address,
    Address,
    Address,
    Address,
    Address,
    Address,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);

    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let recipient = Address::generate(&env);
    let guardian = Address::generate(&env);
    let stranger = Address::generate(&env);

    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin);
    let token_id = sac.address();
    StellarAssetClient::new(&env, &token_id).mint(&owner, &100_000_000_000i128);

    let contract_id = env.register(TellaPolicyContract, (&admin, &token_id));
    (
        env,
        admin,
        owner,
        recipient,
        guardian,
        stranger,
        token_id,
        contract_id,
    )
}

#[test]
fn constructor_pins_admin_and_token() {
    let (env, admin, _, _, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    assert_eq!(client.get_admin(), admin);
    assert_eq!(client.get_token(), token_id);
}

#[test]
fn immediate_send_verifies_outer_auth_event_and_ttl() {
    let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    // 50 USDC single cap, 100 USDC daily cap, 25 USDC hold threshold
    client.set_policy(
        &owner,
        &500_000_000,
        &1_000_000_000,
        &250_000_000,
        &86_400,
        &Some(guardian),
    );

    // Send 10 USDC (< 25 USDC hold threshold) -> immediate execution
    let amount = 100_000_000i128;
    let res = client.send_or_hold(&owner, &recipient, &amount);
    assert_eq!(res, SendResult::Executed);

    // Verify exact outer-layer + nested SAC transfer auth tree for `owner`
    assert_eq!(
        env.auths(),
        std::vec![(
            owner.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    contract_id.clone(),
                    Symbol::new(&env, "send_or_hold"),
                    (&owner, &recipient, amount).into_val(&env),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        token_id.clone(),
                        Symbol::new(&env, "transfer"),
                        (&owner, &recipient, amount).into_val(&env),
                    )),
                    sub_invocations: std::vec![],
                }],
            },
        )]
    );

    // Verify structured #[contractevent] XDR emission
    let expected_event = SendExecuted {
        owner: owner.clone(),
        to: recipient.clone(),
        amount,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_event.to_xdr(&env, &contract_id)],
    );

    // Verify persistent TTL was proactively extended
    let ttl = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get_ttl(&DataKey::DailySpend(owner.clone()))
    });
    assert!(ttl > 0);

    assert_eq!(token.balance(&recipient), amount);
}

#[test]
fn single_limit_and_rolling_daily_cap_reset_after_24h() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    client.set_policy(&owner, &60_000_000, &100_000_000, &0, &86_400, &None);

    // Rejects > max_single
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &61_000_000),
        Err(Ok(Error::ExceedsSingleLimit))
    );

    // 60 + 40 = 100 fits daily cap
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &60_000_000),
        SendResult::Executed
    );
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &40_000_000),
        SendResult::Executed
    );

    // 1 stroop more exceeds daily cap
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &1),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // Advance ledger timestamp past 24 hours -> window resets
    env.ledger().set_timestamp(1_700_000_000 + 86_401);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &50_000_000),
        SendResult::Executed
    );
}

#[test]
fn large_send_hold_escrow_timelock_and_release() {
    let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    // Hold anything >= 200 USDC for 24h
    client.set_policy(&owner, &0, &0, &2_000_000_000, &86_400, &None);

    let before_owner = token.balance(&owner);
    let amount = 3_000_000_000i128; // 300 USDC
    let outcome = client.send_or_hold(&owner, &recipient, &amount);
    assert_eq!(outcome, SendResult::Held(1));

    // Escrowed in contract, not yet delivered to recipient
    assert_eq!(token.balance(&owner), before_owner - amount);
    assert_eq!(token.balance(&contract_id), amount);
    assert_eq!(token.balance(&recipient), 0);

    // Early release fails with HoldStillLocked
    assert_eq!(
        client.try_release_hold(&1),
        Err(Ok(Error::HoldStillLocked))
    );

    // Advance 24h -> permissionless release succeeds
    env.ledger().set_timestamp(1_700_000_000 + 86_400);
    client.release_hold(&1);

    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(token.balance(&recipient), amount);
    assert_eq!(client.get_hold(&1).status, HoldStatus::Released);

    // Re-releasing fails
    assert_eq!(client.try_release_hold(&1), Err(Ok(Error::HoldNotActive)));
}

#[test]
fn asymmetric_guardian_freeze_blocks_sends_and_hold_release_and_owner_can_cancel() {
    let (env, _, owner, recipient, guardian, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    client.set_policy(
        &owner,
        &0,
        &0,
        &1_000_000_000,
        &86_400,
        &Some(guardian.clone()),
    );

    let start_balance = token.balance(&owner);
    let hold_amount = 1_500_000_000i128;
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &hold_amount),
        SendResult::Held(1)
    );

    // Stranger cannot freeze
    assert_eq!(
        client.try_freeze(&owner, &stranger),
        Err(Ok(Error::Unauthorized))
    );

    // Guardian CAN freeze
    client.freeze(&owner, &guardian);
    assert!(client.is_frozen(&owner));

    // Frozen account blocks new sends
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &10_000_000),
        Err(Ok(Error::AccountFrozen))
    );

    // Even after 24h elapses, frozen account blocks pending hold release!
    env.ledger().set_timestamp(1_700_000_000 + 86_401);
    assert_eq!(
        client.try_release_hold(&1),
        Err(Ok(Error::AccountFrozen))
    );

    // Non-owner cannot cancel hold
    assert_eq!(
        client.try_cancel_hold(&guardian, &1),
        Err(Ok(Error::Unauthorized))
    );

    // Owner CAN cancel hold while frozen and reclaim escrowed USDC
    client.cancel_hold(&owner, &1);
    assert_eq!(client.get_hold(&1).status, HoldStatus::Cancelled);
    assert_eq!(token.balance(&owner), start_balance);
    assert_eq!(token.balance(&recipient), 0);

    // Owner unfreezes and can transact again
    client.unfreeze(&owner);
    assert!(!client.is_frozen(&owner));
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &10_000_000),
        SendResult::Executed
    );
}

#[test]
fn rejects_invalid_amounts_and_policies() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &-5),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_set_policy(&owner, &-1, &0, &0, &86_400, &None),
        Err(Ok(Error::InvalidPolicy))
    );
    assert_eq!(
        client.try_set_policy(&owner, &0, &0, &100, &0, &None),
        Err(Ok(Error::InvalidPolicy))
    );
}

#[test]
fn admin_pause_blocks_sends_and_releases_while_preserving_safe_exit_cancel() {
    let (env, admin, owner, recipient, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    client.set_policy(&owner, &0, &0, &100_000_000, &86_400, &None);
    let before = token.balance(&owner);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &200_000_000),
        SendResult::Held(1)
    );

    // Admin pauses contract and verifies exact storage-loaded admin auth
    client.pause();
    assert_eq!(
        env.auths(),
        std::vec![(
            admin.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    contract_id.clone(),
                    Symbol::new(&env, "pause"),
                    ().into_val(&env),
                )),
                sub_invocations: std::vec![],
            },
        )]
    );
    assert!(client.is_paused());

    // Sends and releases are halted while paused
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &10_000_000),
        Err(Ok(Error::ContractPaused))
    );
    env.ledger().set_timestamp(1_700_000_000 + 86_401);
    assert_eq!(
        client.try_release_hold(&1),
        Err(Ok(Error::ContractPaused))
    );

    // Safe exit: owner can still cancel their escrowed hold while paused
    client.cancel_hold(&owner, &1);
    assert_eq!(token.balance(&owner), before);

    // Unpause restores normal transfers
    client.unpause();
    assert!(!client.is_paused());
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &10_000_000),
        SendResult::Executed
    );
}

#[test]
fn delegated_send_enforces_caps_allowlist_expiry_freeze_and_revocation() {
    let (env, _, owner, recipient, guardian, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate = Address::generate(&env);

    // Owner approves the policy contract to spend up to 200 USDC via SAC transfer_from.
    token.approve(&owner, &contract_id, &2_000_000_000, &100_000);
    client.set_policy(
        &owner,
        &500_000_000,
        &1_000_000_000,
        &0,
        &86_400,
        &Some(guardian.clone()),
    );

    // Authorize delegate: 25 USDC max single, 40 USDC daily, expires in 3600s, only `recipient`.
    let expires_at = 1_700_000_000 + 3_600;
    let allowlist = soroban_sdk::vec![&env, recipient.clone()];
    client.authorize_delegate(
        &owner,
        &delegate,
        &250_000_000,
        &400_000_000,
        &expires_at,
        &allowlist,
    );

    let saved = client.get_delegate_policy(&owner, &delegate).unwrap();
    assert_eq!(saved.max_single, 250_000_000);
    assert_eq!(saved.daily_limit, 400_000_000);

    // Rejects recipient outside allowlist.
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &stranger, &100_000_000),
        Err(Ok(Error::RecipientNotAllowed))
    );

    // Rejects > delegate max_single.
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &260_000_000),
        Err(Ok(Error::ExceedsSingleLimit))
    );

    // Succeeds within caps and verifies outer auth is strictly `delegate` (not `owner`).
    client.delegated_send(&owner, &delegate, &recipient, &200_000_000);
    assert_eq!(
        env.auths(),
        std::vec![(
            delegate.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    contract_id.clone(),
                    Symbol::new(&env, "delegated_send"),
                    (&owner, &delegate, &recipient, 200_000_000i128).into_val(&env),
                )),
                sub_invocations: std::vec![],
            },
        )]
    );
    assert_eq!(token.balance(&recipient), 200_000_000);
    assert_eq!(
        client.get_delegate_daily_spend(&owner, &delegate).spent,
        200_000_000
    );

    // Another 250_000_000 exceeds 400_000_000 daily cap.
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &250_000_000),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // Guardian panic-freeze immediately halts delegated agent sends too.
    client.freeze(&owner, &guardian);
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &50_000_000),
        Err(Ok(Error::AccountFrozen))
    );
    client.unfreeze(&owner);

    // Expiry blocks delegate once timestamp reaches `expires_at`.
    env.ledger().set_timestamp(expires_at);
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &50_000_000),
        Err(Ok(Error::DelegateExpired))
    );

    // Re-authorize with no expiry, then revoke.
    client.authorize_delegate(&owner, &delegate, &250_000_000, &400_000_000, &0, &allowlist);
    client.revoke_delegate(&owner, &delegate);
    assert_eq!(client.get_delegate_policy(&owner, &delegate), None);
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &50_000_000),
        Err(Ok(Error::DelegateNotAuthorized))
    );
}

#[test]
fn authorize_delegate_rejects_unbounded_allowlist() {
    let (env, _, owner, _, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let delegate = Address::generate(&env);

    let mut too_many = Vec::new(&env);
    for _ in 0..11 {
        too_many.push_back(Address::generate(&env));
    }

    assert_eq!(
        client.try_authorize_delegate(&owner, &delegate, &100, &500, &0, &too_many),
        Err(Ok(Error::TooManyAllowedRecipients))
    );
}

#[test]
fn rolling_24h_window_boundary_at_86399_vs_86400_for_owner_and_delegate() {
    let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate = Address::generate(&env);
    let start = 1_700_000_000u64;

    // 1. Owner window boundary
    client.set_policy(&owner, &0, &100_000_000, &0, &86_400, &None);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &100_000_000),
        SendResult::Executed
    );

    // At t = start + 86_399 -> still inside current window -> ExceedsDailyLimit
    env.ledger().set_timestamp(start + 86_399);
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &1),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // At t = start + 86_400 -> cleanly resets spent to new amount
    env.ledger().set_timestamp(start + 86_400);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &25_000_000),
        SendResult::Executed
    );
    assert_eq!(client.get_daily_spend(&owner).spent, 25_000_000);
    assert_eq!(client.get_daily_spend(&owner).window_start, start + 86_400);

    // 2. Delegate window boundary
    token.approve(&owner, &contract_id, &1_000_000_000, &100_000);
    client.set_policy(&owner, &0, &500_000_000, &0, &86_400, &None);
    let empty_allowlist: Vec<Address> = Vec::new(&env);
    client.authorize_delegate(&owner, &delegate, &0, &40_000_000, &0, &empty_allowlist);

    let del_start = start + 86_400;
    client.delegated_send(&owner, &delegate, &recipient, &40_000_000);

    // At t = del_start + 86_399 -> still inside delegate window -> ExceedsDailyLimit
    env.ledger().set_timestamp(del_start + 86_399);
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &1),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // At t = del_start + 86_400 -> cleanly resets delegate spent to new amount
    env.ledger().set_timestamp(del_start + 86_400);
    client.delegated_send(&owner, &delegate, &recipient, &15_000_000);
    let del_window = client.get_delegate_daily_spend(&owner, &delegate);
    assert_eq!(del_window.spent, 15_000_000);
    assert_eq!(del_window.window_start, del_start + 86_400);
}

mod prop_invariants {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(32))]

        #[test]
        fn prop_conservation_of_usdc_across_send_hold_release_and_cancel(
            threshold in 10_000_000i128..=500_000_000i128,
            amount in 1i128..=1_000_000_000i128,
            should_cancel in any::<bool>(),
        ) {
            let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);

            let initial_total = token.balance(&owner) + token.balance(&recipient) + token.balance(&contract_id);
            client.set_policy(&owner, &0, &0, &threshold, &86_400, &None);

            match client.send_or_hold(&owner, &recipient, &amount) {
                SendResult::Executed => {
                    prop_assert!(amount < threshold);
                    prop_assert_eq!(token.balance(&recipient), amount);
                }
                SendResult::Held(hold_id) => {
                    prop_assert!(amount >= threshold);
                    prop_assert_eq!(token.balance(&contract_id), amount);
                    if should_cancel {
                        client.cancel_hold(&owner, &hold_id);
                        prop_assert_eq!(token.balance(&recipient), 0);
                    } else {
                        env.ledger().set_timestamp(1_700_000_000 + 86_400);
                        client.release_hold(&hold_id);
                        prop_assert_eq!(token.balance(&recipient), amount);
                    }
                }
            }

            let final_total = token.balance(&owner) + token.balance(&recipient) + token.balance(&contract_id);
            prop_assert_eq!(final_total, initial_total);
            prop_assert_eq!(token.balance(&contract_id), 0);
        }

        #[test]
        fn prop_daily_cap_never_exceeded_within_window(
            daily_cap in 100_000_000i128..=1_000_000_000i128,
            first in 1i128..=500_000_000i128,
            second in 1i128..=600_000_000i128,
        ) {
            let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);

            client.set_policy(&owner, &0, &daily_cap, &0, &86_400, &None);

            let _ = client.try_send_or_hold(&owner, &recipient, &first);
            let _ = client.try_send_or_hold(&owner, &recipient, &second);

            prop_assert!(token.balance(&recipient) <= daily_cap);
            prop_assert!(client.get_daily_spend(&owner).spent <= daily_cap);
        }

        #[test]
        fn prop_frozen_account_never_transfers_out(
            amount in 1i128..=500_000_000i128,
        ) {
            let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);

            client.set_policy(&owner, &0, &0, &0, &86_400, &Some(guardian.clone()));
            client.freeze(&owner, &guardian);

            let res = client.try_send_or_hold(&owner, &recipient, &amount);
            prop_assert_eq!(res, Err(Ok(Error::AccountFrozen)));
            prop_assert_eq!(token.balance(&recipient), 0);
        }
    }
}
