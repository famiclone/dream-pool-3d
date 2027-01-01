# Domain Glossary — Lunar Pool 3D (Liminal Edition)

- **Liminal Zone (Zone / Biome):** One of six distinct architectural moods surrounding the floating or grounded billiard table:
  - `poolrooms` — Wet tiled indoor pools, shallow water floor, soft skylight haze, turquoise/ivory palette.
  - `level0` — Backrooms Level 0: damp yellow carpet, wallpapered dividers, acoustic ceiling tiles, warm humming fluorescents.
  - `mall` — Abandoned nocturnal atrium: terrazzo tiles, slender columns, mezzanine ledges, faded fluorescent washes.
  - `parking` — Subterranean fog-filled parking deck: concrete floor, painted bays, hazard-banded pillars, cold tubes.
  - `dreamcore` — Surreal calm sky/void: pastel dusk-blue horizon, drifting cloud bands, lonely doorways, floating motes.
  - `corridor` — Endless sterile white/ivory architectural hall with repeating arches vanishing into bright fog.
- **Stage (Table):** One of the 10 handcrafted Lunar Pool geometric polygons (Classic, Hexagon, Diamond, L-Corner, Cross, Ring, Hourglass, Twin Isles, U-Channel, Citadel). Each Stage maps to a Liminal Zone and carries a default surface friction and par shot count.
- **Surface Friction:** Scalar damping coefficient controlling ball deceleration. Maps organically to the Stage's physical material (wet ceramic tile ≈ `0.48`, damp pool deck ≈ `0.90`, terrazzo/concrete ≈ `1.00–1.10`, soggy carpet ≈ `1.55–1.75`) while remaining manually overridable by the player at any time. Displayed in HUD using a retro NES-inspired `0–255` integer readout (`Math.round(friction * 61)`).
- **Found-Footage HUD:** Minimal camcorder-inspired overlay using thin monospace typography, subtle corner frame brackets, a quiet zone/timecode indicator, and muted cream/slate translucent controls that avoid neon cyberpunk glare.
- **Atmospheric Post-Processing:** A Three.js `EffectComposer` pipeline combining soft `UnrealBloomPass` with a custom VHS/film shader (fine grain, subtle scanlines, edge chromatic aberration, gentle vignette). Toggleable at runtime from the HUD.
- **Ambient Profile:** Procedural Web Audio soundbed tailored to each Liminal Zone (fluorescent 60Hz hum, distant water droplets, hollow wind wash, or HVAC drone) paired with a synthesized `ConvolverNode` room impulse response so ball clacks echo naturally inside the space.
- **Pocket Void:** Deep cylindrical drop cutout through both the felt/tile slab and under-slab chassis. Captured balls swirl gently and fall under gravity into the pit below.
