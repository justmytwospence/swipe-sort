// Sources that exist only on a server set up for them. `next.config.ts` turns the answer into
// SWIPESORT_SOURCES when it builds, so the server and the browser agree on it without the browser seeing
// a key; the server asks again before it calls the service.

/** The gated sources these settings open. Last.fm needs its API key (README, Last.fm). */
export const openSources = (env: Record<string, string | undefined>): string[] => (env.LASTFM_API_KEY?.trim() ? ["lastfm"] : []);
