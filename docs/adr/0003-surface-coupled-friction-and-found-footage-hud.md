# ADR 0003: Surface-Coupled Friction, Vintage Materials, and Found-Footage HUD

## Status
Accepted

## Context
In classic NES Lunar Pool, friction is a memorable signature mechanic. In a liminal-space setting, linking default friction to the physical surface makes each biome tactile. Similarly, replacing neon cyberpunk HUD chrome and sci-fi balls with camcorder found-footage framing and vintage porcelain/wood materials unifies the entire presentation.

## Decision
1. **Surface-Coupled Default Friction:**
   - Entering a stage sets friction to the zone's material default:
     - Stage 1 (`БАСЕЙН // POOLROOMS` entry deck): **`0.90`** (moderately smooth damp tile so first shots feel controllable, not chaotic).
     - Stages 2 & 6 (flooded Poolrooms tile): **`0.48`** (`ЛІД` — slippery wet ceramic).
     - Stages 3 & 4 (Level 0 damp carpet): **`1.55–1.72`** (`ВАЖКИЙ` — heavy soggy carpet drag).
     - Stages 5, 7, 8, 9 (Mall terrazzo, Parking concrete, White Corridor): **`0.92–1.15`** (`КЛАСИКА`).
     - Stage 10 (Dreamcore Sky): **`0.72`** (dreamy low-drag floaty glide).
   - Players can always override friction manually at any time via presets (`ЛІД`, `КЛАСИКА`, `ВАЖКИЙ`) or the fine slider.
2. **Balls, Cue & Aim Guides:**
   - Keep classic color-coded numbered pool balls for instant gameplay readability, subtly shifted to warm vintage ivory/resin tones with ceramic sheen.
   - Style the cue stick as aged walnut/maple wood with brushed brass ferrule/rings and a muted chalked tip.
   - Replace neon lasers with subtle chalk/ivory dashed aiming guides, a soft frosted ghost ball, and biome-matched impact particles (water droplets/rings in Poolrooms, dust puffs in Level 0/Parking/Mall, pale mist motes in Dreamcore/Corridor).
3. **Found-Footage / Camcorder HUD:**
   - Use thin monospace typography (`JetBrains Mono`), subtle corner viewfinder brackets, a restrained blinking `REC` dot with elapsed session tape timecode, muted cream/slate glass panels, and Ukrainian copy paired with atmospheric bilingual zone codes.

## Consequences
- Controls and gameplay readability remain effortless while completely shifting mood from arcade sci-fi to nostalgic liminal dreamcore.
- Players immediately feel the difference between wet tile, damp carpet, and concrete without losing manual friction control.
