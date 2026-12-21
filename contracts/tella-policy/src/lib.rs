#![no_std]

//! Tella On-Chain Spend Policy, CAP-71 Delegated Auth & Panic-Freeze Contract (Stellar Protocol 30).
//!
//! Brings Tella's core consumer-safety guarantees on-chain over Stellar Asset
//! Contract (SAC) USDC:
//! - Per-transfer ceiling (`max_single`)
//! - Rolling 24-hour cumulative spend cap (`daily_limit`)
//! - Timelocked large-send escrow (`hold_threshold` + `hold_duration_secs`)
//! - Asymmetric panic freeze: a registered `guardian` (or the `owner`) can
//!   freeze outbound transfers, delegated agents, and pending hold releases,
//!   while ONLY `owner` can unfreeze or cancel holds.
//! - Bounded delegated-signer policies (`authorize_delegate` / `revoke_delegate` /
//!   `delegated_send`) for AI agents, recurring bots, or secondary devices with
//!   hard per-tx caps, rolling 24h caps, recipient allowlists, and expiry.
//! - Admin emergency circuit breaker (`pause` / `unpause`) with safe-exit
//!   `cancel_hold` refunds preserved during pause, plus SEP-49 gated WASM
//!   `upgrade`.
//!
//! 2026 Stellar Protocol 30 compliance notes:
//! - `soroban-sdk` 30.0.0 targeting `wasm32v1-none` (<= 128 KB).
//! - SEP-46 / SEP-55 embedded `contractmeta!` (`source_repo`, `home_domain`).
//! - Atomic `__constructor` (CAP-0058) — no front-runnable `initialize()`.
//! - Structured `#[contractevent]` structs (CAP-0067).
//! - 3-tier storage hygiene: `instance()` holds only global config (`Admin`,
//!   `Token`, `NextHoldId`, `Paused`); per-user, per-delegate, and per-hold state
//!   live in fine-grained `persistent()` keys so parallel transactions do not contend.
//! - Outer-layer `require_auth()` precedes every nested `token.transfer` /
//!   `token.transfer_from` call to prevent middleware auth-tree replay.
//! - Timelocks and delegate expirations rely on `env.ledger().timestamp()`,
//!   never on storage TTL expiry.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype, token,
    Address, BytesN, Env, Vec,
};

contractmeta!(key = "source_repo", val = "github:tella-cash/S_tella_R");
contractmeta!(key = "home_domain", val = "s-tella-r.vercel.app");
contractmeta!(key = "protocol", val = "30");

const LEDGERS_PER_DAY: u32 = 17_280;
const INSTANCE_LIFETIME_THRESHOLD: u32 = LEDGERS_PER_DAY * 30;
const INSTANCE_BUMP_AMOUNT: u32 = LEDGERS_PER_DAY * 120;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = LEDGERS_PER_DAY * 30;
const PERSISTENT_BUMP_AMOUNT: u32 = LEDGERS_PER_DAY * 120;

