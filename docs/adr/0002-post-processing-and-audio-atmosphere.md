# ADR 0002: EffectComposer VHS Post-Processing and Reverb Audio Atmosphere

## Status
Accepted

## Context
A flat WebGL render with dry arcade clicks undermines the eerie stillness and nostalgia of liminal/backrooms spaces. At the same time, heavy post-processing can hurt frame rates or obscure aiming guides if over-tuned.

## Decision
1. **Visual Post-Processing (`src/postfx.ts`):** Use Three.js `EffectComposer` with:
   - `RenderPass`
   - Restrained `UnrealBloomPass` (high threshold, low strength) so fluorescent ceiling strips, skylights, and sunlit ceramic edges glow softly without washing out ball numbers.
   - Custom lightweight `VHSShaderPass` applying subtle animated film grain, whisper-light scanlines, minimal radial chromatic aberration, and vignette.
   - Expose a single HUD toggle button (`VHS`) so players on lower-end GPUs or preferring crisp output can bypass the VHS shader pass immediately.
2. **Spatial Audio (`src/audio.ts`):**
   - Generate a procedural stereo impulse response buffer for a `ConvolverNode` so cue strikes, ball clacks, cushion thuds, and pocket drops carry an authentic damp hall/poolroom echo.
   - Add a subtle, continuous procedural **ambient soundbed** matched to the active biome (low fluorescent 60Hz hum + airy hiss in Level 0/Parking/Corridor, soft water resonance + sporadic droplet plinks in Poolrooms, muffled HVAC wash in Dead Mall, airy harmonic pad in Dreamcore Sky).
   - Ambient audio unlocks on the first user gesture, fades cleanly across stage switches, and respects the global mute control (`V`).

## Consequences
- Immediate sensory immersion tied closely to each biome.
- Minimal bundle increase (Three.js post-processing addons ship in the existing `three` package).
- Aiming lines and ball numbers stay razor-readable because bloom threshold is kept high and VHS distortion is restrained.
