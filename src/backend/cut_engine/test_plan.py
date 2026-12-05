import unittest

from plan import build_plan


class BuildPlanTest(unittest.TestCase):
    def build(self, **overrides):
        options = {
            "source": "input.mp4",
            "duration": 10.0,
            "words": [],
            "silences_coarse": [],
            "silences_fine": [],
        }
        options.update(overrides)
        return build_plan(**options)

    def test_off_preset_keeps_the_full_video_without_removals(self):
        plan = self.build(
            preset="off",
            words=[{"word": "um", "startTime": 1.0, "endTime": 1.2}],
            silences_fine=[(2.0, 3.0)],
            redundancy_ranges=[(4.0, 5.0, "repeated")],
            language="en",
        )

        self.assertEqual(plan.keep, [(0.0, 10.0)])
        self.assertEqual(plan.removed, [])

    def test_removal_edges_are_moved_outside_words_with_padding(self):
        word = {"word": "longword", "startTime": 1.0, "endTime": 2.0}
        plan = self.build(
            words=[word],
            redundancy_ranges=[(1.4, 2.4, "start inside word")],
        )

        self.assertEqual(len(plan.removed), 1)
        removal = plan.removed[0]
        self.assertAlmostEqual(removal.start, 2.08)
        self.assertAlmostEqual(removal.end, 2.4)
        self.assertFalse(word["startTime"] < removal.start < word["endTime"])
        self.assertFalse(word["startTime"] < removal.end < word["endTime"])

    def test_removal_end_inside_word_moves_before_it_and_preserves_the_word(self):
        word = {"word": "longword", "startTime": 1.0, "endTime": 2.0}
        plan = self.build(
            words=[word],
            redundancy_ranges=[(0.6, 1.6, "end inside word")],
        )

        self.assertEqual(len(plan.removed), 1)
        removal = plan.removed[0]
        self.assertAlmostEqual(removal.start, 0.6)
        self.assertAlmostEqual(removal.end, 0.96)
        self.assertFalse(word["startTime"] < removal.start < word["endTime"])
        self.assertFalse(word["startTime"] < removal.end < word["endTime"])

    def test_pause_edges_inside_words_preserve_the_words(self):
        word = {"word": "longword", "startTime": 1.0, "endTime": 2.0}
        plans = [
            self.build(words=[word], silences_fine=[(1.5, 2.6)]),
            self.build(words=[word], silences_fine=[(0.4, 1.5)]),
        ]

        for plan in plans:
            for removal in plan.removed:
                self.assertFalse(word["startTime"] < removal.start < word["endTime"])
                self.assertFalse(word["startTime"] < removal.end < word["endTime"])
            self.assertTrue(any(
                start <= word["startTime"] and end >= word["endTime"]
                for start, end in plan.keep
            ))

    def test_fillers_are_removed_only_for_english(self):
        words = [{"word": "um", "startTime": 1.0, "endTime": 1.2}]

        english_plan = self.build(words=words, language="en")
        unknown_language_plan = self.build(words=words, language="")
        other_language_plan = self.build(words=words, language="es")

        self.assertEqual([item.kind for item in english_plan.removed], ["filler"])
        self.assertEqual(english_plan.removed[0].start, 0.96)
        self.assertEqual(english_plan.removed[0].end, 1.28)
        self.assertEqual(unknown_language_plan.removed, [])
        self.assertEqual(other_language_plan.removed, [])

    def test_natural_preset_keeps_quarter_second_of_long_non_sentence_pause(self):
        plan = self.build(silences_fine=[(1.0, 2.0)])

        self.assertEqual(len(plan.removed), 1)
        self.assertAlmostEqual(plan.removed[0].end - plan.removed[0].start, 0.75)

    def test_tight_preset_keeps_twelve_hundredths_of_a_long_pause(self):
        plan = self.build(preset="tight", silences_fine=[(1.0, 2.0)])

        self.assertEqual(len(plan.removed), 1)
        self.assertAlmostEqual(plan.removed[0].end - plan.removed[0].start, 0.88)

    def test_sentence_pause_uses_sentence_keep_from_preset(self):
        sentence_end = 0.9
        plan = self.build(
            words=[{"word": "Done.", "startTime": 0.5, "endTime": sentence_end}],
            silences_fine=[(1.0, 2.0)],
        )

        self.assertEqual(len(plan.removed), 1)
        self.assertAlmostEqual(plan.removed[0].start - sentence_end, 0.4)
        self.assertAlmostEqual(plan.removed[0].end, 2.0)

    def test_tight_sentence_pause_keeps_two_tenths_after_the_sentence(self):
        sentence_end = 0.9
        plan = self.build(
            preset="tight",
            words=[{"word": "Done.", "startTime": 0.5, "endTime": sentence_end}],
            silences_fine=[(1.0, 2.0)],
        )

        self.assertEqual(len(plan.removed), 1)
        self.assertAlmostEqual(plan.removed[0].start - sentence_end, 0.2)


if __name__ == "__main__":
    unittest.main()
