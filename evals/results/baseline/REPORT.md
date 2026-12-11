# Eval report

Generator: `claude-haiku-5-5` via Claude Code CLI. Judge: `claude-sonnet-5-5`. Notes: 10 (`evals/notes/`, original text).

- **All 7 tabs generated:** 10/10 notes
- **Quiz answers + flashcards checked:** 221
- **Supported by the source:** 175 (79%)
- **Partial (adds a detail not in the source):** 36 (16%)
- **Unsupported (wrong or invented):** 10 (5%)
- **Structural issues:** 1
- **Generation time:** median 66s per note

| Note | Tabs | Items | Supported | Partial | Unsupported | Structural issues |
|---|---|---|---|---|---|---|
| cap-theorem | 7/7 | 23 | 23 | 0 | 0 | 0 |
| circuit-breaker | 7/7 | 22 | 18 | 4 | 0 | 0 |
| consistent-hashing | 7/7 | 22 | 13 | 6 | 3 | 0 |
| database-indexes | 7/7 | 21 | 18 | 2 | 1 | 0 |
| idempotency | 7/7 | 22 | 21 | 1 | 0 | 0 |
| load-balancing | 7/7 | 22 | 17 | 4 | 1 | 0 |
| message-queues-vs-pubsub | 7/7 | 23 | 22 | 1 | 0 | 0 |
| rate-limiting | 7/7 | 22 | 14 | 6 | 2 | 1 |
| retrieval-augmented-generation | 7/7 | 22 | 15 | 6 | 1 | 0 |
| sharding | 7/7 | 22 | 14 | 6 | 2 | 0 |

## Items not fully supported

- **partial** (circuit-breaker, quiz): Q: The breaker opens with the threshold at 50% of 20 calls. The window now has 10 failures and 10 successes. Is the threshold met exactly? | Marked correct answer: Yes, 10 of 20 is exactly 50%, so the threshold is reached  
  Judge: The arithmetic is right, but the source says failures must 'cross' the threshold, so it is unclear whether exactly 50% trips the breaker.
- **partial** (circuit-breaker, quiz): Q: A team uses Netflix Hystrix in a new Java service. What does the source recommend? | Marked correct answer: Use Resilience4j, since Hystrix is in maintenance mode  
  Judge: Source states Resilience4j replaced Hystrix, which is in maintenance mode, but makes no explicit recommendation.
- **partial** (circuit-breaker, flashcard): Front: What is the default example failure threshold for opening the breaker in the source? | Back: 50% of the last 20 calls.  
  Judge: Source gives 50% of the last 20 calls only as an example, not as a default.
- **partial** (circuit-breaker, flashcard): Front: Why must a circuit breaker be combined with timeouts? | Back: So that a slow call counts as a failure. Without a timeout, slow calls never register as failures and the breaker never trips.  
  Judge: Source says breakers 'work best' with timeouts, not that they must; 'never trips' is an added claim.
- **partial** (consistent-hashing, quiz): Q: Machine A has twice the capacity of Machine B. Which virtual node allocation is sensible? | Marked correct answer: A gets roughly twice as many virtual nodes as B  
  Judge: Source says a bigger machine takes more virtual nodes but does not state proportional (2x) allocation.
- **unsupported** (consistent-hashing, quiz): Q: Using rendezvous hashing, you add one new server. Which keys move? | Marked correct answer: Only keys where the new server now scores highest, about 1/N of keys  
  Judge: Source does not describe which keys move when a server is added under rendezvous hashing.
- **partial** (consistent-hashing, quiz): Q: A cache has 10 servers using consistent hashing and one server crashes. Why does this beat modulo hashing? | Marked correct answer: Only keys that lived on the dead server need a new home, about 1/N of keys  
  Judge: Source only describes server addition for consistent hashing; the removal/crash case is not stated.
