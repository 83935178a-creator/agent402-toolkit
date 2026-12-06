//! 194: scenario tests (deadline edges, payout closed by its owner, unconfirmed shares, cap release).
//! Build first: cargo-build-sbf --features test-mints, then BOND_V2_SO=<path to agent402_bond_v2.so>.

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
const O_ACCEPTED: u8 = 0;
const O_UNCONFIRMED: u8 = 1;
const O_SELLER_DEFAULT: u8 = 2;

fn set_payout_ix(e: &Env, who: &Keypair, deal: Address, acc: Address) -> Instruction {
    Instruction { program_id: PROGRAM, accounts: vec![
        AccountMeta::new_readonly(who.pubkey(), true), AccountMeta::new(deal, false), AccountMeta::new_readonly(e.mint, false),
        AccountMeta::new_readonly(acc, false), AccountMeta::new_readonly(TOKEN_ID, false),
    ], data: D_SET_PAYOUT.to_vec() }
}
/// SPL Token CloseAccount (tag 9): an empty token account closed by its owner.
fn close_ix(acc: Address, dest: Address, owner: Address) -> Instruction {
    Instruction { program_id: TOKEN_ID, accounts: vec![AccountMeta::new(acc, false), AccountMeta::new(dest, false), AccountMeta::new_readonly(owner, true)], data: vec![9] }
}

#[test]
fn mark_accept_and_settle_at_exact_deadlines() {
    let mut e = setup();
    let a = args();
    let m = a.deliver_by + a.grace;
    // mark exactly at the mark deadline: allowed; accept exactly at the accept deadline: allowed
    let (d1, v1) = open(&mut e, 1, a).unwrap();
    set_time(&mut e.svm, m);
    mark(&mut e, d1).unwrap();
    let acc_deadline = m.max(a.deliver_by) + a.review;
    set_time(&mut e.svm, acc_deadline);
    accept(&mut e, d1, v1).unwrap();
    assert_eq!(deal_byte(&e, &d1, OFF_OUTCOME), Some(O_ACCEPTED));
    // one second late for each
    set_time(&mut e.svm, T0);
    let (d2, v2) = open(&mut e, 2, a).unwrap();
    set_time(&mut e.svm, m + 1);
    assert!(mark(&mut e, d2).is_err(), "mark one second after the deadline");
    settle(&mut e, d2, v2).unwrap();
    assert_eq!(deal_byte(&e, &d2, OFF_OUTCOME), Some(O_SELLER_DEFAULT));
    set_time(&mut e.svm, T0);
    let (d3, v3) = open(&mut e, 3, a).unwrap();
    mark(&mut e, d3).unwrap();
    let a3 = T0.max(a.deliver_by) + a.review;
    set_time(&mut e.svm, a3);
    assert!(settle(&mut e, d3, v3).is_err(), "settle at the accept deadline is too early");
    set_time(&mut e.svm, a3 + 1);
    assert!(accept(&mut e, d3, v3).is_err(), "accept one second after the deadline");
    settle(&mut e, d3, v3).unwrap();
    assert_eq!(deal_byte(&e, &d3, OFF_STATE), Some(SETTLED));
    assert_eq!(deal_byte(&e, &d3, OFF_OUTCOME), Some(O_UNCONFIRMED));
}

#[test]
fn unconfirmed_pays_the_agreed_share_only() {
    for bps in [0u16, 1000, 2000] {
        let mut e = setup();
        let mut a = args();
        a.bps = bps;
        let (deal, vault) = open(&mut e, 1, a).unwrap();
        mark(&mut e, deal).unwrap();
        let (s0, b0) = (bal(&e, &e.seller_ata), bal(&e, &e.buyer_ata));
        set_time(&mut e.svm, T0.max(a.deliver_by) + a.review + 1);
        settle(&mut e, deal, vault).unwrap();
        claim_both(&mut e, deal, vault, false).unwrap();
        let share = a.deposit * bps as u64 / 10_000;
        assert_eq!(bal(&e, &e.seller_ata) - s0, a.bond + share, "seller: bond + share at {bps} bps");
        assert_eq!(bal(&e, &e.buyer_ata) - b0, a.deposit - share, "buyer: deposit - share at {bps} bps");
        assert_eq!(total_locked(&e), 0, "cap released");
        assert!(e.svm.get_account(&deal).map_or(true, |x| x.lamports == 0), "deal closed");
    }
}

