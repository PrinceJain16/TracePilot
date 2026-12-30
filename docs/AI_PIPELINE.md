# AI and retrieval pipeline

The configured generation and embedding providers are independent. Gemini and OpenAI use 256-dimensional embeddings. Local embeddings use deterministic token hashing and local answers are extractive.

Document uploads and repository files are indexed separately in PostgreSQL. Repository chunks include file path, language, commit SHA, exact line range, content hash, workspace and project identifiers. The API selects project-scoped vector and lexical candidates. The knowledge service uses cosine similarity, lexical coverage and reciprocal rank fusion to rank them. Changing embedding models requires reindexing documents and refreshing repositories.

Structured model responses are validated against the retrieved evidence. Unknown citations are rejected, malformed responses retry once, and insufficient evidence is explicitly reported. Provider quota, timeout and availability errors are surfaced. Citations establish source existence, not factual correctness.

Evaluation labels source files or uploaded documents and compares keyword, semantic and hybrid rankings over the retrieved candidate pool. Precision@3, recall@3, reciprocal rank and measured latency are recorded. Mean reciprocal rank summarizes saved evaluations. Ranking times exclude shared candidate retrieval and embedding time, which is reported separately.
