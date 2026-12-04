this the readme so readme to read

GOOGLE ACCOUNTS AND SAVED PLAYER PROFILES
Google sign-in links a player's game profile to Google's stable account ID. The game stores a solo coin wallet, lifetime coins earned, unlocked weapons, weapon levels, best wave, best score, Battle Royale kills, deaths, wins, best Royale kills, and K/D in `data/profiles.json` on this server. Existing browser records are merged into the signed-in profile, keeping the higher value. It does not store Google passwords or email addresses. Coins are awarded by collecting solo drops and are spent on persistent solo weapon unlocks and upgrades. Battle Royale K/D counts Battle Royale eliminations and deaths.

SET UP GOOGLE SIGN-IN LOCALLY
1. In Google Cloud Console, create an OAuth client ID for a Web application. Add `http://localhost:3000` as an authorized JavaScript origin and `http://localhost:3000/api/auth/google` as an authorized redirect URI.
2. Copy `.env.example` to `.env` and put the Web client ID in `GOOGLE_CLIENT_ID`.
3. Restart the game with `npm start`, then refresh `http://localhost:3000` and choose **Sign in with Google**.
4. If Google's consent screen is in testing mode, add each test player's Google account as a test user in the OAuth consent configuration.

HOSTING NOTES
Use HTTPS for a public site and set `GOOGLE_CLIENT_ID` to the same Web client ID. Set `SESSION_SECRET` to a long random value. Keep `.env` and the `data` folder private and excluded from source control. The server needs a persistent disk for `data/profiles.json`; use a single server instance unless profile storage is moved to a shared database. Google verifies the sign-in token on the server before creating a signed, HttpOnly session cookie.

The game reports match events from the browser, so these saved progression values are not cheat-proof. A competitive public release should also validate rewards and match results on the game server.
