# Results

No benchmark numbers yet: they come with the Step 4 benchmark script. This file records the settings every call uses, so
runs on different models can be compared fairly. It never contains keys or request headers.

## Settings used for every call

| | Claude Haiku 5.5 / Sonnet 5.5 | Gemini Flash (`gemini-3.8-flash`) |
|---|---|---|
| Effort / thinking | `output_config.effort: "low"` on **both** Claude models | `thinkingConfig.thinkingLevel: "LOW"` (lowest this model accepts) |
| Output limit | `max_tokens` 4000 | `maxOutputTokens` 4000 |
| Streaming | `stream: true` | `:streamGenerateContent?alt=sse` |
| Sampling | no `temperature`, `top_p` or `top_k` | none sent |
| Thinking tokens | counted as output tokens | `thoughtsTokenCount` counted as output tokens |
| API version | `anthropic-version: 2026-10-21` | key in the `x-goog-api-key` header only |

A reply cut off at the output limit (`max_tokens` / `MAX_TOKENS`) is treated as a shape error ("reply was cut off") and retried once.

## Limits and timing definitions

- **120 s per attempt, in total** (an attempt = one streamed answer, any schema-mode fallback inside it included; a retry has its own 120 s, so one question can take up to about 240 s). Some slow Gemini replies can hit this limit and show "Timed out". The limit was deliberately **not** raised.
- **30 s idle.** If no bytes at all arrive for 30 s *after the first byte*, the call stops. Before the first byte only the 120 s limit applies, because an overloaded Gemini can stay silent for a long time and still succeed. Pings, thinking and Gemini thought parts all count as bytes.
- **Time to first answer token** = from pressing Ask to the first visible character of the answer (not thinking, not the first byte).
- **Total (the seconds in the usage line)** = from pressing Ask to the final verified or failed state, retry included.
- **Stop / timeout:** tokens are added up from what the API had reported before the call ended. The provider may bill a few more output tokens than were reported at that moment.
