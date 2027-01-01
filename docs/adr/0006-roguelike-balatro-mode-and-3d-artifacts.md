# ADR 0006: Dual Game Modes — Competitive 1v1 and Balatro-Style Roguelike with 3D Artifacts

- **Status:** Accepted
- **Date:** 2027-01-01
- **Context:** Dream Pool 3D currently supports a turn-based 1v1 competitive duel (`P1 vs P2 AI` in `PLAY` and `P1 vs P2` P2P WebRTC in `ONLINE`). To add deep solo replayability that matches the surreal liminal/dreamcore identity without losing the tactile 3D billiard loop, we are introducing a second core mode inspired by *Balatro* deck-building progression.

## Decision

### 1. Dual Top-Level Game Modes
The main menu keeps a minimal VCR OSD vertical list:
- `PLAY` — existing competitive 1v1 duel against `P2 AI` across `CH01–CH10`.
- `ROGUELIKE` — new solo run-based score-attack mode starting at `Ante 1 / Blind 1`.
- `ONLINE` — existing P2P WebRTC 1v1 duel.
- `CHANNELS` — channel selector for competitive play.

### 2. Ante / Blind Round Structure & Win/Loss Conditions
- A run progresses through escalating **Antes**, each containing **3 Blinds (Rounds)**: Small Blind, Big Blind, and Boss Blind.
- Each Blind picks a table geometry (`CH01–CH10`) with a procedural environment seed and an escalating **Target Score**.
- Each Blind grants a finite number of **Shots** (analogous to *Hands* in *Balatro*).
- **Win condition:** Reach or exceed the Blind's `Target Score` before Shots run out. Clearing all object balls early awards a table-clear bonus and either respawns a fresh rack (while Shots remain) to farm more score or lets the player cash out immediately when target score is already met.
- **Loss condition:** Run out of Shots while `Current Score < Target Score`.
- **Scratch (Cue Ball Foul):** Triggers the existing `0.5s` VHS pause + synchronized rewind (`REW`), consumes the Shot, and yields `0` points with no multiplier (preserving flow without instant run-ending frustration).

### 3. `CHIPS × MULT` Scoring Formula
Every resolved shot calculates its score in two stages, displayed in a compact VCR OSD readout inside the WebGL VHS shader:
$$\text{Shot Score} = \text{Total Chips} \times \text{Total Mult}$$
- **Base Chips:** Awarded per object ball pocketed during the shot (e.g., ball value / tier).
- **Trick & Combo Modifiers (additive `+Mult` and multiplicative `×Mult`):**
  - Bank shot (rail contact before pocket)
  - Carom / Combination shot (pocketed via another object ball)
  - Multi-pocket shot (`2+` object balls pocketed in a single shot)
  - Consecutive scoring streak across shots
  - Active **3D Artifact** triggers (evaluated in left-to-right rim slot order)

### 4. Economy & Post-Round Liminal Shop
After clearing a Blind, the camera shifts smoothly to the tiled table rim serving as a **3D Liminal Shop**:
- **Currency (`$`):** Earned from clearing the Blind (base payout) + bonus per unused Shot + **Interest** on banked `$` (capped per round, matching *Balatro*'s pacing).
- **Shop Offers:** 3 random items presented directly on the table/rim with minimal VCR selection labels.
- **Reroll:** Player can spend `$` to reroll the 3 shop offers (escalating cost within a visit).
- **Active Artifact Slots:** Hard cap of **5** passive artifacts. Artifacts can be sold back for partial `$` to make room for synergies.
- **Consumables:** Single-use items triggered before a shot (or auto-consumed for the next shot/round).

### 5. Diegetic 3D Artifacts on the Table Rim
Instead of flat 2D card icons floating in a menu, owned **Artifacts** and **Shop Offers** are **real 3D meshes** resting physically on the monolithic basin rim (or beside drains) during both the Shop and active play, inheriting the exact scene lighting, shadows, and WebGL VHS post-processing.

### 6. Rarity Tiers & MVP Item Registry (10–12 Items)
Artifacts use three rarity tiers (`Common`, `Uncommon`, `Rare`) to pace power spikes:

**Passive Artifacts (8):**
1. **Scissors (`Common`)** — Spawns extra duplicate object balls on the rack each Blind, increasing pocket probability and multi-pocket score ceiling.
2. **Cigarettes (`Uncommon`)** — Sacrifices 1 Shot capacity per Blind in exchange for a large permanent `+Mult` bonus.
3. **Soggy Chalk (`Common`)** — Adds flat `+Chips` to every pocketed ball.
4. **Brass Ashtray (`Common`)** — Grants bonus `+Mult` for bank shots off the basin rails.
5. **Cracked Mirror (`Uncommon`)** — Grants `×Mult` on carom/combination shots where an object ball knocks another ball into a drain.
6. **Coin Purse (`Common`)** — Increases post-Blind payout and interest cap.
7. **Twin Cue (`Rare`)** — Duplicates the white cue ball into a synchronized side-by-side pair. Both cue balls fire simultaneously along the cue stick's aim vector (with subtle parallel separation); both can pocket balls and trigger combos.
8. **Drain Magnet (`Rare`)** — Grants **One-Touch Drain** energy (default: `1` charge per shot). The first object ball touched by a cue ball smoothly curves and homes into the nearest drain pocket. Additional shop upgrades/consumables can grant extra charges per shot.

**Consumables (3–4):**
1. **Matches (`Common`)** — Restores `+2` Shots in the current Blind (or adds bonus energy to the current shot).
2. **Melting Candle (`Uncommon`)** — Doubles the `×Mult` of the very next scoring shot.
3. **Glass Marble (`Uncommon`)** — Adds extra high-value ghost/gold object balls to the current table rack.
4. **Magnet Coil (`Rare`)** — Grants `+2` temporary One-Touch Drain charges for the next shot.

### 7. Boss Blind Modifiers (4 for MVP)
Every 3rd Blind of an Ante is a **Boss Blind** applying one rule modifier:
1. **Blindfold (`NO AIM GUIDE`)** — Disables the dotted aim line and ghost-ball preview.
2. **Flooded Tile (`SLICK FLOOR`)** — Drastically lowers table friction (slippery wet porcelain physics).
3. **Sealed Drain (`BLOCKED POCKET`)** — Physically seals one or more drain pockets for the round.
4. **Dead Tape (`HALF SHOTS`)** — Tighter Shot budget paired with higher payout on clear.

## Consequences
- **Positive:**
  - Deep, replayable *Balatro*-inspired loop that builds naturally on existing physics (`stepPhysics`), procedural Poolrooms/liminal generation, and VHS rewind.
  - Diegetic 3D artifacts on the wet tiled rim reinforce the dreamcore/liminal aesthetic far better than flat UI cards.
  - Clean separation between competitive mode (`PLAY` / `ONLINE`) and `ROGUELIKE` via a dedicated state/registry module.
- **Trade-offs / Risks:**
  - `Twin Cue` requires supporting multiple `isCue` balls in `physics.ts`, aim preview, scratch rewind, and camera focus (currently assuming a single cue ball via `balls.find(b => b.isCue)`).
  - `Drain Magnet` needs gentle per-substep homing steering in `stepPhysics` so balls curve cleanly into drains without tunneling through rails.
  - 3D artifact meshes must be positioned along the basin rim safely clear of the camera line and cue stick swing.
