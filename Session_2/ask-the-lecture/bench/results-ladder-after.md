# Escalation ladder, simulated from "after"

Generated 18 Dec 2026, 21:45:57 IST from `bench/results-after.json` (prompt v2-seconds). Ladder: Flash-Lite (free) → Haiku → Sonnet. A rung's answer is final as soon as it passes the checks; the next rung is used only if it failed the checks after its retry or the provider was unavailable.

## Per task

| Task | Answered by | Counts as a benchmark success? | Path | Cost of the rungs used |
|---|---|---|---|---|
| a1 · How many tokens are in GPT-2's vocabulary, and where does th | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| a2 · In his JSON vs YAML example, how many tokens did each versio | Haiku | yes | Flash-Lite ✗ unavailable (provider) → Haiku ✓ checks passed | $0.00006 + TODO (cache read price) |
| a3 · Why does the token SolidGoldMagikarp make GPT go haywire? | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| a4 · Why can't the model count how many letter L's are in Default | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| a5 · How does Google's WordPiece tokenizer (used in BERT) differ  | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| b6 · How many students does Rohan say are in his program when he  | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| b7 · What is Rohan's favourite git command, and why? | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| b8 · Why do tuples exist if a list can do everything a tuple can? | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| b9 · How do you resolve a merge conflict in git? | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| b10 · How do you create a Python virtual environment with venv? | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |
| a11 · How many tokens are in GPT-2's vocabulary, and where does th | Flash-Lite | yes | Flash-Lite ✓ checks passed | $0 (free tier) |

## Summary

| | Success (x/n) | Answered by | Cost for the set |
|---|---|---|---|
| **Ladder** | 11/11 | Flash-Lite 10, Haiku 1, Sonnet 0, nobody 0 | $0.00006 + TODO (cache read price) |
| Flash-Lite only | 10/10 (1 unavailable) | 10 of 11 | $0 (free tier) |
| Haiku only | 10/11 | 11 of 11 | $0.0132 + TODO (cache read price) |
| Sonnet only | 11/11 | 11 of 11 | $0.3030 |

Simulated from recorded single runs, not a live run. The ladder escalates only on failed checks or an unavailable provider, so a wrong answer that passes the checks (e.g. a confident 'not covered' when the topic is in the video) is not escalated. n = 11; treat as a small sample.
