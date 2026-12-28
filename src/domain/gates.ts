// Sources that are built but may not be used until whoever runs the server confirms the right to.
// `next.config.ts` turns the answer into SWIPESORT_SOURCES when it builds, so the server and the browser
// agree on it; the server asks again before it calls the service.

/** The gated sources these settings open. Last.fm needs its key and an explicit confirmation (README, Last.fm). */
export const openSources = (env: Record<string, string | undefined>): string[] => (env.LASTFM_API_KEY?.trim() && env.LASTFM_RIGHTS_CONFIRMED === "1" ? ["lastfm"] : []);
