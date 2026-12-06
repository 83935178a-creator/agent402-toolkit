//! Attacker-view scenarios (196 ③): wrong signer, another deal's vault, nonce reuse, double settle/claim, another mint, extend.
//! Build first: cargo-build-sbf --features test-mints, then BOND_V2_SO=<path to agent402_bond_v2.so>.
#![allow(dead_code, unused_imports)]

use agent402_bond_v2_core::{DAY, HOUR};
use litesvm::LiteSVM;
use litesvm_token::{get_spl_account, spl_token::state::Account as TokenAcc, CreateAccount, CreateAssociatedTokenAccount, CreateMint, MintTo, TOKEN_ID};
use solana_address::Address;
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

const PROGRAM: Address = Address::from_str_const("5TotaQm4RbhRfhZzwFwnfoRLMWJ4jn3dpA9gRVsgd5bx");
const SYSTEM: Address = Address::from_str_const("11111111111111111111111111111111");
const T0: i64 = 1_800_000_000;
const U: u64 = 1_000_000;

const D_INIT_CONFIG: [u8; 8] = [23, 235, 115, 232, 168, 96, 1, 231];
const D_INIT_COUNTER: [u8; 8] = [247, 168, 146, 45, 125, 26, 142, 80];
const D_SET_PAUSED: [u8; 8] = [91, 60, 125, 192, 176, 225, 166, 218];
const D_OPEN: [u8; 8] = [228, 220, 155, 71, 199, 189, 60, 45];
const D_MARK_DELIVERED: [u8; 8] = [240, 118, 188, 142, 64, 85, 107, 18];
const D_ACCEPT: [u8; 8] = [65, 150, 70, 216, 133, 6, 107, 4];
const D_SETTLE: [u8; 8] = [175, 42, 185, 87, 144, 131, 102, 212];
const D_CANCEL: [u8; 8] = [232, 219, 223, 41, 219, 236, 220, 190];
const D_SETTLE_AGREED: [u8; 8] = [231, 63, 88, 124, 88, 192, 159, 78];
const D_SELLER_RELEASE: [u8; 8] = [76, 135, 77, 213, 145, 225, 24, 194];
const D_DECIDE: [u8; 8] = [123, 125, 184, 125, 249, 43, 113, 15];
const D_SET_PAYOUT: [u8; 8] = [55, 43, 132, 51, 227, 169, 242, 195];
const D_CLAIM_SELLER: [u8; 8] = [238, 218, 144, 171, 49, 203, 29, 50];
const D_CLAIM_BUYER: [u8; 8] = [13, 61, 90, 109, 208, 223, 195, 211];

// Deal account offsets (8-byte discriminator, then fields in order)
const OFF_STATE: usize = 331;
const OFF_OUTCOME: usize = 332;

fn admin() -> Keypair { Keypair::new_from_array([7u8; 32]) }
fn config_pda() -> Address { Address::find_program_address(&[b"config"], &PROGRAM).0 }

struct Env {
    svm: LiteSVM,
    payer: Keypair,
    seller: Keypair,
    buyer: Keypair,
    arbiter: Keypair,
    mint: Address,
    seller_ata: Address,
    buyer_ata: Address,
    counter: Address,
}

#[derive(Clone, Copy)]
struct Args { price: u64, bond: u64, deposit: u64, deliver_by: i64, grace: i64, review: i64, bps: u16, arbiter: Option<Address>, arb_window: i64 }
fn args() -> Args {
    Args { price: 30 * U, bond: 3 * U, deposit: 5 * U, deliver_by: T0 + DAY, grace: DAY, review: DAY, bps: 0, arbiter: None, arb_window: 0 }
}

fn set_time(svm: &mut LiteSVM, t: i64) {
    let mut c: Clock = svm.get_sysvar();
    c.unix_timestamp = t;
    svm.set_sysvar(&c);
    svm.expire_blockhash();
}
fn send(svm: &mut LiteSVM, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> Result<(), String> {
    let mut all: Vec<&Keypair> = vec![payer];
    all.extend_from_slice(signers);
    let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), &all, svm.latest_blockhash());
    let r = svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?} {:?}", e.err, e.meta.logs.iter().rev().take(8).collect::<Vec<_>>()));
    svm.expire_blockhash();
    r
}

