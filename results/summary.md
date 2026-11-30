# Coverage vs mutation score

Each suite runs against `src/retry.ts`. Stryker ran 2 times per suite with the same result.

| Suite | Tests | Line coverage | Branch coverage | Mutation score | Mutants detected | Mutants survived |
|---|---|---|---|---|---|---|
| runs-only | 4 | 100% | 100% | 18.42% | 7 / 38 | 31 |
| type-checks | 3 | 100% | 100% | 34.21% | 13 / 38 | 25 |
| exact-values | 17 | 100% | 100% | 100% | 38 / 38 | 0 |

## runs-only: surviving mutants

- line 7:39, ObjectLiteral: `{}`
- line 11:7, ConditionalExpression: `false`
- line 11:7, ConditionalExpression: `false`
- line 11:7, ConditionalExpression: `true`
- line 11:7, EqualityOperator: `status !== 408`
- line 11:7, LogicalOperator: `status === 408 && status === 429`
- line 11:25, ConditionalExpression: `false`
- line 11:25, EqualityOperator: `status !== 429`
- line 11:48, BooleanLiteral: `false`
- line 12:10, ConditionalExpression: `false`
- line 12:10, ConditionalExpression: `true`
- line 12:10, ConditionalExpression: `true`
- line 12:10, ConditionalExpression: `true`
- line 12:10, EqualityOperator: `status < 500`
- line 12:10, EqualityOperator: `status > 500`
- line 12:10, LogicalOperator: `status >= 500 && status < 600 || status !== 501`
- line 12:10, LogicalOperator: `status >= 500 || status < 600`
- line 12:27, ConditionalExpression: `true`
- line 12:27, EqualityOperator: `status <= 600`
- line 12:27, EqualityOperator: `status >= 600`
- line 12:43, ConditionalExpression: `true`
- line 12:43, EqualityOperator: `status === 501`
- line 17:7, ConditionalExpression: `false`
- line 17:7, ConditionalExpression: `false`
- line 17:7, LogicalOperator: `attempt < 1 && attempt > options.maxAttempts`
- line 17:22, ConditionalExpression: `false`
- line 17:53, BlockStatement: `{}`
- line 18:26, StringLiteral: ````
- line 20:10, MethodExpression: `Math.max(options.baseMs * 2 ** (attempt - 1), options.maxMs)`
- line 20:19, ArithmeticOperator: `options.baseMs / 2 ** (attempt - 1)`
- line 20:42, ArithmeticOperator: `attempt + 1`

## type-checks: surviving mutants

- line 11:7, ConditionalExpression: `false`
- line 11:7, ConditionalExpression: `false`
- line 11:7, ConditionalExpression: `true`
- line 11:7, EqualityOperator: `status !== 408`
- line 11:7, LogicalOperator: `status === 408 && status === 429`
- line 11:25, ConditionalExpression: `false`
- line 11:25, EqualityOperator: `status !== 429`
- line 11:48, BooleanLiteral: `false`
- line 12:10, ConditionalExpression: `false`
- line 12:10, ConditionalExpression: `true`
- line 12:10, ConditionalExpression: `true`
- line 12:10, ConditionalExpression: `true`
- line 12:10, EqualityOperator: `status < 500`
- line 12:10, EqualityOperator: `status > 500`
- line 12:10, LogicalOperator: `status >= 500 && status < 600 || status !== 501`
- line 12:10, LogicalOperator: `status >= 500 || status < 600`
- line 12:27, ConditionalExpression: `true`
- line 12:27, EqualityOperator: `status <= 600`
- line 12:27, EqualityOperator: `status >= 600`
- line 12:43, ConditionalExpression: `true`
- line 12:43, EqualityOperator: `status === 501`
- line 18:26, StringLiteral: ````
- line 20:10, MethodExpression: `Math.max(options.baseMs * 2 ** (attempt - 1), options.maxMs)`
- line 20:19, ArithmeticOperator: `options.baseMs / 2 ** (attempt - 1)`
- line 20:42, ArithmeticOperator: `attempt + 1`
