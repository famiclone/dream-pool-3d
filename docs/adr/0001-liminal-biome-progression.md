# ADR 0001: Liminal / Backrooms / Dreamcore Biome Progression

## Status
Accepted

## Context
The initial prototype used a dark outer-space sci-fi aesthetic with glowing cyan/magenta neon rails and a starfield backdrop. The project direction requires a **dreamcore / liminal / backrooms** identity that gives every stage an eerie, nostalgic, and atmospheric sense of place while keeping the iconic geometric readability of NES Lunar Pool.

## Decision
Replace the single cosmic starfield with a **progression of 6 distinct architectural liminal biomes** across the 10 playable tables:
1. **Stage 1 (`КЛАСИКА`)** — `БАСЕЙН // POOLROOMS` (wet-deck porcelain tile)
2. **Stage 2 (`ГЕКСАГОН`)** — `БАСЕЙН II // POOLROOMS` (flooded turquoise tile)
3. **Stage 3 (`РОМБ`)** — `РІВЕНЬ 0 // YELLOW HALL` (damp looped office carpet)
4. **Stage 4 (`КУТОК L`)** — `РІВЕНЬ 0 // BACK OFFICE` (yellowed wallpaper dividers)
5. **Stage 5 (`ХРЕСТ`)** — `НІЧНИЙ ТЦ // DEAD MALL` (terrazzo atrium)
6. **Stage 6 (`КІЛЬЦЕ`)** — `БАСЕЙН III // FLOODED RING` (shallow water void center)
7. **Stage 7 (`ГОДИННИК`)** — `ПАРКОВКА // LEVEL B2` (foggy poured concrete deck)
8. **Stage 8 (`ОСТРОВИ`)** — `НІЧНИЙ ТЦ // ATRIUM B1` (twin marble pillars/islands)
9. **Stage 9 (`ПІДКОВА`)** — `БІЛИЙ КОРИДОР // SECTOR 09` (sterile ivory arches)
10. **Stage 10 (`ЦИТАДЕЛЬ`)** — `СОННЕ НЕБО // DREAMCORE` (pastel cloud horizon, floating doors)

Each table's surrounding room (floor, pillars, walls/arches, ceiling strips or sky dome, fog color/density, lighting rig, and table rail materials — ceramic, wood, brushed brass, concrete) is built procedurally in `src/scene.ts` and `src/textures.ts`.

## Consequences
- Every table feels like discovering an abandoned pool table in a different liminal space rather than recoloring neon lines.
- Table meshes and environmental geometry remain lightweight procedural primitives + canvas textures (zero external asset downloads or load failures).
- Pocket openings and inner cutout holes remain carved through both the top slab and chassis skirt so the floor/water/void below reads clearly.
