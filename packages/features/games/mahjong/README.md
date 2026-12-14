# Mahjong — #316

Invite-only four-player mahjong for local authenticated users. Presentation uses upstream
PR #13112; rules/progression use the `/four-player` export of **@aqz/fever-majiang-core 1.0.0**.
This entry point forwards **@kobalab/majiang-core 1.4.1**, preserving the existing rules and
replay format. The package root is for three players and is not interchangeable.

## Initial product policy

- Same-server invited four humans; no CPU, public matchmaking, federation, stakes, public rankings or spectators. Finished games show the four participants their final places
  and scores, breaking ties in initial-dealer order. Aborted games have no placements.
- All four must confirm the displayed rules before dealing. Any invitee can decline and cancel a waiting room.
  Any participant may also explicitly abort a started, unrated game after a confirmation dialog.
  This ends play for all four without assigning a winner; it cannot be resumed.
- `9k-invite-v1` explicitly records **every** core rule in `shared/rules.ts`: East–South,
  25,000 initial / 30,000 return points, 20/10/-10/-20 placement points, one red five per suit,
  open tanyao, no kuikae, double ron (triple ron aborts), tenpai dealer repeat, bankruptcy,
  all-last stop, sudden-death extension, abortive draws and nagashi mangan. The file lists all
  riichi, kan, yakuman and fu options; tests compare the complete pinned upstream profile.
  The 30,000 return threshold is hard-coded in core 1.4.1, not an invented configurable rule.
- The room creator chooses fast (15/5/6 seconds), standard (30/8/10, default), relaxed
  (60/15/20), or unlimited (no automatic timeout), in discard/reaction/result order. Timeout chooses
  the last **offered legal discard** (normally tsumogiri; after a call, the last legal discard),
  passes reactions and acknowledges results. It never declares riichi, wins or calls a meld
  for an absent player. Declining a win has core's normal furiten consequences.
- Polling every 2 seconds replaces streaming in this first version. The first authenticated
  participant request after a deadline processes that phase once. With everyone disconnected,
  the room is dormant; reconnect expires the pending phase and gives the next phase its full
  deadline. Restart never extends an already persisted deadline.
- Three active rooms per creator, creation rate 5/minute. Cancellation/abortion immediately
  frees a creator slot, including abandoned games with everyone disconnected. Private journals
  remain stored; no automatic expiry deletes or finishes an active game. No public result/paipu endpoint.

## Private engine and persistence

`backend/engine.ts` runs core synchronously with no core timers or network callbacks.
Every hand receives a stored cryptographically shuffled wall; `kaiju` receives a separately
selected crypto-random dealer. The default `Shan` constructor is never called. Its 1.4.1
constructor fields are initialized explicitly with the pinned prototype; updates require
conformance tests. No global Math.random override is used in production.

`mahjong_room.state` stores a private versioned journal (dealer, every original wall, accepted
four-player reply batches), current phase, ready state, private per-player projections and the
last 64 operation receipts. A new engine replays this journal when advancing a phase, preserving
furiten/riichi/kan state through the real core. Polls reuse cached projections. A future engine
upgrade must retain a v1 reader until existing rooms finish; it must not silently reinterpret
old journals. Long-game replay cost and retention require measurement before public matchmaking.

Every access uses a PostgreSQL `FOR UPDATE` transaction. Different workers therefore share a
single writer per room. An action, its receipt and phase transition commit atomically; database
failure rolls back all of them. A matching request ID retries without applying twice; a different
request for an already answered or stale phase is rejected. After the 64-receipt window, old retries
are stale rather than duplicated. Server-generated legal menus are the only accepted actions.
Cancellation takes the same row lock, retires the phase without running timeout actions, and is
idempotent. Racing actions either commit before cancellation or are rejected after it; finished
games cannot be cancelled. All participants observe the terminal cancelled state on their next poll,
with no outstanding actions or winner. Ready/timeout requests cannot restart it.
Late/invalid input is never interpreted as the core's fallback. Timeout advances commit even when
the accompanying late action is rejected.

Only named participants may query a room. `projectRoom` is the sole public projection: it sends
only that user's hand and legal actions, copied public rivers/melds/scores, and sanitized result
names/points. The wall, other hands, ura indicators, raw model/messages, journal and `_paipu` are
never returned, including after termination. API credentials determine identity, never request
body seat/user IDs. No stream broadcasts or spectator channels are registered. Unknown rooms and
nonmember requests share the same error. Room creation checks local/live users and blocks involving
the inviter; readiness checks blocks involving the readying participant so invitation creation
does not expose third-party block relationships.
The owner's account deletion cascades room deletion; general room-retention policy is future work.

## Routes and UI

`/mahjong` lists up to 30 participant rooms, prioritizing active rooms and the creator's own
occupied slots before other invitations/history, and creates invitations; `/mahjong/:roomId`
shows readiness, all rule settings, seats, concealed tile counts, dora, rivers, melds, scores,
legal actions and remaining time. The default table places the viewer below the other seats and
allows direct discard from the hand. List mode keeps the separate discard menu. The layout
picker remembers the choice in the browser and does not affect other players or the room.
Existing game URLs and DI identities are unchanged. Six authenticated `mahjong/*` POST endpoints
are composed through the games API host; SDK routing is generated from portable contracts.
Delegated applications need `read:mahjong` for room listings and match state, and
`write:mahjong` for creation, preparation, cancellation and moves (which return their
resulting room view). The normal signed-in browser session is unchanged.

## Upstream sources and licenses

- Four-player entry: [@aqz/fever-majiang-core 1.0.0](https://www.npmjs.com/package/@aqz/fever-majiang-core/v/1.0.0), MIT.
- Engine: [kobalab/majiang-core 1.4.1](https://github.com/kobalab/majiang-core/tree/7e964296dd8eb5ff5a32f8182acdc6a0c2a81cbb), MIT, Satoshi Kobayashi.
- Display: [Misskey PR #13112](https://github.com/misskey-dev/misskey/pull/13112), pinned
  `03971bf98681c986991e13a8b5c11c5475bbeff3`, AGPL-3.0-only, syuilo and misskey-project.
  `frontend/components/Tile.vue` adapts `hand-tiles.vue`'s layered tile presentation.
  `Table.vue` adapts the felt/seat presentation for the new DTO. The 37 face images are copied
  unchanged from that commit's `packages/frontend/assets/mahjong/tiles`; see their provenance file.
  No upstream game engine, sounds or unrelated artwork is imported.

## Validation

Core conformance tests reproduce delayed callback contamination, four-reply waiting and illegal
input fallback; these are integration constraints, not reports of defects in existing 9k.
Room tests exercise consent, secrecy, expiry, riichi/kan/ron/tsumo/chi/pon menus, idempotency
and deterministic complete multi-hand journal replay. PostgreSQL integration tests use `MAHJONG_TEST_SOCKET` in a dedicated disposable
cluster and cover migration up/down/up, cross-worker concurrency, API authentication and recovery.
Never point that fixture at a shared database. Development verification uses the shared validation
lock and isolated dependencies. Browser harnesses use only synthetic users and a private test DB.
