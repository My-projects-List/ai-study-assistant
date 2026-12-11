# Eval report

Generator: `claude-haiku-5-5` via Claude Code CLI. Judge: `claude-sonnet-5-5`. Notes: 10 (`evals/notes/`, original text).

- **All 7 tabs generated:** 10/10 notes
- **Quiz answers + flashcards checked:** 220
- **Supported by the source:** 217 (99%)
- **Partial (adds a detail not in the source):** 3 (1%)
- **Unsupported (wrong or invented):** 0 (0%)
- **Structural issues:** 0
- **Generation time:** median 58s per note

| Note | Tabs | Items | Supported | Partial | Unsupported | Structural issues |
|---|---|---|---|---|---|---|
| cap-theorem | 7/7 | 22 | 20 | 2 | 0 | 0 |
| circuit-breaker | 7/7 | 22 | 21 | 1 | 0 | 0 |
| consistent-hashing | 7/7 | 22 | 22 | 0 | 0 | 0 |
| database-indexes | 7/7 | 22 | 22 | 0 | 0 | 0 |
| idempotency | 7/7 | 22 | 22 | 0 | 0 | 0 |
| load-balancing | 7/7 | 22 | 22 | 0 | 0 | 0 |
| message-queues-vs-pubsub | 7/7 | 22 | 22 | 0 | 0 | 0 |
| rate-limiting | 7/7 | 22 | 22 | 0 | 0 | 0 |
| retrieval-augmented-generation | 7/7 | 22 | 22 | 0 | 0 | 0 |
| sharding | 7/7 | 22 | 22 | 0 | 0 | 0 |

## Items not fully supported

- **partial** (cap-theorem, quiz): Q: N=3, W=1, R=1. Does a read always see the latest write? | Marked correct answer: No, because W + R = 2 is not greater than N = 3  
  Judge: Source only says W+R>N guarantees overlap; it never states that W+R<=N fails to guarantee it. The answer is correct but goes beyond the source.
- **partial** (cap-theorem, quiz): Q: N=3, W=1, R=2. Is overlap with the latest write guaranteed? | Marked correct answer: Not guaranteed, since W + R = 3 is equal to N, not greater  
  Judge: Arithmetic is right, but the source only states the sufficient condition W+R>N. It never says equality fails to guarantee overlap.
- **partial** (circuit-breaker, flashcard): Front: Why must timeouts be used with a circuit breaker? | Back: So that a slow call counts as a failure.  
  Judge: Back is correct, but the front says timeouts 'must' be used. The source only says breakers work best with timeouts.
