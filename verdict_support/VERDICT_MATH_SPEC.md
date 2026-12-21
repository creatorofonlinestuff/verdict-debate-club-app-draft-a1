# Verdict Math Spec

Exact definitions for the sixteen analytical models behind the Arena, Flow Lab,
Dossier and Tournament Command Center. TypeScript engines live in
`verdict_support/src/lib/models/` (plus `src/lib/dung.ts`); the Python mirrors
live in `verdict_support/python/verdict_math.py` and are parity-tested against
fixtures generated from the TypeScript output.

A framework is `AF = (A, R)` with arguments `A` and attacks `R ⊆ A × A`.

## 1. Dung semantics

For a set `S ⊆ A`:

- `S` is **conflict-free** iff no `a, b ∈ S` with `(a, b) ∈ R`.
- `S` attacks `x` iff `∃ a ∈ S : (a, x) ∈ R`.
- `S` defends `x` iff every attacker of `x` is attacked by `S`.
- `S` is **admissible** iff conflict-free and `S` defends every member.

The characteristic function is `F(S) = S ∪ {x : S defends x}`.

| Semantics | Definition |
| --- | --- |
| Grounded | least fixed point of `F` (unique, sceptical) |
| Complete | `S` admissible and `F(S) = S` |
| Preferred | maximal complete sets |
| Stable | complete with no undecided argument (`∀x: x ∈ S ∨ S attacks x`) |
| Semi-stable | complete maximising `S ∪ attacked(S)` (minimising UNDECIDED), unique |

Labellings are IN / OUT / UNDECIDED with IN admissible, OUT exactly the arguments attacked by IN, and UNDECIDED the rest. Exact `2^n` enumeration is capped at 16 arguments; beyond that the grounded extension is returned and marked non-exact.

## 2. Value-Based Argumentation (VAF)

Each argument has a terminal value; an audience holds a total order over values
(index 0 = most preferred). An attack `(a, b)` succeeds for audience `u` iff

```
rank_u(value(a)) ≤ rank_u(value(b))
```

The audience-filtered attack relation is then solved with the Dung semantics
above, modelling how different judges' value hierarchies change the winner.

## 3. Bayesian impact calculus

An impact chain has probabilities `P_link`, `P_internal`, `P_brink`, magnitude
`M` and timeframe `T` years:

```
P(chain)  = P_link · P_internal · P_brink
U(chain)  = P(chain) · M / √T
```

A rebuttal with likelihood ratio `λ` updates one link in log-odds space:

```
logit(p') = logit(p) + ln λ ,   logit(p) = ln(p / (1 − p))
```

Comparisons rank by `U`; ties (< 0.5 utility) are reported as ties. The flip
point searches the smallest `λ` on each link that reverses the comparison.

## 4. Structural importance

PageRank over the attack graph with damping `d = 0.85`:

```
PR(x) = (1 − d)/N + d · ( Σ_{y → x} PR(y)/outdeg(y) + dangling/N )
```

Betweenness uses Brandes' algorithm on unweighted directed paths. A bottleneck
score combines normalised betweenness (0.55), normalised PageRank (0.25) and
grounded-extension loss when the argument is removed (0.20).

## 5. Contradiction and fallacy detection

Statements from the same side are compared with cosine similarity over content
terms. A knifing candidate needs similarity ≥ 0.30, one shared content term of
length > 4, and opposite polarity (a negation word versus a normative word).
Fallacy patterns are deterministic regex + structure checks (false dichotomy,
strawman, circular warrant via 4-gram overlap, moving goalposts, hasty
generalisation, slippery slope, appeal to popularity).

## 6. Multi-team ratings (Plackett-Luce)

For a ranked room `(t_1 ≻ … ≻ t_k)` with performance scale `s = 3`:

```
P(t_i wins the remaining field) = exp(μ_i / s) / Σ_{j≥i} exp(μ_j / s)
μ_i' = μ_i + lr · (1[i = leader] − P_i) · s · (σ_i / (25/3))
σ_i' = max(0.8, σ_i · shrink)
```

`lr = 0.2`, `shrink = 0.97`. Glicko-2 remains the 1v1 engine in `tournament.ts`.

## 7. Weighted pairing

Pairing cost for teams `a, b`:

```
cost = 10·|power(a) − power(b)| + 120·rematch + 60·sameSchool + 30·sameSideNeed
```

Solved exactly by bitmask DP for even fields ≤ 16 (greedy + 2-opt above), with
an odd field giving the bye to the lowest-power team without a previous bye.

## 8. Many-Facet Rasch Measurement

For judge severity `β_j` and speaker ability `θ_i` with observed score `x_ij`:

```
x_ij = θ_i + β_j + ε_ij
θ_i = mean_j(x_ij − β_j)      β_j = mean_i(x_ij − θ_i)
```

Alternating least squares with the identification `Σβ = 0`. Outfit is the mean
squared standardised residual; infit clips residuals to ±2 first. Severity > 0
means lenient, < 0 means strict.

## 9. Bradley-Terry-Luce side bias

```
P(prop wins) = σ(γ + θ_prop − θ_opp)
```

Fitted by gradient descent (`lr = 0.05`, 500 iterations, L2 `0.01`,
`θ` centred). `γ > 0` means a proposition edge; `|γ| < 0.15` with a prop win
rate between 40 % and 60 % is treated as balanced. Per-motion win rates flag
one-sided motions after at least 3 results.

## 10. Minimax / Nash

Two-player zero-sum payoff `M`. Fictitious play with smooth best responses:

```
row: argmax softmax(M · q / τ)      col: argmin softmax(−pᵀM / τ)
τ(t) = max(0.005, 0.5 / √(t + 1))
```