fn setup() -> Env {
    let mut svm = LiteSVM::new();
    svm.add_program_from_file(PROGRAM, std::env::var("BOND_V2_SO").expect("set BOND_V2_SO")).unwrap();
    set_time(&mut svm, T0);
    let (payer, seller, buyer, arbiter) = (Keypair::new(), Keypair::new(), Keypair::new(), Keypair::new());
    for k in [&payer, &seller, &buyer, &arbiter, &admin()] {
        svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
    }
    let mint = CreateMint::new(&mut svm, &payer).decimals(6).send().unwrap();
    let seller_ata = CreateAssociatedTokenAccount::new(&mut svm, &payer, &mint).owner(&seller.pubkey()).send().unwrap();
    let buyer_ata = CreateAssociatedTokenAccount::new(&mut svm, &payer, &mint).owner(&buyer.pubkey()).send().unwrap();
    MintTo::new(&mut svm, &payer, &mint, &seller_ata, 1_000 * U).send().unwrap();
    MintTo::new(&mut svm, &payer, &mint, &buyer_ata, 1_000 * U).send().unwrap();
    let counter = Address::find_program_address(&[b"counter", mint.as_ref()], &PROGRAM).0;
    let p = payer.insecure_clone();
    send(&mut svm, &[Instruction { program_id: PROGRAM, accounts: vec![
        AccountMeta::new(payer.pubkey(), true), AccountMeta::new(config_pda(), false), AccountMeta::new_readonly(SYSTEM, false),
    ], data: D_INIT_CONFIG.to_vec() }], &p, &[]).unwrap();
    send(&mut svm, &[Instruction { program_id: PROGRAM, accounts: vec![
        AccountMeta::new(payer.pubkey(), true), AccountMeta::new_readonly(mint, false), AccountMeta::new(counter, false), AccountMeta::new_readonly(SYSTEM, false),
    ], data: D_INIT_COUNTER.to_vec() }], &p, &[]).unwrap();
    Env { svm, payer, seller, buyer, arbiter, mint, seller_ata, buyer_ata, counter }
}

fn pdas(e: &Env, nonce: u64) -> (Address, Address) {
    let deal = Address::find_program_address(&[b"deal", e.seller.pubkey().as_ref(), e.buyer.pubkey().as_ref(), &nonce.to_le_bytes()], &PROGRAM).0;
    (deal, Address::find_program_address(&[b"vault", deal.as_ref()], &PROGRAM).0)
}
fn bal(e: &Env, a: &Address) -> u64 { get_spl_account::<TokenAcc>(&e.svm, a).map(|x| x.amount).unwrap_or(0) }
fn counter_u64(e: &Env, off: usize) -> u64 { let a = e.svm.get_account(&e.counter).unwrap(); u64::from_le_bytes(a.data[off..off + 8].try_into().unwrap()) }
fn total_locked(e: &Env) -> u64 { counter_u64(e, 41) }
fn deal_byte(e: &Env, deal: &Address, off: usize) -> Option<u8> { e.svm.get_account(deal).filter(|a| a.lamports > 0 && !a.data.is_empty()).map(|a| a.data[off]) }

