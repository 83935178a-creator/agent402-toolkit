# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately first, by email to **agent402-security.discern669@passinbox.com** (the same contact is embedded in the Bond v2 program's `security.txt`). Do not open a public issue for a vulnerability.

Useful in a report: the package and version (or the program address), what an attacker can do, and the steps or code to reproduce it. We answer as soon as we can, fix confirmed issues in a new release, and credit the reporter in the release notes if they wish.

## Thank-you payments

There is no formal bug bounty program. For a confirmed vulnerability we may send a thank-you payment in USDC; whether and how much depends on its impact and is at our discretion.

## Scope

- npm packages under `@agent402-dev` published from this repository
- the Agent402 Bond v2 program `Dpvdw53zwFbNhNp4KiTBXS1SNge467M8frtHn2Gr36Ev` (no upgrade authority: a fix ships as a new program and new tool releases)

Out of scope: third-party sellers, facilitators and RPC providers; denial of service by volume alone; findings that need a compromised machine or key.

Agent402 has had internal review only and has not been independently audited ([Bond v2 internal review](docs/bond/INTERNAL-REVIEW-v2.md)).