- **unsupported** (consistent-hashing, quiz): Q: With replication factor R=3 and 10 servers, a key's replica list includes a failed server. Roughly what share of keys must be re-replicated? | Marked correct answer: About R/N, roughly 3 in 10 of keys  
  Judge: Source gives no R/N re-replication figure.
- **partial** (consistent-hashing, flashcard): Front: With plain modulo hashing, roughly what fraction of keys move when N goes from 9 to 10 servers? | Back: About 9/10 of keys, since a key stays only when hash mod 9 equals hash mod 10, which is roughly 1/10 of keys.  
  Judge: Answer fits the source, but the hash mod 9 equals hash mod 10 explanation is not in the source.
- **partial** (consistent-hashing, flashcard): Front: How many virtual nodes per physical server does the source recommend for even load? | Back: 100 to 200 points per server on the ring.  
  Judge: Source gives 100 to 200 only as an example, not a recommendation.
- **partial** (consistent-hashing, flashcard): Front: A bigger machine should get what share of virtual nodes compared with a smaller one? | Back: More virtual nodes in proportion to its capacity, so it takes a larger share of keys.  
  Judge: Source says more virtual nodes but does not say in proportion to capacity.
- **partial** (consistent-hashing, flashcard): Front: When one server is removed from a ring, where do its keys go? | Back: To its clockwise successor, and only that server's keys move, about 1/N of all keys.  
  Judge: Source does not describe removal on the ring; successor and 1/N for removal are inferred.
- **unsupported** (consistent-hashing, flashcard): Front: How does a sorted ring usually find the owner of a key in terms of P total virtual points? | Back: O(log P) using binary search over the sorted ring points.  
  Judge: Source does not mention a sorted ring, binary search or O(log P) lookup.
- **partial** (database-indexes, quiz): Q: An index exists on (a, b, c). Which description of WHERE a = 1 AND c = 2 is correct? | Marked correct answer: It seeks on a=1, then filters c within that range  
  Judge: The source covers the leftmost prefix rule but does not describe seeking on a and then filtering c within that range.
- **partial** (database-indexes, quiz): Q: There is an index on created_at. Which plan is most likely for WHERE created_at > '2026-01-01' ORDER BY created_at DESC LIMIT 10? | Marked correct answer: Walk the index backward from the top and stop after 10 rows  
  Judge: The source says B-trees support range queries and ORDER BY, but it does not mention backward index walks or stopping early for LIMIT.
- **unsupported** (database-indexes, quiz): Q: A query runs on an indexed column, but EXPLAIN shows a full table scan. What is the most likely cause? | Marked correct answer: The planner chose a scan, for example because the query wraps the column in a function or estimates the scan is cheaper  
  Judge: The source only says to use EXPLAIN to check index use. Planner choices, function-wrapped columns and cost estimates are not mentioned.
- **partial** (idempotency, flashcard): Front: In the Dev example, what would a plain retry risk on a $120 order? | Back: A second charge, meaning $240 total, since POST is not idempotent by default.  
  Judge: The source has no 'Dev example' and no $120 order. It also says POST 'usually' is not idempotent, not that it is not idempotent by default.
- **partial** (load-balancing, quiz): Q: A pool has server A with weight 5 and server B with weight 1 under weighted round robin. Out of 60 requests, how many go to A? | Marked correct answer: 50  
  Judge: Source only says bigger servers get more requests; the exact proportional 5:1 split is assumed, not stated.
- **unsupported** (load-balancing, quiz): Q: A client uses IP hash for sticky sessions across 4 servers. One server is removed from the pool. What typically happens? | Marked correct answer: Many clients are remapped to different servers and lose their sticky state  
  Judge: Source does not discuss what happens to IP hash mappings when the server pool changes.
- **partial** (load-balancing, quiz): Q: A company runs two load balancers, both in the same availability zone. The zone has an outage. What happens? | Marked correct answer: Both can go down together, so the pair must span zones  
  Judge: Source mentions a redundant pair or a managed service across zones, but never says the pair itself must span zones.
