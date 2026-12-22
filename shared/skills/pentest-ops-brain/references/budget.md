# Strix budget

A budget is optional. Do not invent an amount or require registration for a limit on one run.

| Configuration | Effect |
| --- | --- |
| No registered budget; `max_budget_usd` omitted or `null` | No USD cap. |
| Positive, finite `max_budget_usd` | A limit for one process. |
| Registered budget; allocation omitted | The existing grant supplies its remaining balance. |
| Registered budget; allocation supplied | The allocation must fit the remaining balance. |

A missing budget file does not establish authorization. An existing grant remains binding.

## Before launch

1. Register a total budget only when the operator specifies one.

```bash
eng budget --engagement "$ID" --limit-usd '<total-USD>' --authorization '<authorization-reference>'
```

The amount is a total limit, not an increment. `--unit task` permits one attempt per authorization.

2. Check the balance before launch or resumption under a registered budget.
3. Refresh MCP if a requested limit cannot be passed through the current `max_budget_usd` schema.
4. Block launch if the requested limit still cannot be applied.

Balance equals the limit minus confirmed costs and reservations.
An allocation must satisfy `0 < max_budget_usd ≤ balance`.
For registered budgets, unknown, exhausted, or corrupt accounting blocks another launch.
This rule does not turn an intentionally absent budget into an accounting error.
A restart does not reset costs. An increased budget requires new authorization.

The harness reserves the allocation automatically. Do not reserve it twice or edit `$ROOT/.run/strix-budget-<ID>.json`.
Unknown costs retain the full reservation.

## Settlement and recovery

1. Settle a tracked run only with reliable billing evidence.

```bash
eng budget-settle --engagement "$ID" --run '<strix-run-id>' --cost-usd '<USD>' --evidence '<billing-evidence>'
```

2. Verify termination of the entire process tree before lock recovery after a backend failure.
3. Recover the execution lock with termination evidence.

```bash
eng budget-recover --engagement "$ID" --run '<strix-run-id>' --termination-evidence '<termination-evidence>'
```

Recovery releases the execution lock, not the cost reservation. Settlement still requires `budget-settle`.
