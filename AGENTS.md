# SwipeSort

Rank books, movies, TV and imported lists with head-to-head comparisons. Next.js 16, React 19, TypeScript, Postgres, pnpm, Vitest. See README.md for architecture and setup.

## Branches and releases

- `dev` is the default branch and where work happens; the main checkout (`~/Projects/swipe-sort`) stays on `dev`. `dev` is staging (`staging.swipesort.net`), `main` is production (`swipesort.net`). Both deploy automatically on Vercel when pushed; no other branch deploys.
- Cut feature branches from `dev` with a bare slug (`pwa`, not `feature/pwa`). Open pull requests into `dev`, with `Closes #N` in the body (the issue closes when it lands on `dev`, i.e. on staging; it reaches production at the next release).
- Never push to `main` except the release fast-forward: `git push origin dev:main`, once CI is green on that commit.
- `dev` may be tidied with `git push --force-with-lease` before a release; `main` never.
- CI (`.github/workflows/ci.yml`) runs typecheck, tests and build on every pull request and on pushes to `main` and `dev`; both branches require it.

## Database

- Migrations are additive `db/NNN_*.sql` files, applied in order. They run in the Vercel build (`pnpm vercel-build`) against that environment's database before `next build`, so a merge to `dev` migrates staging and a release migrates production.
- Never edit an applied migration; add a new one. Old builds must keep working against the newer schema (that is what makes rollback safe).

## Platforms

Desktop, mobile web, the PWA and the native apps share one web core. Read `docs/platforms.md` before adding breakpoints, device checks, gestures or native features: layout follows size classes, affordances follow input capability, and only `src/client/native.ts` knows the platform.

## Testing on a phone

When an iOS change is ready to test, put it on TestFlight; don't stop at simulator screenshots and ask first. Merging to `dev` uploads SwipeSort Staging automatically when `ios/**` changes (`.github/workflows/ios.yml`); for web-only changes the installed app picks them up from staging on next launch. Check screens in the simulator before merging, then ship the build and say which build number to install.

## Working here

- Run `pnpm typecheck` and `pnpm test` before pushing.
- Never run `pnpm build` or `pnpm typecheck` in the main checkout (`~/Projects/swipe-sort`): the local app serves from its `.next`. Build in your worktree or a copy.
- `PORT=3101 pnpm test:app` runs the app against stub Hardcover and Trakt with a throwaway database.
- User-facing language says "pile", never "shelf" (internal names keep `shelf`).
- Don't touch Vercel settings, production or staging data from a feature branch.