- **partial** (load-balancing, quiz): Q: Weights are 1, 1 and 2 across three servers. Out of 8 requests, how many go to the weight-2 server? | Marked correct answer: 4  
  Judge: Assumes strictly proportional weighting (2/4 of 8), which the source does not state.
- **partial** (load-balancing, flashcard): Front: With weights 3 and 1 under weighted round robin, what share of requests goes to the weight-3 server? | Back: 3 out of every 4 requests, which is 75 percent. The weight-1 server gets 25 percent.  
  Judge: The exact 75/25 split assumes proportional weighting, which the source does not specify.
- **partial** (message-queues-vs-pubsub, flashcard): Front: How long does Kafka keep messages by default? | Back: 168 hours (7 days), set by log.retention.hours, whether or not they were read  
  Judge: Source mentions a retention period but not a 168-hour/7-day default or the log.retention.hours setting.
- **partial** (rate-limiting, quiz): Q: A leaky bucket has a queue of 20 and drains at 5/s. 50 requests arrive simultaneously. How many are dropped? | Marked correct answer: 30  
  Judge: Source says leaky bucket queues requests but never says the queue is bounded or that overflow is dropped.
- **partial** (rate-limiting, quiz): Q: A response is 429 with Retry-After: 30. Which client behavior is best? | Marked correct answer: Wait at least 30 seconds, add random jitter, then retry  
  Judge: Source mentions 429 and Retry-After but not jitter or client retry strategy.
- **partial** (rate-limiting, quiz): Q: A sliding window log allows 1000 requests per 60 seconds per client. At most, how many timestamps does one client's log hold? | Marked correct answer: 1000  
  Judge: Source says one timestamp per request. The answer of 1000 assumes only admitted requests are logged, which the source does not state.
- **unsupported** (rate-limiting, quiz): Q: A fixed window key is updated with separate INCR and EXPIRE commands, and the process crashes between them. What happens next? | Marked correct answer: The key never expires and the counter keeps growing, so the client stays blocked  
  Judge: Source does not mention INCR/EXPIRE, TTLs or crash behavior.
- **partial** (rate-limiting, flashcard): Front: Which HTTP status code signals a rate-limited request, and which response header tells the client when to retry? | Back: 429 Too Many Requests; the Retry-After header (seconds or an HTTP date).  
  Judge: 429 and Retry-After are in the source. The 'seconds or an HTTP date' format detail is not.
- **partial** (rate-limiting, flashcard): Front: Leaky bucket with a queue of 20 and drain rate 5/s receives 50 requests at once. How many are dropped immediately? | Back: 30. The queue holds 20 and the other 30 overflow and are rejected.  
  Judge: Source never says the leaky bucket queue is bounded or that overflow is rejected.
- **unsupported** (rate-limiting, flashcard): Front: A fixed window key is updated with separate INCR and EXPIRE commands. What goes wrong if the process crashes between them? | Back: The key never gets a TTL, so the counter never resets and the client stays blocked forever. Use an atomic script to set both.  
  Judge: Source does not cover INCR/EXPIRE or missing TTLs.
- **partial** (rate-limiting, flashcard): Front: Which rate-limiting algorithm do most API gateways use, and why? | Back: Token bucket: it permits short bursts up to capacity while enforcing the average rate with constant memory.  
  Judge: Token bucket, bursts and average rate are in the source. 'Constant memory' is not stated for the token bucket.
- **partial** (retrieval-augmented-generation, quiz): Q: A chunk is a few hundred tokens long and neighbouring chunks overlap. Why keep the overlap? | Marked correct answer: It reduces the chance that a relevant passage is split across a boundary and lost  
  Judge: Source mentions overlap but never explains why it is used
- **partial** (retrieval-augmented-generation, quiz): Q: A system retrieves the top 5 chunks, then removes chunks the user cannot read before building the prompt. Is this equivalent to filtering before retrieval? | Marked correct answer: No, restricted text may already have been ranked, scored, or processed, and filtering before retrieval is the required design  
  Judge: Source says filter before retrieval, but the claim about restricted text being ranked, scored or processed is not in the source
