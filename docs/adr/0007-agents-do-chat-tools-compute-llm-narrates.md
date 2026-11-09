# ADR 0007: Agents SDK Durable Object holds chat state; tools compute, LLM narrates

Status: accepted. Date: 2026-11-09.

## Context
The chat interface must keep conversation memory, call tools safely, and never invent numbers. The assignment needs an LLM, coordination, user input and memory/state.

## Options
1. **Stateless chat endpoint**; client sends history. No server memory; weaker assignment fit.
2. **Agents SDK `AIChatAgent`** (Durable Object with SQLite): message persistence, resumable streaming, WebSocket, tool calling with `needsApproval`. Starter template provides UI.
3. **Let the LLM write SQL/answers directly.** Flexible, but unsafe (arbitrary access) and prone to wrong arithmetic.

## Decision
Option 2 with typed, parameterized, read-only tools in v1 (`get_events`, `summarize_range`, `compare_ranges`, `correlate`, `sync_status`). Tools run SQL/code over D1 and return structured JSON with inputs and `computed_at`. The system prompt tells the model to quote only numbers present in tool results. Model: `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (function calling; 24k context), configured by one constant so it can change.

Mutating tools (Layer 4) use `needsApproval`, and the server re-authorizes and re-validates on execution because client-side approval UI is not a security boundary.

## Consequences
- Chat history lives in the Agent DO SQLite, life data in D1; delete-all must clear both.
- Tests assert tool calls, arguments and returned data, plus a check that digits in the answer trace to tool output; a stubbed model gives deterministic CI.
- The agent instance is addressed by name (user id); one instance per user keeps history separate and maps to the multi-user path.
- Free Workers AI allowance (10,000 neurons/day) limits chat to ~30 turns/day at the estimated size; token caps and short tool results matter.
- Calendar text and track names are untrusted; tools return minimal fields so imported text cannot steer the model.
- Agents SDK and starter evolve quickly; pin versions and verify docs before upgrades.

## Revisit when
Model quality is insufficient for tool calling (swap the model constant, e.g. a newer function-calling model), or history size needs pruning/summarization.
