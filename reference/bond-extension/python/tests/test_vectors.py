import json
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from agent402_bond import parse_bond_claim, verify_bond_claim  # noqa: E402

V = json.loads((pathlib.Path(__file__).resolve().parents[2] / "test-vectors.json").read_text())


class Parse(unittest.TestCase):
    def test_vectors(self):
        for v in V["parse"]:
            with self.subTest(v["name"]):
                got = parse_bond_claim(v["extensions"])
                if got is not None and "claim" in got:
                    got = {"claim": got["claim"].to_json()}
                self.assertEqual(got, v["expect"])

    def test_bool_version_rejected(self):
        b = dict(V["parse"][2]["extensions"]["bond"], version=True)
        self.assertIn("unsupported bond extension version", parse_bond_claim({"bond": b})["invalid"])


class Verify(unittest.TestCase):
    def test_vectors(self):
        for v in V["verify"]:
            with self.subTest(v["name"]):
                claim = parse_bond_claim({"bond": v["claim"]})["claim"]
                sent = []
                got = verify_bond_claim(claim, rpc_url="https://rpc.example", post=lambda u, b: (sent.append(b), v["rpc"])[1], **V["deps_py"] if "deps_py" in V else {"v2_program": V["deps"]["v2Program"], "usdc_mint": V["deps"]["usdcMint"]})
                self.assertEqual(got, v["expect"])
                self.assertEqual(sent[0]["method"], "getAccountInfo")
                self.assertEqual(sent[0]["params"][1], {"encoding": "jsonParsed", "commitment": "confirmed"})

    def test_read_failure(self):
        claim = parse_bond_claim(V["parse"][2]["extensions"])["claim"]
        def boom(u, b):
            raise OSError("timeout")
        got = verify_bond_claim(claim, rpc_url="x", v2_program=V["deps"]["v2Program"], usdc_mint=V["deps"]["usdcMint"], post=boom)
        self.assertEqual(got, {"verified": False, "reasons": ["bond account could not be read: timeout"], "coverUsd": None, "reservedForThisPayment": False})


if __name__ == "__main__":
    unittest.main()
