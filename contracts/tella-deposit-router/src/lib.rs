#![no_std]

//! Tella Protocol 30 (CAP-0084) Muxed-Contract Deposit Router.
//!
//! "One contract, a million deposit addresses":
//! Every Telegram `chat_id` or WhatsApp account maps deterministically to a
//! 64-bit `muxed_id`, yielding a Protocol 30 muxed contract address (`W...`)
//! sharing this single deployed contract instance.
//!
//! - If a user already has an active wallet registered at `Route(muxed_id)`,
//!   incoming USDC deposits route straight to their wallet in one call.
//! - If a user has not yet activated a classic account, incoming USDC is
//!   safely credited to their fine-grained `persistent()` `VirtualBalance(muxed_id)`
//!   with zero per-user XLM reserve cost until claimed.
//!
//! 2026 Protocol 30 compliance:
//! - `soroban-sdk` 30.0.0 targeting `wasm32v1-none` (<= 128 KB).
//! - SEP-46/SEP-55 embedded `contractmeta!` (`source_repo`, `home_domain`).
//! - Atomic CAP-0058 `__constructor` pinning `Admin` and USDC SAC `Token`.
//! - CAP-0084 `MuxedAddress` (`.address()` + `.id()`), verifying base address
//!   matches `env.current_contract_address()`.
//! - Outer-layer `require_auth()` before nested SAC `token.transfer`.
//! - Typed CAP-0067 `#[contractevent]` structs & `#[contracterror]` codes.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype, token,
    Address, BytesN, Env, MuxedAddress, Vec,
};

contractmeta!(key = "source_repo", val = "github:tella-cash/S_tella_R");
contractmeta!(key = "home_domain", val = "s-tella-r.vercel.app");
contractmeta!(key = "protocol", val = "30");

