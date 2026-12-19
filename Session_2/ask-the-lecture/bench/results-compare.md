# Before → after

Generated 18 Dec 2026, 21:02:46 IST. Before = "before" (prompt v1), after = "after" (prompt v2-seconds). Each cell reads before → after.

| Model | Prompt | Success | Valid JSON 1st try | Truth 1st try | Hallucination rate | Median latency | Cost for the set |
|---|---|---|---|---|---|---|---|
| Claude Haiku 5.5 | v1 → v2-seconds | 11/11 → 10/11 | 11/11 → 11/11 | 6/11 → 10/11 | 5/11 (45%) → 1/11 (9%) | 2.0 s → 2.1 s | $0.0145 + TODO (cache read price) → $0.0132 + TODO (cache read price) |
| Claude Sonnet 5.5 | v1 → v2-seconds | 11/11 → 11/11 | 11/11 → 11/11 | 8/11 → 11/11 | 3/11 (27%) → 0/11 (0%) | 2.8 s → 2.3 s | $0.2869 → $0.3030 |
| Gemini Flash | v1 → n/a | n/a → n/a | n/a → n/a | n/a → n/a | n/a → n/a | n/a → n/a | n/a → n/a |
| Gemini Flash-Lite | v1 → v2-seconds | 4/11 → 10/10 | 11/11 → 10/10 | 3/11 → 10/10 | 8/11 (73%) → 0/10 (0%) | 6.9 s → 3.7 s | $0 (free tier) → $0 (free tier) |

n = 11, one run per model; a change of 1–2 answers may be noise. Gemini Flash was rate-limited in the before run and is not in the after run, so it has no comparison.
