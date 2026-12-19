import json
import unittest
from unittest.mock import patch

import diagnostics


class ProviderDiagnosticsTest(unittest.TestCase):
    def test_standalone_speech_server_never_substitutes_production_gateway_health(self):
        with patch.object(diagnostics, "balance", return_value="GPU"), \
                patch.object(diagnostics, "subscription", return_value="Röst"), \
                patch.object(diagnostics, "read_json") as network:
            result = diagnostics.accounts(hosted=True)
        network.assert_not_called()
        self.assertIn("Ej kontrollerad", result["OpenClaw / Render"])
        self.assertIn("talservern", result["OpenClaw / Render"])

    def test_billing_permission_does_not_report_an_invalid_voice_key(self):
        issue = diagnostics.classify("ElevenLabs", 401, {"detail": {"status": "missing_permissions",
                                                                    "message": "requires user_read"}})
        self.assertIn("user_read", str(issue))
        self.assertNotIn("avvisades", str(issue))

    def test_quota_and_throttling_are_different_even_with_the_same_http_status(self):
        self.assertIn("krediter", str(diagnostics.classify("OpenAI", 429, "insufficient_quota")))
        self.assertIn("anrop", str(diagnostics.classify("OpenAI", 429, "rate_limit_exceeded")))
        self.assertNotIn("private-upstream", str(diagnostics.classify("RunPod", 500, "private-upstream")))

    def test_actual_balances_include_units_and_overage_terms(self):
        with patch.object(diagnostics, "checked_key", return_value="test"), \
             patch.object(diagnostics, "read_json", side_effect=[
                 {"balanceAmount": 14.5, "billingMode": "POSTPAID"},
                 {"character_limit": 1000, "character_count": 1000, "allowed_to_extend_character_limit": True},
             ]):
            self.assertIn("14,50 USD. Fakturakonto", diagnostics.balance())
            self.assertIn("0 av 1 000 inkluderade krediter kvar. Debitering utöver", diagnostics.subscription())

    def test_openai_probe_uses_the_current_fast_model(self):
        captured = {}

        def fake_read_json(provider, request, *, timeout):
            captured["provider"] = provider
            captured["body"] = json.loads(request.data.decode())
            return {"status": "completed"}

        with patch.object(diagnostics, "checked_key", return_value="test"), \
                patch.object(diagnostics, "read_json", side_effect=fake_read_json):
            self.assertIn("modellprov", diagnostics.openai_probe())

        self.assertEqual(captured["provider"], "OpenAI")
        self.assertEqual(captured["body"]["model"], diagnostics.OPENAI_PROBE_MODEL)
        self.assertEqual(captured["body"]["model"], "gpt-6.2-sol")
        for retired in ("gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini"):
            self.assertNotEqual(captured["body"]["model"], retired)
        self.assertEqual(captured["body"]["reasoning"], {"effort": "low"})
        self.assertEqual(captured["body"]["max_output_tokens"], diagnostics.OPENAI_PROBE_MAX_OUTPUT_TOKENS)
        self.assertGreaterEqual(captured["body"]["max_output_tokens"], 4096)
        self.assertIs(captured["body"]["store"], False)  # pragma: allowlist secret