const LEDGERS_PER_DAY: u32 = 17_280;
const INSTANCE_LIFETIME_THRESHOLD: u32 = LEDGERS_PER_DAY * 30;
const INSTANCE_BUMP_AMOUNT: u32 = LEDGERS_PER_DAY * 120;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = LEDGERS_PER_DAY * 30;
const PERSISTENT_BUMP_AMOUNT: u32 = LEDGERS_PER_DAY * 120;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Contract admin (instance storage).
    Admin,
    /// Pinned Circle USDC SAC contract address (instance storage).
    Token,
    /// Emergency circuit breaker flag (instance storage).
    Paused,
    /// Cumulative routed + credited USDC volume in stroops (instance storage).
    TotalVolume,
    /// Optional `TellaPolicyContract` address for freeze checks on claims (instance storage).
    PolicyContract,
    /// Deterministic 64-bit muxed_id -> active user wallet address (persistent storage).
    Route(u64),
    /// Virtual sub-balance for unactivated muxed_ids in stroops (persistent storage).
    VirtualBalance(u64),
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum DepositOutcome {
    /// Forwarded immediately to the registered recipient wallet.
    Routed(u64),
    /// Credited to the muxed_id's zero-reserve virtual balance until claimed.
    Credited(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    InvalidAmount = 2,
    MissingMuxedId = 3,
    WrongContractTarget = 4,
    ContractPaused = 5,
    NothingToClaim = 6,
    Unauthorized = 7,
    Overflow = 8,
    RecipientFrozen = 9,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteRegistered {
    #[topic]
    pub muxed_id: u64,
    pub recipient: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteCleared {
    #[topic]
    pub muxed_id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MuxedDepositRouted {
    #[topic]
    pub muxed_id: u64,
    #[topic]
    pub from: Address,
    pub recipient: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MuxedDepositCredited {
    #[topic]
    pub muxed_id: u64,
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub new_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MuxedBalanceClaimed {
    #[topic]
    pub muxed_id: u64,
    pub recipient: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterPausedEvent {
    #[topic]
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterUnpausedEvent {
    #[topic]
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterUpgradedEvent {
    #[topic]
    pub admin: Address,
    pub new_wasm_hash: BytesN<32>,
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
    val: &V,
) {
    let storage = env.storage().persistent();
    storage.set(key, val);
    storage.extend_ttl(key, PERSISTENT_LIFETIME_THRESHOLD, PERSISTENT_BUMP_AMOUNT);
}

fn read_admin(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(Error::NotInitialized)
}

fn read_token(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Token)
        .ok_or(Error::NotInitialized)
}

fn require_not_paused(env: &Env) -> Result<(), Error> {
    let paused: bool = env
        .storage()
        .instance()
        .get(&DataKey::Paused)
        .unwrap_or(false);
    if paused {
        return Err(Error::ContractPaused);
    }
    Ok(())
}

fn is_recipient_frozen(env: &Env, recipient: &Address) -> bool {
    let policy_addr: Option<Address> = env.storage().instance().get(&DataKey::PolicyContract);
    match policy_addr {
        None => false,
        Some(addr) => {
            use soroban_sdk::{IntoVal, Symbol};
            env.invoke_contract::<bool>(
                &addr,
                &Symbol::new(env, "is_frozen"),
                soroban_sdk::vec![env, recipient.clone().into_val(env)],
            )
        }
    }
}

#[contract]
pub struct TellaDepositRouter;

#[contractimpl]
impl TellaDepositRouter {
    /// Atomic Protocol 30 constructor (CAP-0058). Pins admin and USDC SAC token.
    pub fn __constructor(env: Env, admin: Address, token: Address) {
        let storage = env.storage().instance();
        storage.set(&DataKey::Admin, &admin);
        storage.set(&DataKey::Token, &token);
        storage.set(&DataKey::Paused, &false);
        storage.set(&DataKey::TotalVolume, &0_i128);
        bump_instance(&env);
    }

    /// Registers a deterministic `muxed_id` -> `recipient` wallet route.
    pub fn register_route(env: Env, muxed_id: u64, recipient: Address) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();

        set_persistent(&env, &DataKey::Route(muxed_id), &recipient);
        bump_instance(&env);

        RouteRegistered {
            muxed_id,
            recipient,
        }
        .publish(&env);
        Ok(())
    }

    /// Registers up to 20 deterministic `muxed_id` -> `recipient` wallet routes in a single call.
    /// Useful for efficient batch onboarding of new users.
    pub fn batch_register_routes(
        env: Env,
        muxed_ids: Vec<u64>,
        recipients: Vec<Address>,
    ) -> Result<(), Error> {
        if muxed_ids.len() != recipients.len() {
            return Err(Error::InvalidAmount);
        }
        if muxed_ids.len() > 20 || muxed_ids.is_empty() {
            return Err(Error::InvalidAmount);
        }

        let admin = read_admin(&env)?;
        admin.require_auth();

        for i in 0..muxed_ids.len() {
            let muxed_id = muxed_ids.get(i).unwrap();
            let recipient = recipients.get(i).unwrap();
            set_persistent(&env, &DataKey::Route(muxed_id), &recipient);

            RouteRegistered {
                muxed_id,
                recipient,
            }
            .publish(&env);
        }
        bump_instance(&env);
        Ok(())
    }

    /// Self-custodial route rotation: allows the current registered recipient
    /// of `muxed_id` to rotate their route to `new_recipient` without admin intervention.
    pub fn rotate_route(env: Env, muxed_id: u64, new_recipient: Address) -> Result<(), Error> {
        require_not_paused(&env)?;

        let current_route: Address = env
            .storage()
            .persistent()
            .get(&DataKey::Route(muxed_id))
            .ok_or(Error::Unauthorized)?;
        current_route.require_auth();

        set_persistent(&env, &DataKey::Route(muxed_id), &new_recipient);
        bump_instance(&env);

        RouteRegistered {
            muxed_id,
            recipient: new_recipient,
        }
        .publish(&env);
        Ok(())
    }

    /// Removes an existing `muxed_id` route so subsequent deposits accumulate in virtual balance.
    pub fn clear_route(env: Env, muxed_id: u64) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();

        env.storage().persistent().remove(&DataKey::Route(muxed_id));
        bump_instance(&env);

        RouteCleared { muxed_id }.publish(&env);
        Ok(())
    }

    /// Deposits USDC to a Protocol 30 CAP-0084 muxed contract address (`W...`).
    ///
    /// Always checks outer-layer `from.require_auth()` before nested SAC
    /// `token.transfer`, validates `to.address() == current_contract_address()`,
    /// and extracts the 64-bit `muxed_id` via `to.id()`.
    pub fn deposit(
        env: Env,
        from: Address,
        to: MuxedAddress,
        amount: i128,
    ) -> Result<DepositOutcome, Error> {
        // Outer-layer auth before any nested token transfer.
        from.require_auth();
        require_not_paused(&env)?;

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        // CAP-0084 safety: never assume muxed addresses are accounts; verify
        // the underlying base address targets THIS router contract.
        let self_addr = env.current_contract_address();
        if to.address() != self_addr {
            return Err(Error::WrongContractTarget);
        }
        let muxed_id = to.id().ok_or(Error::MissingMuxedId)?;

        let token_id = read_token(&env)?;
        let token_client = token::Client::new(&env, &token_id);

        let prev_total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalVolume)
            .unwrap_or(0);
        let next_total = prev_total.checked_add(amount).ok_or(Error::Overflow)?;
        env.storage().instance().set(&DataKey::TotalVolume, &next_total);
        bump_instance(&env);

        let route: Option<Address> = env.storage().persistent().get(&DataKey::Route(muxed_id));
        if let Some(recipient) = route {
            token_client.transfer(&from, &recipient, &amount);

            MuxedDepositRouted {
                muxed_id,
                from,
                recipient,
                amount,
            }
            .publish(&env);
            return Ok(DepositOutcome::Routed(muxed_id));
        }

        // Zero-reserve virtual sub-balance credit (CEI: state update before transfer).
        let bal_key = DataKey::VirtualBalance(muxed_id);
        let prev_bal: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        let new_balance = prev_bal.checked_add(amount).ok_or(Error::Overflow)?;
        set_persistent(&env, &bal_key, &new_balance);

        token_client.transfer(&from, &self_addr, &amount);

        MuxedDepositCredited {
            muxed_id,
            from,
            amount,
            new_balance,
        }
        .publish(&env);
        Ok(DepositOutcome::Credited(muxed_id))
    }

    /// Claims accumulated virtual USDC balance for `muxed_id` into `recipient`.
    /// Permitted even while paused (safe-exit invariant).
    ///
    /// Authorized by either:
    /// - the registered `recipient` (`Route(muxed_id) == recipient`), OR
    /// - the contract `Admin` (when onboarding a zero-reserve user to their new wallet).
    pub fn claim(
        env: Env,
        caller: Address,
        muxed_id: u64,
        recipient: Address,
    ) -> Result<i128, Error> {
        caller.require_auth();

        let admin = read_admin(&env)?;
        let registered_route: Option<Address> =
            env.storage().persistent().get(&DataKey::Route(muxed_id));

        let is_admin = caller == admin;
        let is_registered_owner = registered_route
            .as_ref()
            .map(|r| *r == caller && *r == recipient)
            .unwrap_or(false);

        if !is_admin && !is_registered_owner {
            return Err(Error::Unauthorized);
        }
        if is_recipient_frozen(&env, &recipient) {
            return Err(Error::RecipientFrozen);
        }

        let bal_key = DataKey::VirtualBalance(muxed_id);
        let amount: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        if amount <= 0 {
            return Err(Error::NothingToClaim);
        }

        // Effects before interaction.
        set_persistent(&env, &bal_key, &0_i128);
        if registered_route.is_none() {
            set_persistent(&env, &DataKey::Route(muxed_id), &recipient);
        }
        bump_instance(&env);

        let token_id = read_token(&env)?;
        let token_client = token::Client::new(&env, &token_id);
        let self_addr = env.current_contract_address();
        token_client.transfer(&self_addr, &recipient, &amount);

        MuxedBalanceClaimed {
            muxed_id,
            recipient,
            amount,
        }
        .publish(&env);
        Ok(amount)
    }

    pub fn pause(env: Env) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        env.storage().instance().set(&DataKey::Paused, &true);
        bump_instance(&env);
        RouterPausedEvent { admin }.publish(&env);
        Ok(())
    }

    pub fn unpause(env: Env) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        env.storage().instance().set(&DataKey::Paused, &false);
        bump_instance(&env);
        RouterUnpausedEvent { admin }.publish(&env);
        Ok(())
    }

    /// Configures or clears the optional `TellaPolicyContract` address used to
    /// check `is_frozen(recipient)` during virtual-balance claims.
    pub fn set_policy_contract(
        env: Env,
        policy_contract: Option<Address>,
    ) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        match policy_contract {
            Some(addr) => env.storage().instance().set(&DataKey::PolicyContract, &addr),
            None => env.storage().instance().remove(&DataKey::PolicyContract),
        }
        bump_instance(&env);
        Ok(())
    }

    pub fn get_policy_contract(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PolicyContract)
    }

    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        bump_instance(&env);
        RouterUpgradedEvent {
            admin,
            new_wasm_hash: new_wasm_hash.clone(),
        }
        .publish(&env);
        env.deployer()
            .update_current_contract(soroban_sdk::ContractExecutable::Wasm(new_wasm_hash));
        Ok(())
    }

    pub fn get_admin(env: Env) -> Result<Address, Error> {
        read_admin(&env)
    }

    pub fn get_token(env: Env) -> Result<Address, Error> {
        read_token(&env)
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }

    pub fn get_route(env: Env, muxed_id: u64) -> Option<Address> {
        env.storage().persistent().get(&DataKey::Route(muxed_id))
    }

    pub fn get_virtual_balance(env: Env, muxed_id: u64) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::VirtualBalance(muxed_id))
            .unwrap_or(0)
    }

    pub fn get_total_volume(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalVolume)
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    extern crate std;

    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Events, MockAuth, MockAuthInvoke, MuxedAddress as _},
        token::{Client as TokenClient, StellarAssetClient},
        Env, Event as _, IntoVal,
    };

    const USDC: i128 = 10_000_000;

    fn setup() -> (
        Env,
        TellaDepositRouterClient<'static>,
        Address,
        Address,
        Address,
        Address,
    ) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer);
        let token_id = sac.address();

        let router_id = env.register(TellaDepositRouter, (&admin, &token_id));
        let client = TellaDepositRouterClient::new(&env, &router_id);

        let sender = Address::generate(&env);
        let recipient = Address::generate(&env);
        StellarAssetClient::new(&env, &token_id).mint(&sender, &(1_000 * USDC));

        (env, client, admin, token_id, sender, recipient)
    }

    #[test]
    fn muxed_deposit_routes_immediately_when_registered() {
        let (env, client, _admin, token_id, sender, recipient) = setup();
        let token = TokenClient::new(&env, &token_id);
        let muxed_id: u64 = 1_162_690_160;

        client.register_route(&muxed_id, &recipient);
        assert_eq!(client.get_route(&muxed_id), Some(recipient.clone()));

        let muxed_target = MuxedAddress::new(client.address.clone(), muxed_id);
        let outcome = client.deposit(&sender, &muxed_target, &(25 * USDC));

        let expected_event = MuxedDepositRouted {
            muxed_id,
            from: sender.clone(),
            recipient: recipient.clone(),
            amount: 25 * USDC,
        };
        assert_eq!(
            env.events().all().filter_by_contract(&client.address),
            std::vec![expected_event.to_xdr(&env, &client.address)]
        );

        assert_eq!(outcome, DepositOutcome::Routed(muxed_id));
        assert_eq!(token.balance(&recipient), 25 * USDC);
        assert_eq!(token.balance(&client.address), 0);
        assert_eq!(client.get_total_volume(), 25 * USDC);
    }

    #[test]
    fn muxed_deposit_credits_zero_reserve_virtual_balance_and_claims_safely() {
        let (env, client, admin, token_id, sender, recipient) = setup();
        let token = TokenClient::new(&env, &token_id);
        let muxed_id: u64 = 9_998_887_776;

        let muxed_target = MuxedAddress::new(client.address.clone(), muxed_id);
        let outcome = client.deposit(&sender, &muxed_target, &(40 * USDC));

        assert_eq!(outcome, DepositOutcome::Credited(muxed_id));
        assert_eq!(client.get_virtual_balance(&muxed_id), 40 * USDC);
        assert_eq!(token.balance(&client.address), 40 * USDC);

        // Safe-exit invariant: claiming virtual funds works even while router is paused.
        client.pause();
        assert!(client.is_paused());

        // New deposits blocked while paused.
        assert_eq!(
            client.try_deposit(&sender, &muxed_target, &(5 * USDC)),
            Err(Ok(Error::ContractPaused))
        );

        // Unauthorized stranger cannot claim.
        let attacker = Address::generate(&env);
        assert_eq!(
            client.try_claim(&attacker, &muxed_id, &attacker),
            Err(Ok(Error::Unauthorized))
        );

        // Admin onboards the zero-reserve user and claims into their new wallet.
        let claimed = client.claim(&admin, &muxed_id, &recipient);
        assert_eq!(claimed, 40 * USDC);
        assert_eq!(client.get_virtual_balance(&muxed_id), 0);
        assert_eq!(token.balance(&recipient), 40 * USDC);
        assert_eq!(client.get_route(&muxed_id), Some(recipient));
    }

    #[test]
    fn rejects_non_muxed_address_and_wrong_contract_target() {
        let (_env, client, _admin, _token_id, sender, other) = setup();

        // Plain contract address without a muxed_id must fail.
        let plain_target = MuxedAddress::from(client.address.clone());
        assert_eq!(
            client.try_deposit(&sender, &plain_target, &(10 * USDC)),
            Err(Ok(Error::MissingMuxedId))
        );

        // Muxed address pointing at a different address must fail.
        let wrong_target = MuxedAddress::new(other, 42);
        assert_eq!(
            client.try_deposit(&sender, &wrong_target, &(10 * USDC)),
            Err(Ok(Error::WrongContractTarget))
        );
    }

    #[test]
    fn deposit_enforces_outer_layer_sender_auth() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer);
        let token_id = sac.address();
        let router_id = env.register(TellaDepositRouter, (&admin, &token_id));
        let client = TellaDepositRouterClient::new(&env, &router_id);
        let sender = Address::generate(&env);

        env.mock_all_auths();
        StellarAssetClient::new(&env, &token_id).mint(&sender, &(100 * USDC));

        let muxed_target = MuxedAddress::new(router_id.clone(), 77);
        let amount = 10 * USDC;

        client
            .mock_auths(&[MockAuth {
                address: &sender,
                invoke: &MockAuthInvoke {
                    contract: &router_id,
                    fn_name: "deposit",
                    args: (sender.clone(), muxed_target.clone(), amount).into_val(&env),
                    sub_invokes: &[MockAuthInvoke {
                        contract: &token_id,
                        fn_name: "transfer",
                        args: (sender.clone(), router_id.clone(), amount).into_val(&env),
                        sub_invokes: &[],
                    }],
                },
            }])
            .deposit(&sender, &muxed_target, &amount);

        assert_eq!(client.get_virtual_balance(&77), amount);
    }

    #[test]
    fn batch_register_routes_adds_multiple_routes() {
        let (env, client, _admin, _token_id, _sender, _recipient) = setup();

        let muxed_ids = soroban_sdk::vec![&env, 100, 101, 102];
        let recipients = soroban_sdk::vec![&env, Address::generate(&env), Address::generate(&env), Address::generate(&env)];

        client.batch_register_routes(&muxed_ids, &recipients);

        // Verify events published for each route before subsequent read calls reset env.events()
        let events = env.events().all().filter_by_contract(&client.address);
        assert_eq!(events.events().len(), 3);

        assert_eq!(client.get_route(&100), Some(recipients.get(0).unwrap()));
        assert_eq!(client.get_route(&101), Some(recipients.get(1).unwrap()));
        assert_eq!(client.get_route(&102), Some(recipients.get(2).unwrap()));
    }

    #[test]
    fn batch_register_routes_rejects_mismatched_arrays() {
        let (env, client, _admin, _token_id, _sender, _recipient) = setup();

        let muxed_ids = soroban_sdk::vec![&env, 100, 101];
        let recipients = soroban_sdk::vec![&env, Address::generate(&env)];

        assert_eq!(
            client.try_batch_register_routes(&muxed_ids, &recipients),
            Err(Ok(Error::InvalidAmount))
        );
    }

    #[test]
    fn batch_register_routes_rejects_empty_arrays() {
        let (env, client, _admin, _token_id, _sender, _recipient) = setup();

        let muxed_ids = soroban_sdk::vec![&env];
        let recipients = soroban_sdk::vec![&env];

        assert_eq!(
            client.try_batch_register_routes(&muxed_ids, &recipients),
            Err(Ok(Error::InvalidAmount))
        );
    }

    #[test]
    fn batch_register_routes_rejects_over_20() {
        let (env, client, _admin, _token_id, _sender, _recipient) = setup();

        let mut muxed_ids = soroban_sdk::Vec::new(&env);
        let mut recipients = soroban_sdk::Vec::new(&env);
        for i in 0..21u64 {
            muxed_ids.push_back(i);
            recipients.push_back(Address::generate(&env));
        }

        assert_eq!(
            client.try_batch_register_routes(&muxed_ids, &recipients),
            Err(Ok(Error::InvalidAmount))
        );
    }

    #[test]
    fn batch_register_routes_accepts_exactly_20() {
        let (env, client, _admin, _token_id, _sender, _recipient) = setup();

        let mut muxed_ids = soroban_sdk::Vec::new(&env);
        let mut recipients = soroban_sdk::Vec::new(&env);
        for i in 0..20u64 {
            muxed_ids.push_back(i);
            recipients.push_back(Address::generate(&env));
        }

        client.batch_register_routes(&muxed_ids, &recipients);

        for i in 0..20u64 {
            assert_eq!(client.get_route(&i), Some(recipients.get(i as u32).unwrap()));
        }
    }

    #[contract]
    pub struct MockPolicyContract;

    #[contractimpl]
    impl MockPolicyContract {
        pub fn set_frozen(env: Env, owner: Address, frozen: bool) {
            env.storage().persistent().set(&owner, &frozen);
        }
        pub fn is_frozen(env: Env, owner: Address) -> bool {
            env.storage().persistent().get(&owner).unwrap_or(false)
        }
    }

    #[test]
    fn rotate_route_allows_owner_self_custody_and_blocks_unregistered() {
        let (env, client, _admin, token_id, sender, original_owner) = setup();
        let new_owner = Address::generate(&env);
        let muxed_id = 555u64;

        // Rotating an unregistered muxed_id must fail with Unauthorized.
        assert_eq!(
            client.try_rotate_route(&muxed_id, &new_owner),
            Err(Ok(Error::Unauthorized))
        );

        // Admin registers initial route for original_owner.
        client.register_route(&muxed_id, &original_owner);

        // Original owner rotates route to new_owner with explicit owner auth.
        client
            .mock_auths(&[MockAuth {
                address: &original_owner,
                invoke: &MockAuthInvoke {
                    contract: &client.address,
                    fn_name: "rotate_route",
                    args: (muxed_id, new_owner.clone()).into_val(&env),
                    sub_invokes: &[],
                },
            }])
            .rotate_route(&muxed_id, &new_owner);

        assert_eq!(client.get_route(&muxed_id), Some(new_owner.clone()));

        // Subsequent deposits route directly to new_owner.
        env.mock_all_auths();
        let target = MuxedAddress::new(client.address.clone(), muxed_id);
        assert_eq!(
            client.deposit(&sender, &target, &(15 * USDC)),
            DepositOutcome::Routed(muxed_id)
        );
        let token = TokenClient::new(&env, &token_id);
        assert_eq!(token.balance(&new_owner), 15 * USDC);
        assert_eq!(token.balance(&original_owner), 0);
    }

    #[test]
    #[should_panic]
    fn rotate_route_rejects_hijack_by_non_owner() {
        let (env, client, _admin, _token_id, _sender, original_owner) = setup();
        let attacker = Address::generate(&env);
        let muxed_id = 777u64;

        client.register_route(&muxed_id, &original_owner);

        // Attacker signs rotate_route instead of original_owner -> must panic on auth check.
        client
            .mock_auths(&[MockAuth {
                address: &attacker,
                invoke: &MockAuthInvoke {
                    contract: &client.address,
                    fn_name: "rotate_route",
                    args: (muxed_id, attacker.clone()).into_val(&env),
                    sub_invokes: &[],
                },
            }])
            .rotate_route(&muxed_id, &attacker);
    }

    mod prop_invariants {
        use super::*;
        use proptest::prelude::*;

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(32))]

            #[test]
            fn prop_conservation_of_usdc_across_deposits_routes_and_claims(
                muxed_id in 1u64..=10_000u64,
                first in 1i128..=200_000_000i128,
                second in 1i128..=200_000_000i128,
                register_before_first in any::<bool>(),
            ) {
                let (_env, client, admin, token_id, sender, recipient) = setup();
                let token = TokenClient::new(&_env, &token_id);
                let target = MuxedAddress::new(client.address.clone(), muxed_id);

                let initial_total =
                    token.balance(&sender) + token.balance(&client.address) + token.balance(&recipient);

                if register_before_first {
                    client.register_route(&muxed_id, &recipient);
                }

                client.deposit(&sender, &target, &first);
                let mid_total =
                    token.balance(&sender) + token.balance(&client.address) + token.balance(&recipient);
                prop_assert_eq!(mid_total, initial_total);

                // Clear route so the second deposit always credits virtual balance
                client.clear_route(&muxed_id);
                client.deposit(&sender, &target, &second);

                let expected_virtual = if register_before_first { second } else { first + second };
                prop_assert_eq!(client.get_virtual_balance(&muxed_id), expected_virtual);

                let claimed = client.claim(&admin, &muxed_id, &recipient);
                prop_assert_eq!(claimed, expected_virtual);

                let final_total =
                    token.balance(&sender) + token.balance(&client.address) + token.balance(&recipient);
                prop_assert_eq!(final_total, initial_total);
                prop_assert_eq!(token.balance(&client.address), 0);
                prop_assert_eq!(token.balance(&recipient), first + second);
            }

            #[test]
            fn prop_virtual_balance_monotonic_and_resets_to_zero_on_claim(
                muxed_id in 1u64..=10_000u64,
                d1 in 1i128..=100_000_000i128,
                d2 in 1i128..=100_000_000i128,
                d3 in 1i128..=100_000_000i128,
            ) {
                let (_env, client, admin, _token_id, sender, recipient) = setup();
                let target = MuxedAddress::new(client.address.clone(), muxed_id);

                prop_assert_eq!(client.get_virtual_balance(&muxed_id), 0);

                client.deposit(&sender, &target, &d1);
                let b1 = client.get_virtual_balance(&muxed_id);
                prop_assert_eq!(b1, d1);

                client.deposit(&sender, &target, &d2);
                let b2 = client.get_virtual_balance(&muxed_id);
                prop_assert!(b2 > b1);
                prop_assert_eq!(b2, d1 + d2);

                client.deposit(&sender, &target, &d3);
                let b3 = client.get_virtual_balance(&muxed_id);
                prop_assert!(b3 > b2);
                prop_assert_eq!(b3, d1 + d2 + d3);

                let claimed = client.claim(&admin, &muxed_id, &recipient);
                prop_assert_eq!(claimed, d1 + d2 + d3);
                prop_assert_eq!(client.get_virtual_balance(&muxed_id), 0);
            }
        }
    }

    #[test]
    fn cross_contract_policy_freeze_blocks_router_claim_until_unfrozen() {
        let (env, router, admin, _token_id, sender, recipient) = setup();
        let policy_id = env.register(MockPolicyContract, ());
        let policy = MockPolicyContractClient::new(&env, &policy_id);

        // Link router to policy contract
        router.set_policy_contract(&Some(policy_id.clone()));
        assert_eq!(router.get_policy_contract(), Some(policy_id));

        let muxed_id = 888u64;
        let target = MuxedAddress::new(router.address.clone(), muxed_id);
        router.deposit(&sender, &target, &(25 * USDC));

        // Freeze recipient -> router claim must fail with RecipientFrozen
        policy.set_frozen(&recipient, &true);
        assert_eq!(
            router.try_claim(&admin, &muxed_id, &recipient),
            Err(Ok(Error::RecipientFrozen))
        );
        assert_eq!(router.get_virtual_balance(&muxed_id), 25 * USDC);

        // Unfreeze recipient -> router claim succeeds
        policy.set_frozen(&recipient, &false);
        let claimed = router.claim(&admin, &muxed_id, &recipient);
        assert_eq!(claimed, 25 * USDC);
        assert_eq!(router.get_virtual_balance(&muxed_id), 0);
    }
}