- **partial** (retrieval-augmented-generation, quiz): Q: The best matching chunk is found by cosine similarity. Chunk A scores 0.95 and Chunk B scores 0.40. Which is more similar to the question? | Marked correct answer: Chunk A, because a higher cosine similarity means the vectors point more nearly the same way  
  Judge: Source names cosine similarity for finding the most similar chunks, but does not explain vector direction
- **unsupported** (retrieval-augmented-generation, quiz): Q: A team switches to a new embedding model. What must they redo? | Marked correct answer: Re-embed the stored chunks in the vector database, because query vectors and chunk vectors must come from the same embedding space  
  Judge: Source does not discuss changing embedding models or re-embedding
- **partial** (retrieval-augmented-generation, quiz): Q: A question needs facts from two chunks that sit two positions apart in a document. Retrieval returns only the single top chunk. What is the most likely failure? | Marked correct answer: Retrieval gave too little context, so the answer cannot be complete even if it is grounded  
  Judge: Follows loosely from 'retrieval quality decides answer quality', but the source does not discuss top-k or multi-chunk completeness
- **partial** (retrieval-augmented-generation, flashcard): Front: Why do chunks overlap? | Back: So an idea cut at a chunk boundary still appears whole in at least one chunk.  
  Judge: Source mentions overlap but gives no reason for it
- **partial** (retrieval-augmented-generation, flashcard): Front: What does cosine similarity measure between two embedding vectors? | Back: How closely the two vectors point in the same direction, so a higher value means more similar meaning.  
  Judge: Source names cosine similarity but does not explain that it measures vector direction
- **partial** (sharding, quiz): Q: A consistent hash ring has 9 nodes and one more node is added. Roughly what fraction of keys move? | Marked correct answer: About 1/10 of keys  
  Judge: Source says consistent hashing reduces data movement but gives no 1/(N+1) fraction.
- **unsupported** (sharding, quiz): Q: The directory lookup service goes down. What happens to requests that need a key-to-shard mapping? | Marked correct answer: Only writes fail, reads continue  
  Judge: Source says the lookup service must stay available. Reads also need the mapping, so reads would fail too.
- **partial** (sharding, quiz): Q: Four hash shards. One user generates 40% of all traffic and hashes to one shard. What happens? | Marked correct answer: That shard takes about 55% of all traffic, roughly 40% from the user plus its share of the rest  
  Judge: Source does not cover a single hot key under hash sharding or the 55% figure; it says hashing spreads load evenly.
- **partial** (sharding, quiz): Q: A system moves from plain hash(key) mod 4 to mod 5. Roughly what share of keys change shards? | Marked correct answer: About 80%  
  Judge: Source does not discuss mod N resharding or an 80% figure.
- **unsupported** (sharding, quiz): Q: Why do systems use virtual nodes on a consistent hash ring? | Marked correct answer: To smooth out uneven load when there are few physical nodes  
  Judge: Virtual nodes are not mentioned in the source.
- **partial** (sharding, flashcard): Front: Roughly what fraction of keys move when one node joins an N-node consistent hash ring? | Back: About 1/(N+1), far less than the near-total reshuffle that plain hash(key) mod N causes.  
  Judge: The 1/(N+1) figure and the comparison to mod N are not in the source.
- **partial** (sharding, flashcard): Front: Going from 4 to 5 shards with hash(key) mod N, roughly what share of keys move? | Back: About 80% (4/5), since most keys get a new remainder.  
  Judge: The 80% figure for mod N is not in the source.
- **partial** (sharding, flashcard): Front: Four shards with hash sharding: a user generates 40% of all traffic. Roughly what share does their shard carry? | Back: About 55%: their 40% plus an even 15% from the remaining 60% spread across 4 shards.  
  Judge: Neither the hot-key scenario nor the 55% calculation is in the source.
