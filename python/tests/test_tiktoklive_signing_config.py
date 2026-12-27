import asyncio
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from TikTokLive.client.web.web_settings import WebDefaults
from tiktoklive_handler import configure_signing_api_key
import service


class TikTokLiveSigningConfigTests(unittest.TestCase):
    def setUp(self):
        self.previous_env = os.environ.get("SIGN_API_KEY")
        self.previous_default = WebDefaults.tiktok_sign_api_key

    def tearDown(self):
        if self.previous_env is None:
            os.environ.pop("SIGN_API_KEY", None)
        else:
            os.environ["SIGN_API_KEY"] = self.previous_env
        WebDefaults.tiktok_sign_api_key = self.previous_default

    def test_configures_key_for_clients_created_after_update(self):
        configure_signing_api_key("test-euler-signing-key")
        self.assertEqual(os.environ.get("SIGN_API_KEY"), "test-euler-signing-key")
        self.assertEqual(WebDefaults.tiktok_sign_api_key, "test-euler-signing-key")

    def test_clear_removes_environment_and_default_key(self):
        configure_signing_api_key("test-euler-signing-key")
        configure_signing_api_key("")
        self.assertNotIn("SIGN_API_KEY", os.environ)
        self.assertIsNone(WebDefaults.tiktok_sign_api_key)


class TikTokLiveSigningCommandTests(unittest.IsolatedAsyncioTestCase):
    async def test_global_daemon_command_applies_key_without_logging_it(self):
        key = "test-euler-signing-key"
        queue = asyncio.Queue()
        await queue.put({"cmd": "tiktok_signing_config", "tenant_id": 7,
                         "trace_id": "trace-test", "api_key": key})
        await queue.put({"cmd": "shutdown"})
        with patch("service.configure_signing_api_key") as configure, \
                patch("service.emit_service_log") as log:
            await service.process_commands(queue)
        configure.assert_called_once_with(key)
        log.assert_called_once()
        self.assertEqual(log.call_args.args[1:4],
                         ("connection", "info", "connection.tiktok_signing_config.applied"))
        self.assertNotIn(key, repr(log.call_args))


if __name__ == "__main__":
    unittest.main()
