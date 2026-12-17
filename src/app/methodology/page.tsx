import type { Metadata } from "next";
import "@/ui/public.css";
import "@/ui/methodology.css";

export const metadata: Metadata = { title: "Methodology" };

export default function Methodology() {
  return (
    <div className="prose">
      <article className="prose-inner">
        <a className="back" href="/">
          ← SwipeSort
        </a>
        <h1>Methodology</h1>
        <p className="lede">How SwipeSort turns your comparisons into a ranking, how it picks the next pair, and where the estimates are uncertain.</p>

        <div className="callout">
          <p>
            <b>A small example.</b> You compare three books from a pile. You say A beats B, then B beats C. You never compared A with C, yet SwipeSort puts A first, B second and C third, because that order explains both answers. With only two answers it is far from sure of that order, so each item&apos;s range of possible ranks is wide. If you later say C beats A, the three answers form a loop. SwipeSort does not call that a mistake: it moves the three closer together and widens their ranges, because one reasonable explanation is that you like them about equally.
          </p>
        </div>

        <h2>What a rank means</h2>
        <p>
          SwipeSort gives each item in a pile (a book, movie, TV show or entry from your own list) a hidden score. A rank is that score&apos;s place in the pile: the best estimate of where the item stands today, given everything you have told SwipeSort. It is not a rating, and it says nothing about the item in general. Only differences between scores matter, so there is no meaningful scale to read off.
        </p>
        <p>
          An item is <b>ranked</b> once SwipeSort has any evidence about it: a comparison, a tier, a direct placement or a starting score. Items with none of these are <b>unranked</b> and do not appear in the ranking or the charts until you compare or place them. Excluding an item removes it from the fit and from the ranking, along with the comparisons that involve it. Restoring it brings that evidence back. Undo is recorded as its own step that cancels an earlier step, so nothing is rewritten.
        </p>
        <p>
          Every rank comes with a range. SwipeSort draws many plausible sets of scores that fit your answers and re-ranks the pile for each. The 5th and 95th percentiles of the ranks an item takes across those draws are its range, so an item ranked 12th with a range of 9 to 17 could reasonably be anywhere from 9th to 17th. The <b>top N chance</b> is the share of the draws in which the item finishes in your top N (10 by default).
        </p>

        <h2>How a comparison counts</h2>
        <p>
          When you pick one item over another, that is evidence the winner&apos;s score is higher. It is not proof: the model expects some answers to go against the scores. When the scores are equal, each item is chosen about 41% of the time and a tie about 17% of the time. If one item&apos;s score is 1.0 above the other&apos;s, it is chosen about 66% of the time, the other about 21% and a tie about 14%. A tie says the two are close. Skipping a pair adds no evidence and keeps that pair from coming back in the current round, and skipping one side keeps that item out of the rest of the round. Rounds are ten questions.
        </p>
        <p>
          Beating an item the scores already expect to lose says little; beating one expected to win says more. The more you compare, the more the evidence outweighs the starting assumptions. Those assumptions are weak: every item starts around the same score with a wide spread, unless you start from your star ratings or from another pile&apos;s scores, which shift an item&apos;s starting point modestly rather than fixing its place.
        </p>
        <p>
          Tiers and direct placements count as softer evidence. A tier says roughly where on the scale an item sits; a later comparison can disagree with it, and only your latest tier for an item is used. Moving an item to a position in the ranking nudges its score toward its new neighbours, but the items it jumped are not recorded as wins or losses. Until you make another comparison, SwipeSort shows your hand-set order as you left it.
        </p>
        <details>
          <summary>The math</summary>
          <p>Each item has a score θ. For a comparison of A and B, let d = θ_A − θ_B and σ be the logistic function. The model is an ordered logistic: a win, a tie and a loss in order, with a tie region of half-width 0.35.</p>
          <code className="formula">{`P(A wins) = σ(d − 0.35)
P(B wins) = σ(−d − 0.35)
P(tie)    = 1 − P(A wins) − P(B wins)`}</code>
          <p>Before any evidence, each score has a normal prior with mean 0 and standard deviation 1.5. Optional starting scores replace the mean and leave the standard deviation alone:</p>
          <ul>
            <li>A star rating r (above zero) sets the mean to 0.6 × (r − 3.5), limited to −1 to 1. Trakt ratings, which run from 1 to 10, are normalized to the 5-point scale (divided by 2) before they are used as an optional starting score.</li>
            <li>A score copied from another pile (centered) sets the mean to half of that score, limited to −1 to 1.</li>
          </ul>
          <p>
            A declared tier is an ordinal-logistic term on the score with boundaries at −1.6 (F|D), −0.8 (D|C), 0 (C|B), 0.8 (B|A) and 1.6 (A|S) and a scale of 0.55, so a tier makes the matching band likely without ruling out its neighbours. A direct placement adds a normal target for the score with standard deviation 0.6. The target is placed between the new neighbours&apos; scores, or 0.6 beyond the ends, limited to ±3. With no information to anchor it, such as a ranking where every score is still equal, it comes from the position&apos;s normal quantile.
          </p>
          <p>
            The scores shown are the single most probable set (the MAP estimate), found by Newton&apos;s method. Uncertainty comes from a Gaussian (Laplace) approximation around that point: a normal distribution whose spread follows the curvature of the evidence there. Display ranges and top N chances use 256 draws from it, which keeps their percentiles approximate. Planning the next pair uses 64.
          </p>
        </details>

        <h2>How we choose the next pair</h2>
        <p>
          SwipeSort asks the question whose answer it is least sure of. For a candidate pair it measures expected information gain: across up to 64 plausible score sets, the entropy of the average prediction minus the average entropy of the individual predictions. A pair whose result is uncertain and whose uncertainty comes from not knowing the scores yet scores high. A pair with a clear answer, or one that is simply a coin flip whatever the scores are, scores low.
        </p>
        <p>
          Checking every pair would be too slow for a large pile, so SwipeSort scores up to 512 candidates: items near each other in rank, the least-compared items against their neighbours and random items, plus random pairs. In small piles, or when few pairs are left, it checks every pair. The best candidate is not guaranteed to be the best pair in the pile. Pairs asked earlier in a round and skipped items are never offered, and the previous pair&apos;s items are avoided when a fresh pair exists.
        </p>
        <p>
          <b>Keeping a winner.</b> In Continue rounds, the item you just picked stays on the same side of the screen while its best new matchup is worth at least 90% of the best fresh pair&apos;s expected information gain. The comparison is inclusive: if the best fresh pair offers 0.20 and the winner&apos;s best matchup offers 0.18, the winner stays, because 0.18 is exactly 90% of 0.20. There is no cap on a streak, and a winner gets no bonus. Once a fresh pair is better by more than 10%, you get the fresh pair, and a challenger that wins becomes the item that stays. A tie, a skip, a change to tiers or placements, or the end of the round clears it, and the winner is only kept within the same round of ten questions. Every fifth question still favours the least-compared items, and a kept winner has to pass that check like any other pair. Top N, Focus and Quick tier do not use this rule, because they are after something other than overall ranking: Top N concentrates on items near your cutoff, Focus compares one item you chose against others, and Quick tier has you place items one at a time instead of comparing.
        </p>
        <p>
          Why the 90%? Seeing the same item again may be quicker, since you have just thought about it. That is a hypothesis; SwipeSort does not time your answers or track you. A pair worth 90% as much has to take at least 10% less time to break even, and a familiar item could also nudge you toward the item you just picked. SwipeSort benchmarks the rule on simulated readers only. Those results do not show how people behave.
        </p>

        <h2>Why ranks move</h2>
        <p>
          A comparison raises the winner&apos;s score and lowers the loser&apos;s, but the effect spreads: an item that has beaten the winner or lost to the loser shifts as well, so items you did not touch can change rank. Early answers move ranks a lot because there is little else to go on; later answers move them less. Items near each other in score swap places easily, which is why the middle of a ranking changes more than the top.
        </p>
        <p>
          Tiers, direct placements, exclusions, restorations and undo move ranks too, and undoing a decision removes its effect from the fit entirely. If you move an item by hand and then compare, the next fit decides the order again, based on all the evidence including the move.
        </p>

        <h2>How to read the charts</h2>
        <ul>
          <li>
            <b>Rank history</b> shows where items stood after each of your decisions, not on each date. SwipeSort replays your decisions one at a time, with today&apos;s pile membership and starting scores, and ranks the pile after each. Imports from Hardcover cannot be reconstructed from the log, so this is a replay of your decisions, not a record of old snapshots. Ties, tiers, placements, exclusions, restorations and undo each count as a decision, and skips do not. A long history is sampled to 32 evenly spaced decisions that always include the first and last, so movement between two points may span several decisions. An item has no rank before it has evidence, and a gap in a line means the item was out of the ranking then. The last point matches the Ranking view.
          </li>
          <li>
            <b>Rank uncertainty</b> plots each item by how many comparisons it has had and how wide its range is. Items with few comparisons and wide ranges are where another question helps most.
          </li>
          <li>
            <b>Top N chances</b> shows each item&apos;s chance of finishing in your top N, and where it is still open.
          </li>
          <li>
            <b>Comparison loops</b> list cycles in your answers (A beats B, B beats C, C beats A). A loop signals items that are close or tastes that depend on mood, not an error.
          </li>
          <li>
            <b>Rank ranges</b> show the 5th to 95th percentile of each item&apos;s rank, with its best single guess as a dot.
          </li>
        </ul>
        <p>
          The model assumes one scale of &quot;how much you like it&quot; for every item and treats each answer as independent. Real preferences depend on mood, on what you compared an item with and on how well you remember it, and none of that is modeled. The ranges describe uncertainty within this model and do not show that the model fits you. Treat the ranking as a record of the answers you gave, summarized sensibly.
        </p>

        <p className="stamp">
          See also the <a href="/privacy">privacy notes</a>.
        </p>
      </article>
    </div>
  );
}