fn open_with(e: &mut Env, nonce: u64, a: Args, seller_payout: Address, buyer_payout: Address) -> Result<(Address, Address), String> {
    let (deal, vault) = pdas(e, nonce);
    let mut data = D_OPEN.to_vec();
    data.extend(nonce.to_le_bytes());
    for v in [a.price, a.bond, a.deposit] { data.extend(v.to_le_bytes()); }
    for v in [a.deliver_by, a.grace, a.review] { data.extend(v.to_le_bytes()); }
    data.extend(a.bps.to_le_bytes());
    data.extend(a.arbiter.unwrap_or_default().as_ref());
    data.extend(a.arb_window.to_le_bytes());
    data.extend([9u8; 32]); // job_hash
    let ix = Instruction { program_id: PROGRAM, accounts: vec![
        AccountMeta::new(e.seller.pubkey(), true), AccountMeta::new_readonly(e.buyer.pubkey(), true), AccountMeta::new_readonly(e.mint, false),
        AccountMeta::new(e.seller_ata, false), AccountMeta::new(e.buyer_ata, false),
        AccountMeta::new_readonly(seller_payout, false), AccountMeta::new_readonly(buyer_payout, false),
        AccountMeta::new(deal, false), AccountMeta::new(vault, false), AccountMeta::new(e.counter, false), AccountMeta::new_readonly(config_pda(), false),
        AccountMeta::new_readonly(TOKEN_ID, false), AccountMeta::new_readonly(SYSTEM, false),
    ], data };
    let (s, b) = (e.seller.insecure_clone(), e.buyer.insecure_clone());
    send(&mut e.svm, &[ix], &s, &[&b])?;
    Ok((deal, vault))
}
fn open(e: &mut Env, nonce: u64, a: Args) -> Result<(Address, Address), String> {
    let (sp, bp) = (e.seller_ata, e.buyer_ata);
    open_with(e, nonce, a, sp, bp)
}
fn mark(e: &mut Env, deal: Address) -> Result<(), String> {
    let mut data = D_MARK_DELIVERED.to_vec();
    data.extend([5u8; 32]);
    let ix = Instruction { program_id: PROGRAM, accounts: vec![AccountMeta::new_readonly(e.seller.pubkey(), true), AccountMeta::new(deal, false)], data };
    let (p, s) = (e.payer.insecure_clone(), e.seller.insecure_clone());
    send(&mut e.svm, &[ix], &p, &[&s])
}
fn accept_ix(e: &Env, deal: Address, vault: Address, seller_payout: Address) -> Instruction {
    Instruction { program_id: PROGRAM, accounts: vec![
        AccountMeta::new_readonly(e.buyer.pubkey(), true), AccountMeta::new(deal, false), AccountMeta::new_readonly(e.mint, false),
        AccountMeta::new(e.buyer_ata, false), AccountMeta::new(seller_payout, false), AccountMeta::new_readonly(vault, false),
        AccountMeta::new(e.counter, false), AccountMeta::new_readonly(TOKEN_ID, false),
    ], data: D_ACCEPT.to_vec() }
}
fn accept(e: &mut Env, deal: Address, vault: Address) -> Result<(), String> {
    let ix = accept_ix(e, deal, vault, e.seller_ata);
    let (p, b) = (e.payer.insecure_clone(), e.buyer.insecure_clone());
    send(&mut e.svm, &[ix], &p, &[&b])
}
fn decide_accounts(e: &Env, deal: Address, vault: Address, signers: &[Address]) -> Vec<AccountMeta> {
    let mut v: Vec<AccountMeta> = signers.iter().map(|s| AccountMeta::new_readonly(*s, true)).collect();
    v.extend([AccountMeta::new(deal, false), AccountMeta::new_readonly(vault, false), AccountMeta::new(e.counter, false)]);
    v
}
fn settle(e: &mut Env, deal: Address, vault: Address) -> Result<(), String> {
    let ix = Instruction { program_id: PROGRAM, accounts: decide_accounts(e, deal, vault, &[]), data: D_SETTLE.to_vec() };
    let p = e.payer.insecure_clone();
    send(&mut e.svm, &[ix], &p, &[])
}
fn claim_ix(e: &Env, deal: Address, vault: Address, to: Address, buyer_side: bool) -> Instruction {
    Instruction { program_id: PROGRAM, accounts: vec![
        AccountMeta::new(e.seller.pubkey(), false), AccountMeta::new(deal, false), AccountMeta::new_readonly(e.mint, false),
        AccountMeta::new(vault, false), AccountMeta::new(to, false), AccountMeta::new_readonly(TOKEN_ID, false),
    ], data: if buyer_side { D_CLAIM_BUYER.to_vec() } else { D_CLAIM_SELLER.to_vec() } }
}
fn claim_both(e: &mut Env, deal: Address, vault: Address, buyer_first: bool) -> Result<(), String> {
    // Separate transactions: the first claim may already close the deal (nothing owed to the other side).
    let p = e.payer.insecure_clone();
    for buyer in if buyer_first { [true, false] } else { [false, true] } {
        if e.svm.get_account(&deal).map_or(true, |a| a.lamports == 0) { break; }
        let to = if buyer { e.buyer_ata } else { e.seller_ata };
        let ix = claim_ix(e, deal, vault, to, buyer);
        send(&mut e.svm, &[ix], &p, &[])?;
    }
    Ok(())
}



const SETTLED: u8 = 3;
const O_UNCONFIRMED: u8 = 1;
const O_SELLER_DEFAULT: u8 = 2;

