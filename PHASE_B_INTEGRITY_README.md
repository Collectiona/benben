# Phase B integration and memory integrity

Overlay update for JARVIS_OFFICIAL, after JARVIS_PHASE_B_CONTEXT_MEMORY.zip. Does not replace launcher, data, memory, voice, config or model defaults. Stop Voice and Core before extraction. Keep a backup of existing code.

- Isolated live tests copy the runtime Core tree and exclude tests/backups. Production Core hashes are checked by the plugin test.
- Memory service receives live MCP capability checks via injection; index/history append uses approved MCP when present, otherwise the existing read/write fallback.
- In-process memory commits and vector cache updates are serialized. Vector cache uses temporary file and rename. This is not a database transaction or cross-process locking.
- A single semantically conflicting entry may be proposed for explicit approval; the old text/file must still match uniquely when committed. Multiple conflicts block mutation. Semantic classification can be wrong; exact duplicate checks, existing subject-specific rules and approval remain. No automatic deletion or expiration.
- Embedding response indices, numeric vectors and dimensions are validated.
- Evaluation includes 3 streaming model latency samples, system RAM and optional NVIDIA GPU snapshot. First visible output is not necessarily the first generated token; the benchmark includes adapter filtering and any fallback. GPU snapshot is not peak usage. No monitoring in normal operation.
- Optional alternate model test: load a compatible alternate model in LM Studio, then set JARVIS_TEST_ALT_MODEL in the evaluation terminal to its identifier. The test changes only the evaluator environment temporarily. Not automatic model loading; not a full compatibility certification.

Local verification: 73/73 JS tests with Node 22.16.0; 54/54 Python tests; plugin, workflow and performance script smoke checks with mocked model HTTP. Windows PowerShell 5.1, actual Qwen/embedding, microphone, GPU and alternate model must be tested on target system. No claim that multi-step writes, unrestricted memory generalization, or voice backend replacement are complete.
