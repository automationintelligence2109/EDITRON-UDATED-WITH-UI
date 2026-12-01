import os
import tempfile
import unittest
from pathlib import Path

from denoise import denoise_audio


class DenoiseAudioTest(unittest.TestCase):
    def test_disabled_mode_preserves_original_audio(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            input_wav = Path(temp_dir) / "input.wav"
            output_wav = Path(temp_dir) / "output.wav"
            input_wav.write_bytes(b"RIFF" + b"\0" * 100)

            previous = os.environ.get("DEEPFILTER_ENABLED")
            os.environ["DEEPFILTER_ENABLED"] = "false"
            try:
                result, applied, status = denoise_audio(input_wav, output_wav)
            finally:
                if previous is None:
                    os.environ.pop("DEEPFILTER_ENABLED", None)
                else:
                    os.environ["DEEPFILTER_ENABLED"] = previous

            self.assertTrue(result == output_wav)
            self.assertFalse(applied)
            self.assertEqual(status, "disabled")
            self.assertEqual(output_wav.read_bytes(), input_wav.read_bytes())

    def test_missing_binary_falls_back_to_original_audio(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            input_wav = Path(temp_dir) / "input.wav"
            output_wav = Path(temp_dir) / "output.wav"
            input_wav.write_bytes(b"RIFF" + b"\0" * 100)

            previous_enabled = os.environ.get("DEEPFILTER_ENABLED")
            previous_binary = os.environ.get("DEEPFILTER_BIN")
            os.environ["DEEPFILTER_ENABLED"] = "true"
            os.environ["DEEPFILTER_BIN"] = "deep-filter-that-does-not-exist"
            try:
                result, applied, status = denoise_audio(input_wav, output_wav)
            finally:
                if previous_enabled is None:
                    os.environ.pop("DEEPFILTER_ENABLED", None)
                else:
                    os.environ["DEEPFILTER_ENABLED"] = previous_enabled
                if previous_binary is None:
                    os.environ.pop("DEEPFILTER_BIN", None)
                else:
                    os.environ["DEEPFILTER_BIN"] = previous_binary

            self.assertTrue(result == output_wav)
            self.assertFalse(applied)
            self.assertEqual(status, "binary-not-found")
            self.assertEqual(output_wav.read_bytes(), input_wav.read_bytes())


if __name__ == "__main__":
    unittest.main()