fn closed(e: &Env, deal: &Address) -> bool { e.svm.get_account(deal).map_or(true, |a| a.lamports == 0) }
fn after_review(a: &Args) -> i64 { T0.max(a.deliver_by) + a.review + 1 }

#[test]
fn only_the_seller_marks_and_only_the_buyer_accepts() {
    let mut e = setup();
    let a = args();
    let (deal, vault) = open(&mut e, 1, a).unwrap();
    let p = e.payer.insecure_clone();
    let stranger = Keypair::new();
    // mark signed by someone else in the seller slot (a stranger, then the buyer)
    for who in [stranger.insecure_clone(), e.buyer.insecure_clone()] {
        let mut data = D_MARK_DELIVERED.to_vec();
        data.extend([5u8; 32]);
        let ix = Instruction { program_id: PROGRAM, accounts: vec![AccountMeta::new_readonly(who.pubkey(), true), AccountMeta::new(deal, false)], data };
        assert!(send(&mut e.svm, &[ix], &p, &[&who]).is_err(), "mark by a non-seller");
    }
    mark(&mut e, deal).unwrap();
    // accept signed by someone else in the buyer slot (a stranger with his own funded account, then the seller)
    let stranger_ata = CreateAssociatedTokenAccount::new(&mut e.svm, &p, &e.mint).owner(&stranger.pubkey()).send().unwrap();
    MintTo::new(&mut e.svm, &p, &e.mint, &stranger_ata, 100 * U).send().unwrap();
    for (who, from) in [(stranger.insecure_clone(), stranger_ata), (e.seller.insecure_clone(), e.seller_ata)] {
        let ix = Instruction { program_id: PROGRAM, accounts: vec![
            AccountMeta::new_readonly(who.pubkey(), true), AccountMeta::new(deal, false), AccountMeta::new_readonly(e.mint, false),
            AccountMeta::new(from, false), AccountMeta::new(e.seller_ata, false), AccountMeta::new_readonly(vault, false),
            AccountMeta::new(e.counter, false), AccountMeta::new_readonly(TOKEN_ID, false),
        ], data: D_ACCEPT.to_vec() };
        assert!(send(&mut e.svm, &[ix], &p, &[&who]).is_err(), "accept by a non-buyer");
    }
    assert_eq!(bal(&e, &stranger_ata), 100 * U, "stranger funds untouched");
    // the real buyer still can
    accept(&mut e, deal, vault).unwrap();
    assert_eq!(deal_byte(&e, &deal, OFF_OUTCOME), Some(0));
}

#[test]
fn a_vault_from_another_deal_is_refused_everywhere() {
    let mut e = setup();
    let a = args();
    let (d1, v1) = open(&mut e, 1, a).unwrap();
    let (d2, v2) = open(&mut e, 2, a).unwrap();
    mark(&mut e, d1).unwrap();
    mark(&mut e, d2).unwrap();
    let p = e.payer.insecure_clone();
    let (v1b, v2b) = (bal(&e, &v1), bal(&e, &v2));
    // accept deal 1 while pointing at deal 2's vault
    let ix = accept_ix(&e, d1, v2, e.seller_ata);
    let b = e.buyer.insecure_clone();
    assert!(send(&mut e.svm, &[ix], &p, &[&b]).is_err(), "accept with another deal's vault");
    // after the review window: settle and claim with the wrong vault
    set_time(&mut e.svm, after_review(&a));
    assert!(settle(&mut e, d1, v2).is_err(), "settle with another deal's vault");
    settle(&mut e, d1, v1).unwrap();
    for buyer_side in [true, false] {
        let to = if buyer_side { e.buyer_ata } else { e.seller_ata };
        let ix = claim_ix(&e, d1, v2, to, buyer_side);
        assert!(send(&mut e.svm, &[ix], &p, &[]).is_err(), "claim from another deal's vault");
    }
    assert_eq!(bal(&e, &v2), v2b, "deal 2 vault untouched");
    assert_eq!(bal(&e, &v1), v1b, "deal 1 vault untouched until its own claims");
    claim_both(&mut e, d1, v1, false).unwrap();
    assert!(closed(&e, &d1));
    assert_eq!(bal(&e, &v2), v2b, "deal 2 vault still untouched");
    settle(&mut e, d2, v2).unwrap();
    claim_both(&mut e, d2, v2, true).unwrap();
    assert!(closed(&e, &d2));
    assert_eq!(total_locked(&e), 0);
}

