# ADR 0004: Monolithic Environmental Basins and Flush Drains

## Status
Accepted

## Context
Even with biome textures, a traditional pool table silhouette (thin tabletop slab, narrow rails, protruding pocket buckets, and cylindrical legs) reads as a separate piece of furniture dropped into a liminal room rather than part of the architecture. Additionally, mismatched UV scales between the room floor and table surface broke visual continuity.

## Decision
1. **Sunken Architectural Monoliths (`src/scene.ts`, `src/levels.ts`):**
   - Replace legged tables with solid, built-in architectural basins rising directly from the room floor (`y = -2.40`) up to a wide mitered coping rim (`y = +0.76`, wall thickness `~0.82` units outward from `table.outer`), enclosing a recessed playing basin at `y = 0.0`.
   - Remove all protruding outer pocket cylinders and table legs.
   - Inner obstacle cutouts (`holes`) become either solid tiled architectural pedestals rising flush to the rim height (e.g., Mall Atrium Islands) or tiled overflow shafts descending into the water below (e.g., Flooded Ring).
2. **World-Aligned Seamless Tiling (`src/scene.ts`, `src/textures.ts`):**
   - Project UVs in world space (`applyWorldBoxUVs`) using a unified tile grid scale across the room floor, pillars, monolith exterior walls, top coping rim, inner basin walls, and sunken basin floor so grout lines run continuously across every face.
   - Add subtle contact-ambient-occlusion shadow strips along interior basin wall bases and exterior monolith bases so recessed 3D depth reads immediately.
3. **Flush Interior Floor Drains (`src/levels.ts`, `src/scene.ts`, `src/physics.ts`):**
   - Inset all pocket centers strictly inside `table.outer` (`~R + 0.05` from inner walls) so the vertical inner basin walls remain 100% continuous and unbroken while rail-hugging balls (`BALL_RADIUS = 0.28` from wall) still pass well within the drain capture radius.
   - Model pockets as biome-specific recessed floor drains (chrome slotted water drains with dark water sumps in Poolrooms, brass/iron HVAC floor vents in Level 0, bronze fountain drains in Mall, cast-iron storm drains in Parking, porcelain/steel drains in White Corridor and Dreamcore).
   - Collide balls directly against the inner vertical basin face (`wallHitR = BALL_RADIUS`).
4. **Dynamic Cue Rim Clearance (`src/scene.ts`):**
   - Automatically elevate cue stick pitch when the shaft extends over the raised `0.76`-unit basin coping rim so the stick never clips into the tiled wall.
