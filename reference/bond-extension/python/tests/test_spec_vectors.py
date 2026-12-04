import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from agent402_bond.spec import parse_bond_info, verify_bond_info  # noqa: E402

V = json.load(open(os.path.join(os.path.dirname(__file__), "..", "..", "test-vectors-spec.json"), encoding="utf-8"))
D = V["deps"]


class SpecVectors(unittest.TestCase):
    def test_parse(self):
        for t in V["parse"]:
            with self.subTest(t["name"]):
                self.assertEqual(parse_bond_info(t["extensions"]), t["expect"])

    def test_verify(self):
        for t in V["verify"]:
            with self.subTest(t["name"]):
                sent = []

                def post(body, t=t):
                    sent.append(body)
                    if "rpcError" in t:
                        raise TimeoutError(t["rpcError"])
                    return t["rpc"]
                got = verify_bond_info(t["info"], D["trustedPrograms"], D["usdcMint"], post, D["supportedNetworks"])
                self.assertEqual(json.loads(json.dumps(got)), t["expect"])
                self.assertEqual(len(sent), 1 if t["read"] else 0)
                if sent:
                    self.assertEqual(sent[0]["method"], "getAccountInfo")
                    self.assertEqual(sent[0]["params"], [t["info"]["bondAccount"], {"encoding": "jsonParsed", "commitment": "confirmed"}])

    def test_codes_are_the_spec_list(self):
        used = {c for t in V["verify"] for c in t["expect"]["codes"]} | {t["expect"]["invalid"] for t in V["parse"] if t["expect"] and "invalid" in t["expect"]}
        self.assertTrue(used <= set(V["codes"]))


if __name__ == "__main__":
    unittest.main()