#[test]
fn seller_closing_a_non_ata_payout_blocks_accept_and_the_deal_ends_unconfirmed() {
    // Scan G (known limitation, handled off chain): the program cannot prevent this; the buyer pays no balance.
    let mut e = setup();
    let a = args();
    let p = e.payer.insecure_clone();
    let s = e.seller.insecure_clone();
    let (deal, vault) = open(&mut e, 1, a).unwrap();
    let throwaway = CreateAccount::new(&mut e.svm, &p, &e.mint).owner(&s.pubkey()).send().unwrap();
    let ix = set_payout_ix(&e, &s, deal, throwaway);
    send(&mut e.svm, &[ix], &p, &[&s]).unwrap();
    send(&mut e.svm, &[close_ix(throwaway, s.pubkey(), s.pubkey())], &p, &[&s]).unwrap();
    mark(&mut e, deal).unwrap();
    let b0 = bal(&e, &e.buyer_ata);
    let ix = accept_ix(&e, deal, vault, throwaway);
    let b = e.buyer.insecure_clone();
    assert!(send(&mut e.svm, &[ix], &p, &[&b]).is_err(), "accept fails while the recorded payout is closed");
    assert_eq!(bal(&e, &e.buyer_ata), b0, "no balance left the buyer");
    set_time(&mut e.svm, T0.max(a.deliver_by) + a.review + 1);
    settle(&mut e, deal, vault).unwrap();
    assert_eq!(deal_byte(&e, &deal, OFF_OUTCOME), Some(O_UNCONFIRMED));
    // buyer claim works; seller claim needs a live payout: it sets its ATA again and claims
    let ix = claim_ix(&e, deal, vault, e.buyer_ata, true);
    send(&mut e.svm, &[ix], &p, &[]).unwrap();
    assert_eq!(bal(&e, &e.buyer_ata) - b0, a.deposit);
    let ix = set_payout_ix(&e, &s, deal, e.seller_ata);
    send(&mut e.svm, &[ix], &p, &[&s]).unwrap();
    let ix = claim_ix(&e, deal, vault, e.seller_ata, false);
    send(&mut e.svm, &[ix], &p, &[]).unwrap();
    assert!(e.svm.get_account(&deal).map_or(true, |x| x.lamports == 0), "deal closed");
    assert_eq!(total_locked(&e), 0);
}

#[test]
fn closed_seller_ata_recreated_in_the_accept_transaction() {
    // pay-mcp 0.20.5+: the buyer prepends create-ATA-idempotent; the closed ATA comes back at the same address
    let mut e = setup();
    let a = args();
    let p = e.payer.insecure_clone();
    let s = e.seller.insecure_clone();
    // empty the seller ATA after open so it can be closed
    let (deal, vault) = open(&mut e, 1, a).unwrap();
    mark(&mut e, deal).unwrap();
    let rest = bal(&e, &e.seller_ata);
    let sink = CreateAccount::new(&mut e.svm, &p, &e.mint).owner(&s.pubkey()).send().unwrap();
    let mut tdata = vec![3u8]; tdata.extend(rest.to_le_bytes());
    let transfer = Instruction { program_id: TOKEN_ID, accounts: vec![AccountMeta::new(e.seller_ata, false), AccountMeta::new(sink, false), AccountMeta::new_readonly(s.pubkey(), true)], data: tdata };
    send(&mut e.svm, &[transfer, close_ix(e.seller_ata, s.pubkey(), s.pubkey())], &p, &[&s]).unwrap();
    assert!(e.svm.get_account(&e.seller_ata).map_or(true, |x| x.lamports == 0), "seller ATA closed");
    let ata_program = Address::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    let b = e.buyer.insecure_clone();
    let create = Instruction { program_id: ata_program, accounts: vec![
        AccountMeta::new(b.pubkey(), true), AccountMeta::new(e.seller_ata, false), AccountMeta::new_readonly(s.pubkey(), false),
        AccountMeta::new_readonly(e.mint, false), AccountMeta::new_readonly(SYSTEM, false), AccountMeta::new_readonly(TOKEN_ID, false),
    ], data: vec![1] };
    let ix = accept_ix(&e, deal, vault, e.seller_ata);
    send(&mut e.svm, &[create, ix], &p, &[&b]).unwrap();
    assert_eq!(deal_byte(&e, &deal, OFF_OUTCOME), Some(O_ACCEPTED));
    assert_eq!(bal(&e, &e.seller_ata), a.price - a.deposit, "balance paid into the recreated ATA");
}