const DAILY_WINDOW_SECS: u64 = 86_400;
const MAX_HOLD_DURATION_SECS: u64 = 7 * 86_400;
const MAX_ALLOWED_RECIPIENTS: u32 = 10;
const MAX_BATCH_RECIPIENTS: u32 = 10;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Contract admin (instance storage).
    Admin,
    /// Pending admin during two-step admin transfer (instance storage).
    PendingAdmin,
    /// Allowed SEP-41 / SAC token contract address, e.g. Circle USDC SAC (instance storage).
    Token,
    /// Monotonic hold identifier counter (instance storage).
    NextHoldId,
    /// Emergency circuit-breaker pause flag (instance storage).
    Paused,
    /// Per-owner spend policy (persistent storage).
    Policy(Address),
    /// Per-owner rolling 24h spend window (persistent storage).
    DailySpend(Address),
    /// Per-owner freeze status (persistent storage).
    Frozen(Address),
    /// Escrowed delayed transfer by hold id (persistent storage).
    Hold(u64),
    /// Per-(owner, delegate) bounded spending policy (persistent storage).
    Delegate(Address, Address),
    /// Per-(owner, delegate) rolling 24h spend window (persistent storage).
    DelegateDailySpend(Address, Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegatePolicy {
    /// Maximum single delegated transfer in token stroops (0 = inherits owner cap).
    pub max_single: i128,
    /// Rolling 24h cumulative delegated cap in token stroops (0 = inherits owner cap).
    pub daily_limit: i128,
    /// Unix timestamp after which delegation expires (0 = no expiry).
    pub expires_at: u64,
    /// Optional recipient allowlist (empty = any recipient; max 10 entries).
    pub allowed_recipients: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendPolicy {
    /// Maximum single transfer in token stroops (0 = unlimited).
    pub max_single: i128,
    /// Rolling 24-hour cumulative cap in token stroops (0 = unlimited).
    pub daily_limit: i128,
    /// Transfers >= this amount are escrowed for `hold_duration_secs` (0 = disabled).
    pub hold_threshold: i128,
    /// Delay window in seconds before a held transfer can be released.
    pub hold_duration_secs: u64,
    /// Optional panic-freeze guardian (can freeze, can never spend or unfreeze).
    pub guardian: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DailySpendWindow {
    pub window_start: u64,
    pub spent: i128,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum HoldStatus {
    Holding,
    Released,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HeldTransfer {
    pub id: u64,
    pub owner: Address,
    pub to: Address,
    pub amount: i128,
    pub created_at: u64,
    pub release_at: u64,
    pub status: HoldStatus,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum SendResult {
    Executed,
    Held(u64),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchTransferItem {
    pub to: Address,
    pub amount: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    InvalidAmount = 2,
    InvalidPolicy = 3,
    AccountFrozen = 4,
    ExceedsSingleLimit = 5,
    ExceedsDailyLimit = 6,
    Unauthorized = 7,
    HoldNotFound = 8,
    HoldNotActive = 9,
    HoldStillLocked = 10,
    Overflow = 11,
    ContractPaused = 12,
    DelegateNotAuthorized = 13,
    DelegateExpired = 14,
    RecipientNotAllowed = 15,
    TooManyAllowedRecipients = 16,
    InvalidBatch = 17,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdated {
    #[topic]
    pub owner: Address,
    pub max_single: i128,
    pub daily_limit: i128,
    pub hold_threshold: i128,
    pub hold_duration_secs: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianUpdated {
    #[topic]
    pub owner: Address,
    pub guardian: Option<Address>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountFrozenEvent {
    #[topic]
    pub owner: Address,
    pub caller: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountUnfrozenEvent {
    #[topic]
    pub owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SendExecuted {
    #[topic]
    pub owner: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SendHeld {
    #[topic]
    pub owner: Address,
    #[topic]
    pub to: Address,
    pub hold_id: u64,
    pub amount: i128,
    pub release_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HoldReleased {
    #[topic]
    pub owner: Address,
    #[topic]
    pub to: Address,
    pub hold_id: u64,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HoldCancelled {
    #[topic]
    pub owner: Address,
    pub hold_id: u64,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractPausedEvent {
    #[topic]
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractUnpausedEvent {
    #[topic]
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractUpgradedEvent {
    #[topic]
    pub admin: Address,
    pub new_wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    #[topic]
    pub current_admin: Address,
    #[topic]
    pub pending_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferred {
    #[topic]
    pub old_admin: Address,
    #[topic]
    pub new_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegateAuthorized {
    #[topic]
    pub owner: Address,
    #[topic]
    pub delegate: Address,
    pub max_single: i128,
    pub daily_limit: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegateRevoked {
    #[topic]
    pub owner: Address,
    #[topic]
    pub delegate: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegatedSendExecuted {
    #[topic]
    pub owner: Address,
    #[topic]
    pub delegate: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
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
    env.storage().persistent().set(key, val);
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_LIFETIME_THRESHOLD, PERSISTENT_BUMP_AMOUNT);
}

fn default_policy() -> SpendPolicy {
    SpendPolicy {
        max_single: 0,
        daily_limit: 0,
        hold_threshold: 0,
        hold_duration_secs: DAILY_WINDOW_SECS,
        guardian: None,
    }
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

#[contract]
pub struct TellaPolicyContract;

#[contractimpl]
impl TellaPolicyContract {
    /// Atomic constructor (CAP-0058). Pins the admin and USDC SAC token address once at deploy.
    pub fn __constructor(env: Env, admin: Address, token: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::NextHoldId, &1u64);
        env.storage().instance().set(&DataKey::Paused, &false);
        bump_instance(&env);
    }

    /// Emergency circuit breaker — halts `send_or_hold` and `release_hold`.
    /// Storage-loaded admin auth required; `cancel_hold` remains enabled for safe exit.
    pub fn pause(env: Env) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();

        env.storage().instance().set(&DataKey::Paused, &true);
        bump_instance(&env);

        ContractPausedEvent { admin }.publish(&env);
        Ok(())
    }

    /// Resumes normal contract operation. Strictly admin-authorized.
    pub fn unpause(env: Env) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();

        env.storage().instance().set(&DataKey::Paused, &false);
        bump_instance(&env);

        ContractUnpausedEvent { admin }.publish(&env);
        Ok(())
    }

    /// Gated contract WASM upgrade (SEP-49 pattern). Strictly admin-authorized.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();

        bump_instance(&env);
        env.deployer()
            .update_current_contract(soroban_sdk::ContractExecutable::Wasm(
                new_wasm_hash.clone(),
            ));

        ContractUpgradedEvent {
            admin,
            new_wasm_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Step 1 of two-step admin transfer: current admin proposes `new_admin`.
    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        let current_admin = read_admin(&env)?;
        current_admin.require_auth();

        env.storage()
            .instance()
            .set(&DataKey::PendingAdmin, &new_admin);
        bump_instance(&env);

        AdminProposed {
            current_admin,
            pending_admin: new_admin,
        }
        .publish(&env);
        Ok(())
    }

    /// Step 2 of two-step admin transfer: pending admin accepts and becomes `Admin`.
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        let old_admin = read_admin(&env)?;
        let pending_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .ok_or(Error::Unauthorized)?;
        pending_admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &pending_admin);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        bump_instance(&env);

        AdminTransferred {
            old_admin,
            new_admin: pending_admin,
        }
        .publish(&env);
        Ok(())
    }

    pub fn get_pending_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PendingAdmin)
    }

    /// Configures per-owner spend caps, large-send hold threshold, and optional freeze guardian.
    pub fn set_policy(
        env: Env,
        owner: Address,
        max_single: i128,
        daily_limit: i128,
        hold_threshold: i128,
        hold_duration_secs: u64,
        guardian: Option<Address>,
    ) -> Result<(), Error> {
        owner.require_auth();

        if max_single < 0
            || daily_limit < 0
            || hold_threshold < 0
            || hold_duration_secs > MAX_HOLD_DURATION_SECS
        {
            return Err(Error::InvalidPolicy);
        }
        if hold_threshold > 0 && hold_duration_secs == 0 {
            return Err(Error::InvalidPolicy);
        }

        let policy = SpendPolicy {
            max_single,
            daily_limit,
            hold_threshold,
            hold_duration_secs,
            guardian,
        };

        set_persistent(&env, &DataKey::Policy(owner.clone()), &policy);
        bump_instance(&env);

        PolicyUpdated {
            owner,
            max_single,
            daily_limit,
            hold_threshold,
            hold_duration_secs,
        }
        .publish(&env);

        Ok(())
    }

    /// Rotates or clears `owner`'s panic-freeze guardian without rewriting existing spend caps.
    pub fn set_guardian(
        env: Env,
        owner: Address,
        guardian: Option<Address>,
    ) -> Result<(), Error> {
        owner.require_auth();

        let mut policy: SpendPolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Policy(owner.clone()))
            .unwrap_or_else(default_policy);
        policy.guardian = guardian.clone();

        set_persistent(&env, &DataKey::Policy(owner.clone()), &policy);
        bump_instance(&env);

        GuardianUpdated { owner, guardian }.publish(&env);
        Ok(())
    }

    /// Freezes outbound transfers and pending hold releases for `owner`.
    /// Callable by `owner` OR `owner`'s registered panic-freeze `guardian`.
    pub fn freeze(env: Env, owner: Address, caller: Address) -> Result<(), Error> {
        caller.require_auth();

        if caller != owner {
            let policy: SpendPolicy = env
                .storage()
                .persistent()
                .get(&DataKey::Policy(owner.clone()))
                .unwrap_or_else(default_policy);
            match policy.guardian {
                Some(ref g) if *g == caller => {}
                _ => return Err(Error::Unauthorized),
            }
        }

        set_persistent(&env, &DataKey::Frozen(owner.clone()), &true);
        bump_instance(&env);

        AccountFrozenEvent { owner, caller }.publish(&env);
        Ok(())
    }

    /// Lifts a freeze on `owner`. Strictly owner-only — a guardian can never unfreeze.
    pub fn unfreeze(env: Env, owner: Address) -> Result<(), Error> {
        owner.require_auth();

        set_persistent(&env, &DataKey::Frozen(owner.clone()), &false);
        bump_instance(&env);

        AccountUnfrozenEvent { owner }.publish(&env);
        Ok(())
    }

    /// Executes a policy-checked USDC transfer, or escrows it in a timelocked hold when
    /// `amount >= policy.hold_threshold`.
    pub fn send_or_hold(
        env: Env,
        owner: Address,
        to: Address,
        amount: i128,
    ) -> Result<SendResult, Error> {
        // Outer-layer auth is mandatory before consuming `owner`'s authority in `token.transfer`.
        owner.require_auth();
        require_not_paused(&env)?;

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }

        let token_id = read_token(&env)?;
        let policy = Self::get_policy(env.clone(), owner.clone());

        if policy.max_single > 0 && amount > policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }

        let now = env.ledger().timestamp();
        let spend_key = DataKey::DailySpend(owner.clone());
        let mut window: DailySpendWindow = env
            .storage()
            .persistent()
            .get(&spend_key)
            .unwrap_or(DailySpendWindow {
                window_start: now,
                spent: 0,
            });

        if now.saturating_sub(window.window_start) >= DAILY_WINDOW_SECS {
            window.window_start = now;
            window.spent = 0;
        }

        let next_spent = window.spent.checked_add(amount).ok_or(Error::Overflow)?;
        if policy.daily_limit > 0 && next_spent > policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }

        window.spent = next_spent;
        set_persistent(&env, &spend_key, &window);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);

        if policy.hold_threshold > 0 && amount >= policy.hold_threshold {
            let hold_id: u64 = env
                .storage()
                .instance()
                .get(&DataKey::NextHoldId)
                .unwrap_or(1u64);
            let next_id = hold_id.checked_add(1).ok_or(Error::Overflow)?;
            env.storage().instance().set(&DataKey::NextHoldId, &next_id);

            let release_at = now
                .checked_add(policy.hold_duration_secs)
                .ok_or(Error::Overflow)?;

            let hold = HeldTransfer {
                id: hold_id,
                owner: owner.clone(),
                to: to.clone(),
                amount,
                created_at: now,
                release_at,
                status: HoldStatus::Holding,
            };

            // Effects before external interaction.
            set_persistent(&env, &DataKey::Hold(hold_id), &hold);
            let contract_address = env.current_contract_address();
            token_client.transfer(&owner, &contract_address, &amount);

            SendHeld {
                owner,
                to,
                hold_id,
                amount,
                release_at,
            }
            .publish(&env);

            return Ok(SendResult::Held(hold_id));
        }

        token_client.transfer(&owner, &to, &amount);

        SendExecuted { owner, to, amount }.publish(&env);
        Ok(SendResult::Executed)
    }

    /// Bounded multi-recipient batch USDC transfer (max 10 recipients) enforcing
    /// outer-layer `owner.require_auth()`, freeze state, per-transfer cap, and
    /// atomic rolling 24h daily cap.
    pub fn batch_send(
        env: Env,
        owner: Address,
        items: Vec<BatchTransferItem>,
    ) -> Result<i128, Error> {
        owner.require_auth();
        require_not_paused(&env)?;

        if items.is_empty() || items.len() > MAX_BATCH_RECIPIENTS {
            return Err(Error::InvalidBatch);
        }
        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }

        let token_id = read_token(&env)?;
        let policy = Self::get_policy(env.clone(), owner.clone());

        let mut total: i128 = 0;
        for item in items.iter() {
            if item.amount <= 0 {
                return Err(Error::InvalidAmount);
            }
            if policy.max_single > 0 && item.amount > policy.max_single {
                return Err(Error::ExceedsSingleLimit);
            }
            total = total.checked_add(item.amount).ok_or(Error::Overflow)?;
        }

        let now = env.ledger().timestamp();
        let spend_key = DataKey::DailySpend(owner.clone());
        let mut window: DailySpendWindow = env
            .storage()
            .persistent()
            .get(&spend_key)
            .unwrap_or(DailySpendWindow {
                window_start: now,
                spent: 0,
            });
        if now.saturating_sub(window.window_start) >= DAILY_WINDOW_SECS {
            window.window_start = now;
            window.spent = 0;
        }
        let next_spent = window.spent.checked_add(total).ok_or(Error::Overflow)?;
        if policy.daily_limit > 0 && next_spent > policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }

        // Effects before external interactions.
        window.spent = next_spent;
        set_persistent(&env, &spend_key, &window);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        for item in items.iter() {
            token_client.transfer(&owner, &item.to, &item.amount);
            SendExecuted {
                owner: owner.clone(),
                to: item.to,
                amount: item.amount,
            }
            .publish(&env);
        }

        Ok(total)
    }

    /// Read-only dry-run simulator predicting whether `amount` would execute
    /// immediately, trigger a timelocked hold, or be rejected by policy/freeze.
    pub fn simulate_send(env: Env, owner: Address, amount: i128) -> Result<SendResult, Error> {
        require_not_paused(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }
        let policy = Self::get_policy(env.clone(), owner.clone());
        if policy.max_single > 0 && amount > policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }
        let now = env.ledger().timestamp();
        let window = Self::get_daily_spend(env.clone(), owner);
        let current_spent = if now.saturating_sub(window.window_start) >= DAILY_WINDOW_SECS {
            0
        } else {
            window.spent
        };
        let next_spent = current_spent.checked_add(amount).ok_or(Error::Overflow)?;
        if policy.daily_limit > 0 && next_spent > policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }
        if policy.hold_threshold > 0 && amount >= policy.hold_threshold {
            return Ok(SendResult::Held(0));
        }
        Ok(SendResult::Executed)
    }

    /// Permissionlessly releases an escrowed hold once `release_at` has elapsed,
    /// unless the contract is paused or the owner's account is currently frozen.
    pub fn release_hold(env: Env, hold_id: u64) -> Result<(), Error> {
        require_not_paused(&env)?;

        let hold_key = DataKey::Hold(hold_id);
        let mut hold: HeldTransfer = env
            .storage()
            .persistent()
            .get(&hold_key)
            .ok_or(Error::HoldNotFound)?;

        if hold.status != HoldStatus::Holding {
            return Err(Error::HoldNotActive);
        }
        if Self::is_frozen(env.clone(), hold.owner.clone()) {
            return Err(Error::AccountFrozen);
        }
        if env.ledger().timestamp() < hold.release_at {
            return Err(Error::HoldStillLocked);
        }

        let token_id = read_token(&env)?;

        // Mark released before external token transfer.
        hold.status = HoldStatus::Released;
        set_persistent(&env, &hold_key, &hold);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        let contract_address = env.current_contract_address();
        token_client.transfer(&contract_address, &hold.to, &hold.amount);

        HoldReleased {
            owner: hold.owner,
            to: hold.to,
            hold_id,
            amount: hold.amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Cancels an active escrowed hold and refunds the USDC back to `owner`.
    /// Intentionally permitted even while frozen or paused so owners can always
    /// reclaim escrowed funds safely.
    pub fn cancel_hold(env: Env, owner: Address, hold_id: u64) -> Result<(), Error> {
        owner.require_auth();

        let hold_key = DataKey::Hold(hold_id);
        let mut hold: HeldTransfer = env
            .storage()
            .persistent()
            .get(&hold_key)
            .ok_or(Error::HoldNotFound)?;

        if hold.owner != owner {
            return Err(Error::Unauthorized);
        }
        if hold.status != HoldStatus::Holding {
            return Err(Error::HoldNotActive);
        }

        let token_id = read_token(&env)?;

        // Mark cancelled before refunding.
        hold.status = HoldStatus::Cancelled;
        set_persistent(&env, &hold_key, &hold);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        let contract_address = env.current_contract_address();
        token_client.transfer(&contract_address, &owner, &hold.amount);

        HoldCancelled {
            owner,
            hold_id,
            amount: hold.amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Authorizes a bounded delegated signer (e.g. an AI agent or recurring bot)
    /// to execute capped USDC transfers on `owner`'s behalf via SAC allowance.
    pub fn authorize_delegate(
        env: Env,
        owner: Address,
        delegate: Address,
        max_single: i128,
        daily_limit: i128,
        expires_at: u64,
        allowed_recipients: Vec<Address>,
    ) -> Result<(), Error> {
        owner.require_auth();

        if max_single < 0 || daily_limit < 0 {
            return Err(Error::InvalidPolicy);
        }
        if allowed_recipients.len() > MAX_ALLOWED_RECIPIENTS {
            return Err(Error::TooManyAllowedRecipients);
        }
        if expires_at > 0 && expires_at <= env.ledger().timestamp() {
            return Err(Error::InvalidPolicy);
        }

        let policy = DelegatePolicy {
            max_single,
            daily_limit,
            expires_at,
            allowed_recipients,
        };

        set_persistent(
            &env,
            &DataKey::Delegate(owner.clone(), delegate.clone()),
            &policy,
        );
        bump_instance(&env);

        DelegateAuthorized {
            owner,
            delegate,
            max_single,
            daily_limit,
            expires_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Revokes a delegated signer immediately. Strictly owner-authorized.
    pub fn revoke_delegate(env: Env, owner: Address, delegate: Address) -> Result<(), Error> {
        owner.require_auth();

        env.storage()
            .persistent()
            .remove(&DataKey::Delegate(owner.clone(), delegate.clone()));
        bump_instance(&env);

        DelegateRevoked { owner, delegate }.publish(&env);
        Ok(())
    }

    /// Executes a policy-checked USDC transfer signed by an authorized `delegate`
    /// using the owner's SAC token allowance granted to this contract.
    ///
    /// Enforces:
    /// - Outer-layer `delegate.require_auth()`
    /// - Contract not paused & `owner` not panic-frozen
    /// - Active non-expired `DelegatePolicy` & recipient allowlist
    /// - Both delegate caps AND owner global `SpendPolicy` caps
    pub fn delegated_send(
        env: Env,
        owner: Address,
        delegate: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), Error> {
        delegate.require_auth();
        require_not_paused(&env)?;

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }

        let delegate_policy: DelegatePolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Delegate(owner.clone(), delegate.clone()))
            .ok_or(Error::DelegateNotAuthorized)?;

        let now = env.ledger().timestamp();
        if delegate_policy.expires_at > 0 && now >= delegate_policy.expires_at {
            return Err(Error::DelegateExpired);
        }

        if !delegate_policy.allowed_recipients.is_empty()
            && !delegate_policy.allowed_recipients.contains(&to)
        {
            return Err(Error::RecipientNotAllowed);
        }

        let owner_policy = Self::get_policy(env.clone(), owner.clone());
        if delegate_policy.max_single > 0 && amount > delegate_policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }
        if owner_policy.max_single > 0 && amount > owner_policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }

        // Check and update delegate rolling 24h spend window.
        let del_spend_key = DataKey::DelegateDailySpend(owner.clone(), delegate.clone());
        let mut del_window: DailySpendWindow = env
            .storage()
            .persistent()
            .get(&del_spend_key)
            .unwrap_or(DailySpendWindow {
                window_start: now,
                spent: 0,
            });
        if now.saturating_sub(del_window.window_start) >= DAILY_WINDOW_SECS {
            del_window.window_start = now;
            del_window.spent = 0;
        }
        let next_del_spent = del_window.spent.checked_add(amount).ok_or(Error::Overflow)?;
        if delegate_policy.daily_limit > 0 && next_del_spent > delegate_policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }

        // Check and update owner global rolling 24h spend window.
        let owner_spend_key = DataKey::DailySpend(owner.clone());
        let mut owner_window: DailySpendWindow = env
            .storage()
            .persistent()
            .get(&owner_spend_key)
            .unwrap_or(DailySpendWindow {
                window_start: now,
                spent: 0,
            });
        if now.saturating_sub(owner_window.window_start) >= DAILY_WINDOW_SECS {
            owner_window.window_start = now;
            owner_window.spent = 0;
        }
        let next_owner_spent = owner_window
            .spent
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        if owner_policy.daily_limit > 0 && next_owner_spent > owner_policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }

        // Effects before external SAC transfer_from.
        del_window.spent = next_del_spent;
        owner_window.spent = next_owner_spent;
        set_persistent(&env, &del_spend_key, &del_window);
        set_persistent(&env, &owner_spend_key, &owner_window);
        bump_instance(&env);

        let token_id = read_token(&env)?;
        let token_client = token::Client::new(&env, &token_id);
        let contract_address = env.current_contract_address();
        token_client.transfer_from(&contract_address, &owner, &to, &amount);

        DelegatedSendExecuted {
            owner,
            delegate,
            to,
            amount,
        }
        .publish(&env);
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

    pub fn get_policy(env: Env, owner: Address) -> SpendPolicy {
        env.storage()
            .persistent()
            .get(&DataKey::Policy(owner))
            .unwrap_or_else(default_policy)
    }

    pub fn get_daily_spend(env: Env, owner: Address) -> DailySpendWindow {
        env.storage()
            .persistent()
            .get(&DataKey::DailySpend(owner))
            .unwrap_or(DailySpendWindow {
                window_start: 0,
                spent: 0,
            })
    }

    pub fn is_frozen(env: Env, owner: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Frozen(owner))
            .unwrap_or(false)
    }

    pub fn get_hold(env: Env, hold_id: u64) -> Result<HeldTransfer, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Hold(hold_id))
            .ok_or(Error::HoldNotFound)
    }

    pub fn get_delegate_policy(
        env: Env,
        owner: Address,
        delegate: Address,
    ) -> Option<DelegatePolicy> {
        env.storage()
            .persistent()
            .get(&DataKey::Delegate(owner, delegate))
    }

    pub fn get_delegate_daily_spend(
        env: Env,
        owner: Address,
        delegate: Address,
    ) -> DailySpendWindow {
        env.storage()
            .persistent()
            .get(&DataKey::DelegateDailySpend(owner, delegate))
            .unwrap_or(DailySpendWindow {
                window_start: 0,
                spent: 0,
            })
    }

    /// Returns the total number of timelocked holds issued by this contract.
    pub fn get_hold_count(env: Env) -> u64 {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextHoldId)
            .unwrap_or(1u64);
        next_id.saturating_sub(1)
    }

    /// Returns the contract protocol version (Protocol 30 v1 = 30).
    pub fn get_version(_env: Env) -> u32 {
        30
    }
}

mod test;