#[test]
fn the_same_nonce_cannot_open_twice() {
    let mut e = setup();
    let a = args();
    let (s0, b0) = (bal(&e, &e.seller_ata), bal(&e, &e.buyer_ata));
    open(&mut e, 7, a).unwrap();
    let locked = total_locked(&e);
    let (s1, b1) = (bal(&e, &e.seller_ata), bal(&e, &e.buyer_ata));
    assert!(open(&mut e, 7, a).is_err(), "second open with the same seller, buyer and nonce");
    assert_eq!(total_locked(&e), locked, "cap counter unchanged");
    assert_eq!((bal(&e, &e.seller_ata), bal(&e, &e.buyer_ata)), (s1, b1), "no second lock");
    assert_eq!(s0 - s1, a.bond);
    assert_eq!(b0 - b1, a.deposit, "buyer locks only the deposit at open (price is paid on accept)");
}

#[test]
fn settle_once_and_each_side_claims_once() {
    let mut e = setup();
    let a = Args { bps: 2000, ..args() };
    let (deal, vault) = open(&mut e, 1, a).unwrap();
    mark(&mut e, deal).unwrap();
    set_time(&mut e.svm, after_review(&a));
    settle(&mut e, deal, vault).unwrap();
    assert_eq!(deal_byte(&e, &deal, OFF_STATE), Some(SETTLED));
    assert_eq!(deal_byte(&e, &deal, OFF_OUTCOME), Some(O_UNCONFIRMED));
    assert!(settle(&mut e, deal, vault).is_err(), "settle twice");
    let p = e.payer.insecure_clone();
    let s0 = bal(&e, &e.seller_ata);
    let ix = claim_ix(&e, deal, vault, e.seller_ata, false);
    send(&mut e.svm, &[ix], &p, &[]).unwrap();
    let s1 = bal(&e, &e.seller_ata);
    assert_eq!(s1 - s0, a.bond + a.deposit * 2000 / 10_000);
    if !closed(&e, &deal) {
        // A repeated seller claim is accepted as a no-op (amount 0, by design: claims are idempotent); nothing moves.
        let v1 = bal(&e, &vault);
        let ix = claim_ix(&e, deal, vault, e.seller_ata, false);
        let _ = send(&mut e.svm, &[ix], &p, &[]);
        assert_eq!(bal(&e, &e.seller_ata), s1, "second seller claim pays nothing");
        assert_eq!(bal(&e, &vault), v1, "vault unchanged by the second seller claim");
    }
    let b0 = bal(&e, &e.buyer_ata);
    let ix = claim_ix(&e, deal, vault, e.buyer_ata, true);
    send(&mut e.svm, &[ix], &p, &[]).unwrap();
    assert_eq!(bal(&e, &e.buyer_ata) - b0, a.deposit - a.deposit * 2000 / 10_000);
    assert!(closed(&e, &deal), "both sides paid: deal closed");
    let ix = claim_ix(&e, deal, vault, e.buyer_ata, true);
    assert!(send(&mut e.svm, &[ix], &p, &[]).is_err(), "buyer claims after close");
    assert_eq!(total_locked(&e), 0);
}

#[test]
fn a_different_mint_account_is_refused_on_accept_and_claim() {
    let mut e = setup();
    let a = args();
    let p = e.payer.insecure_clone();
    let other_mint = CreateMint::new(&mut e.svm, &p).decimals(6).send().unwrap();
    let (deal, vault) = open(&mut e, 1, a).unwrap();
    mark(&mut e, deal).unwrap();
    let mut ix = accept_ix(&e, deal, vault, e.seller_ata);
    ix.accounts[2] = AccountMeta::new_readonly(other_mint, false);
    let b = e.buyer.insecure_clone();
    assert!(send(&mut e.svm, &[ix], &p, &[&b]).is_err(), "accept with another mint");
    // seller default path: claim with another mint
    set_time(&mut e.svm, T0);
    let (d2, v2) = open(&mut e, 2, a).unwrap();
    set_time(&mut e.svm, a.deliver_by + a.grace + 1);
    settle(&mut e, d2, v2).unwrap();
    assert_eq!(deal_byte(&e, &d2, OFF_OUTCOME), Some(O_SELLER_DEFAULT));
    let mut ix = claim_ix(&e, d2, v2, e.buyer_ata, true);
    ix.accounts[2] = AccountMeta::new_readonly(other_mint, false);
    assert!(send(&mut e.svm, &[ix], &p, &[]).is_err(), "claim with another mint");
    let b0 = bal(&e, &e.buyer_ata);
    claim_both(&mut e, d2, v2, true).unwrap();
    assert_eq!(bal(&e, &e.buyer_ata) - b0, a.deposit + a.bond, "seller default: buyer gets its deposit and the seller bond");
}

