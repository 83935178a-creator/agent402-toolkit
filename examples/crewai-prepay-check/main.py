"""Run one CrewAI agent that checks an x402 endpoint before paying it.

Usage:
    python main.py https://<a live x402 endpoint>
    python main.py http://127.0.0.1:8402/paid   # with local_broken402.py

The agent has only the pre-pay check tool. It has no wallet and no way
to pay: it reports the price and the check findings, and it will not
pay — and says so — whenever the check reports fixes > 0.

Needs an LLM key for CrewAI in the environment (for example
OPENAI_API_KEY). The model defaults to gpt-4o-mini; set CREWAI_MODEL
to use another one.
"""

import os
import sys

from crewai import Agent, Crew, Task

from tool import PrepayCheckTool

MODEL = os.environ.get("CREWAI_MODEL", "gpt-4o-mini")


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    url = sys.argv[1]

    checker = Agent(
        role="x402 payment preflight checker",
        goal=(
            "Check a paid endpoint with the x402 pre-pay check tool before "
            "any payment is considered, and report the price and the "
            "verdict. Never pay, and never recommend paying, when the "
            "check reports fixes > 0."
        ),
        backstory=(
            "You are a buyer's agent with a strict rule: no endpoint gets "
            "paid until the pre-pay check comes back clean. You have no "
            "wallet and no payment tool — checking and reporting is all "
            "you do. One request without a payment header is all the "
            "check sends; nothing is signed or paid."
        ),
        tools=[PrepayCheckTool(allowed_url=url)],
        llm=MODEL,
        verbose=True,
    )

    task = Task(
        description=(
            f"Run the x402 pre-pay check on {url} and report the result.\n"
            "Your report must state:\n"
            "1. The price of each payment option the check found "
            "(from the findings; say if none was found).\n"
            "2. The value of `fixes`.\n"
            "3. The verdict: if fixes is 0, the endpoint is payable as "
            "listed. If fixes is greater than 0, or the tool refused or "
            "errored, state clearly that you will not pay, and list the "
            "reasons from the findings."
        ),
        expected_output=(
            "A short report with the price(s), the fixes count, and a "
            "clear payable / will-not-pay verdict with reasons."
        ),
        agent=checker,
    )

    result = Crew(agents=[checker], tasks=[task]).kickoff()
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
