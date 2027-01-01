# ADR 0005: Seeded Procedural Liminal Room Generation and Camera Cutaway

## Status
Accepted

## Context
Static symmetric pillar rings around each basin lack the uncanny spatial mystery of Backrooms, Poolrooms, and Dead Mall environments — specifically asymmetric walls, corridors turning out of sight, closed and ajar doors, archways leading into secondary lit/dim chambers, shopfronts, and staircases leading nowhere. At the same time, enclosing the basin inside real walls must never block the 3D orbit/cue camera or reset active gameplay when re-rolled.

## Decision
1. **Hybrid BSP + Braided Corridor Graph + Biome Grammars (`src/procgen.ts`):**
   - Use a deterministic 32-bit PRNG (`mulberry32`) seeded per stage run.
   - Operate on a `1.60m` cell grid (`2 × 0.80m` tiles) so all generated walls, door frames, archways, and stairs align seamlessly with our `0.80m` world-space tile UVs.
   - Carve a protected central sanctuary room sized to `table.bounds` plus asymmetric side alcoves, subdivide the surrounding `56m × 56m` ring via Binary Space Partitioning (BSP) into secondary chambers, and connect chambers with rectilinear braided corridors and intentional dead-end turns.
   - Merge collinear wall segments into minimal draw calls and place biome-specific architectural portals and props:
     - `poolrooms`: Segmented tiled archways, flooded secondary chambers, recessed aqua/warm alcove lights, tiled steps.
     - `level0`: Asymmetric yellow partition walls, off-grid columns, closed & ajar wooden office doors with brass knobs, interior transom windows, glowing `EXIT` signs.
     - `mall`: Recessed shuttered shopfront bays, dark display glass, pastel sign boxes, concourse corridors, stair/escalator ramps.
     - `parking`: Concrete column grid, shear walls, steel fire-exit doors with red bulkhead lamps, vehicle ramps.
     - `corridor`: Long axial cross-halls, repeating white portals, flush sterile doors, ascending stairs.
     - `dreamcore`: Roofless half-height courtyard ruins open to the sky, freestanding doorways, staircases ascending into clouds.
2. **Foreground Wall Camera Cutaway (`src/scene.ts`):**
   - Tag generated architectural meshes with XZ bounding boxes. During `orbit`, `cue`, and `menu` camera updates, smoothly fade only those wall pieces positioned between the camera and the basin (`opacity -> 0.08`, `depthWrite = false`) while keeping background walls 100% opaque (`transparent = false`, `depthWrite = true`).
3. **Seed HUD & Live Re-Roll (`index.html`, `src/game.ts`):**
   - Display the active 4-hex-digit room seed (`SEED #XXXX`) in the camcorder viewfinder overlay.
   - Generate a fresh seed automatically on stage load / restart, and provide a HUD button (`ПРОСТІР`) + shortcut (`G`) to re-generate the surrounding architecture live without resetting score, combo, or ball positions.