The average strategies converge to the value `v = pᵀMq`. Prep allocation
multiplies the row equilibrium by the time budget; POI advice compares expected
accept vs decline payoffs.

## 11. Clash divergence

Term distributions `p`, `q` over the shared vocabulary, smoothed by
`0.5/|V|`:

```
M = (p + q)/2
D_JS(p ‖ q) = ½ D_KL(p ‖ M) + ½ D_KL(q ‖ M)   (base 2)
responsiveness = max(0, 1 − √D_JS)
```

`≥ 0.55` is squarely engaged, `≥ 0.30` partial clash, otherwise talking past.
BM25 (`k1 = 1.5`, `b = 0.75`) ranks the opposing documents for retrieval.

## 12. Readability and cadence

```
Flesch reading ease = 206.835 − 1.015·(words/sentences) − 84.6·(syllables/words)
Flesch-Kincaid grade = 0.39·(words/sentences) + 11.8·(syllables/words) − 15.59
```

Clause depth = 1 + subordinators + ⌊commas/2⌋ per sentence. Lexical diversity is
the mean segmental TTR over 50-token windows (MTLD-style). The 0–100 cadence
score weights reading ease (0.35), depth (0.25), diversity (0.25) and detected
anaphora/parallelism (0.15).

## 13. Prosody

RMS energy per frame, then the normalised square difference function (NSDF):

```
n(τ) = 2 Σ x[t]·x[t+τ] / Σ (x[t]² + x[t+τ]²)
```

The best peak (parabolic refinement) between 70–400 Hz gives `F0`. Monotone
risk uses the coefficient of variation of voiced `F0`: `< 0.08` high risk,
`< 0.16` moderate, otherwise low.

## 14. AI sparring

The prompt is grounded in the motion, the current flow claims and the last 8
turns. The system instruction forbids invented statistics, studies, quotations
or sources and requires three counter-cases (Claim → Warrant → Impact), two
POIs and one extension. The deterministic offline cases use the same flow text.

## 15. Criterion-referenced rubric

Components from transcript and telemetry: content (survival, clash, weighing,
mechanism, cadence), style (pace band, pitch variance, fillers, cadence),
strategy (survival, clash, weighing). Totals:

- WSDC: `0.4·content + 0.4·style + 0.2·strategy`
- BP: `0.5·matter + 0.25·manner + 0.25·method`
- MYP: mean of criteria A–D

Speaker-point conversion: WSDC `60 + 0.2·total`, BP `50 + 0.5·total`.

## 16. Information-theoretic novelty

Shannon entropy in bits per content token:

```
H(X) = − Σ p(x) log2 p(x)
H(S_t | S_<t) ≈ H(S_t) · (1 − bigram overlap with earlier speeches)
novelty = H(S_t | S_<t) / H(S_t)
```

`≥ 0.65` is a fresh extension, `≥ 0.35` some re-hashing, otherwise mostly
repetitive. Cross-entropy of one speech under another's distribution exposes
talking past.

## 17. TrueSkill-2 Expectation Propagation

Each speaker is a Gaussian skill `s_i ~ N(μ_i, σ_i²)`. A team performance is

```
T_t = Σ_i w_i (s_i + ε_i) ,   ε_i ~ N(0, β²)
Var(T_t) = Σ_i w_i²(σ_i² + β²) + 2 Σ_{i<j} w_i w_j ρ_ij β²
```

so a positively correlated squad is *less* certain than the sum of its members.
Each ranked pair contributes a probit factor on `d = T_a − T_b` (a draw is the
interval `|d| < ε`), matched to its first two moments (`v`, `w`):

```
c² = Var_a + Var_b + noise²
t  = (μ_a − μ_b)/c
v  = φ(t)/Φ(t),           w = v(v + t)          (win)
μ_a' = μ_a + Var_a/c · v,  μ_b' = μ_b − Var_b/c · v
σ_a'² = σ_a²(1 − σ_a²/c² · w)
```

Messages are kept per pair factor, cavities are the marginal minus that
message, and damping `0.8` is applied until the means move less than `1e-6`.
The draw factor is integrated as an interval by Simpson quadrature so equal
teams stay exactly equal. Between rounds, `σ² ← σ² + τ²·elapsed` re-opens
uncertainty; the display rating is `μ − 3σ`.

## 18. Double-blind ballot seal

For round secret `k` and round id `r`, `salt = SHA-256(k | r)`. Speaker aliases
are `Debater-<letter><digit>` drawn from the salted digest, teams are
`Prop-7X` / `Opp-7X`; collisions are resolved deterministically. The mapping is
sealed as

```
sealed = mapping XOR SHA-256(salt | stream | counter)...
commit = SHA-256(salt | commit | mapping)
```

Only the sealed blob, the commitment and the alias cards are public. The
mapping opens only when the round is locked and only with a secret that
reproduces the commitment; each ballot carries its own commitment over the
canonical ballot payload.

## 19. Independent peer-review appeals

A contested ballot is screened for conflicts (same school or club, coach,
prior round, declared conflict, the original judge). The surviving panel ranks
`uphold / recalibrate / rejudge`. Judge reliability is the Dawid-Skene
confusion-matrix diagonal, turned into ballot multiplicity `1 + 4r`, then
aggregated with Schulze beatpaths: the Condorcet winner is the remedy, and a
cycle is reported as its Smith set. A recalibration is only material when the
robust Huber consensus of the panel's proposed scores differs from the original
by at least the materiality threshold.

## Parity

`python_tests/test_verdict_math.py` loads `math_parity_fixture.json`, generated
from the TypeScript engines, and compares the Python mirrors for Dung
extensions, VAF grounding, impact utility, JS divergence, entropy/novelty,
Plackett-Luce, MFRM severity, BTL side bias and the minimax value.