const D_EXTEND: [u8; 8] = [228, 127, 0, 1, 227, 154, 54, 168];

fn extend_ix(deal: Address, seller: Address, seller_signs: bool, buyer: Address, buyer_signs: bool, deliver_by: i64, review: i64) -> Instruction {
    let mut data = D_EXTEND.to_vec();
    data.extend(deliver_by.to_le_bytes());
    data.extend(review.to_le_bytes());
    Instruction { program_id: PROGRAM, accounts: vec![
        AccountMeta::new_readonly(seller, seller_signs), AccountMeta::new_readonly(buyer, buyer_signs), AccountMeta::new(deal, false),
    ], data }
}

#[test]
fn extend_needs_both_parties_and_only_lengthens() {
    let mut e = setup();
    let a = args();
    let (deal, vault) = open(&mut e, 1, a).unwrap();
    let p = e.payer.insecure_clone();
    let (s, b) = (e.seller.insecure_clone(), e.buyer.insecure_clone());
    let stranger = Keypair::new();
    let later = a.deliver_by + DAY;
    // one signature is not enough, and a stranger cannot stand in for either party
    let ix = extend_ix(deal, s.pubkey(), true, b.pubkey(), false, later, a.review);
    assert!(send(&mut e.svm, &[ix], &p, &[&s]).is_err(), "seller alone");
    let ix = extend_ix(deal, s.pubkey(), false, b.pubkey(), true, later, a.review);
    assert!(send(&mut e.svm, &[ix], &p, &[&b]).is_err(), "buyer alone");
    let ix = extend_ix(deal, s.pubkey(), true, stranger.pubkey(), true, later, a.review);
    assert!(send(&mut e.svm, &[ix], &p, &[&s, &stranger]).is_err(), "stranger as buyer");
    let ix = extend_ix(deal, stranger.pubkey(), true, b.pubkey(), true, later, a.review);
    assert!(send(&mut e.svm, &[ix], &p, &[&stranger, &b]).is_err(), "stranger as seller");
    // only longer, within the limits
    for (d, r, why) in [
        (a.deliver_by - 1, a.review, "shorter delivery"),
        (a.deliver_by, a.review - 1, "shorter review"),
        (a.deliver_by, a.review, "same terms"),
        (T0 + 30 * DAY + 1, a.review, "delivery beyond 30 days from open"),
        (later, 7 * DAY + 1, "review beyond 7 days"),
    ] {
        let ix = extend_ix(deal, s.pubkey(), true, b.pubkey(), true, d, r);
        assert!(send(&mut e.svm, &[ix], &p, &[&s, &b]).is_err(), "{why}");
    }
    // both sign a longer deadline: the old seller-default moment no longer settles, a late mark is now on time
    let ix = extend_ix(deal, s.pubkey(), true, b.pubkey(), true, later, a.review);
    send(&mut e.svm, &[ix], &p, &[&s, &b]).unwrap();
    set_time(&mut e.svm, a.deliver_by + a.grace + 1);
    assert!(settle(&mut e, deal, vault).is_err(), "old deadline no longer ends the deal");
    mark(&mut e, deal).unwrap();
    // after settlement nothing can be extended
    set_time(&mut e.svm, later + a.grace + a.review + 1);
    settle(&mut e, deal, vault).unwrap();
    assert_eq!(deal_byte(&e, &deal, OFF_OUTCOME), Some(O_UNCONFIRMED));
    let ix = extend_ix(deal, s.pubkey(), true, b.pubkey(), true, later + DAY, a.review);
    assert!(send(&mut e.svm, &[ix], &p, &[&s, &b]).is_err(), "extend after settle");
    claim_both(&mut e, deal, vault, false).unwrap();
    assert!(closed(&e, &deal));
    assert_eq!(total_locked(&e), 0);
}
