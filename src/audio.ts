import type { BiomeId } from './types';

const sfxUrl = (file: string): string => `${import.meta.env.BASE_URL}sfx/${file}`;

const SFX_FILES = {
  zoom: sfxUrl('camera-zoom.wav'),
  click: sfxUrl('vcr-click.wav'),
  latch: sfxUrl('vcr-latch.wav'),
  rewind: sfxUrl('vcr-rewind.wav'),
  cue1: sfxUrl('pool-cue-1.wav'),
  cue2: sfxUrl('pool-cue-2.wav'),
  hitSoft: sfxUrl('pool-hit-soft.wav'),
  hit1: sfxUrl('pool-hit-1.wav'),
  hit2: sfxUrl('pool-hit-2.wav'),
  hit3: sfxUrl('pool-hit-3.wav'),
  hit4: sfxUrl('pool-hit-4.wav'),
  rail1: sfxUrl('pool-rail-1.wav'),
  rail2: sfxUrl('pool-rail-2.wav'),
  pocket: sfxUrl('pool-pocket.wav'),
} as const;

const MUSIC_PLAYLIST = [
  sfxUrl('liminal-jazz-loop.mp3'),
  sfxUrl('liminal-apollo-jazz.mp3'),
  sfxUrl('liminal-dark-tension.mp3'),
] as const;

const MUSIC_TAPE_RATE = 0.968;
const MUSIC_CROSSFADE_SEC = 2.6;

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private ambientNodes: AudioNode[] = [];
  private zoomForwardBuf: AudioBuffer | null = null;
  private zoomReverseBuf: AudioBuffer | null = null;
  private vcrClickBuf: AudioBuffer | null = null;
  private vcrLatchBuf: AudioBuffer | null = null;
  private vcrRewindBuf: AudioBuffer | null = null;
  private poolCue1Buf: AudioBuffer | null = null;
  private poolCue2Buf: AudioBuffer | null = null;
  private poolHitSoftBuf: AudioBuffer | null = null;
  private poolHitBufs: AudioBuffer[] = [];
  private poolRailBufs: AudioBuffer[] = [];
  private poolPocketBuf: AudioBuffer | null = null;
  private musicPlaylistBufs: AudioBuffer[] = [];
  private musicQueue: number[] = [];
  private currentMusicIdx = -1;
  private biomeIrCache = new Map<BiomeId, AudioBuffer>();

  // Distant location-adaptive reverberant background music DSP chain
  private musicInputBus: GainNode | null = null;
  private musicWowGain: GainNode | null = null;
  private musicSrc: AudioBufferSourceNode | null = null;
  private musicTrackGain: GainNode | null = null;
  private musicAdvanceTimer: number | null = null;
  private musicCrossfadeAt = 0;
  private musicHp: BiquadFilterNode | null = null;
  private musicMid: BiquadFilterNode | null = null;
  private musicLp1: BiquadFilterNode | null = null;
  private musicLp2: BiquadFilterNode | null = null;
  private musicPreDelay: DelayNode | null = null;
  private musicPanner: StereoPannerNode | null = null;
  private musicConvolver: ConvolverNode | null = null;
  private musicDryGain: GainNode | null = null;
  private musicWetGain: GainNode | null = null;
  private musicBusGain: GainNode | null = null;
  private musicBaseLpHz = 860;
  private musicSourceDir = { x: 0.7, z: -0.7 };
  private currentStageId = 1;
  private currentRoomSeed = 1;

  private hitRoundRobin = 0;
  private railRoundRobin = 0;
  private rawSampleCache = new Map<string, Promise<ArrayBuffer | null>>();
  private samplesDecodePromise: Promise<void> | null = null;
  private musicDecodePromise: Promise<void> | null = null;
  private activeZoomSrc: AudioBufferSourceNode | null = null;
  private activeZoomGain: GainNode | null = null;
  private activeZoomDir: 1 | -1 | 0 = 0;
  private activeRewindSrc: AudioBufferSourceNode | null = null;
  private activeRewindGain: GainNode | null = null;
  private dropletTimer: number | null = null;

  private muted = false;
  private ambientEnabled = true;
  private currentBiome: BiomeId | null = null;
  private lastBallHit = 0;
  private lastWallHit = 0;
  private lastUiClick = 0;

  constructor() {
    // Pre-fetch audio bytes immediately (no user gesture required)
    const preloadUrls = [...Object.values(SFX_FILES), ...MUSIC_PLAYLIST];
    for (const url of preloadUrls) {
      void this.prefetchRaw(url);
    }
  }

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.9;
      this.masterGain.connect(this.ctx.destination);

      // Synthesized stereo room impulse response for eerie indoor poolroom/hall echo
      this.reverbNode = this.ctx.createConvolver();
      this.reverbNode.buffer = this.createImpulseResponse(this.ctx, 2.4, 2.8);

      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.36;
      this.reverbSend.connect(this.reverbNode);
      this.reverbNode.connect(this.masterGain);

      this.ambientGain = this.ctx.createGain();
      this.ambientGain.gain.value = this.ambientEnabled ? 0.14 : 0;
      this.ambientGain.connect(this.masterGain);
    }

    if (!this.samplesDecodePromise && this.ctx) {
      this.samplesDecodePromise = this.decodeAllSamples(this.ctx);
    }
    if (!this.musicDecodePromise && this.ctx) {
      this.musicDecodePromise = this.decodeMusicPlaylist(this.ctx);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    if (this.currentBiome && this.ambientNodes.length === 0) {
      this.startAmbientForBiome(this.currentBiome);
    }

    this.ensureMusicPlaying();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.9, this.ctx.currentTime, 0.05);
    }
    return this.muted;
  }

  public setBiome(biome: BiomeId): void {
    this.setLocationAcoustics(biome, this.currentStageId, this.currentRoomSeed);
  }

  /**
   * Adapts both the ambient room bed and the distant reverberant background jazz
   * to the current biome type, stage architecture, and generated room seed.
   */
  public setLocationAcoustics(biome: BiomeId, stageId = 1, roomSeed = 1): void {
    const biomeChanged = this.currentBiome !== biome;
    this.currentBiome = biome;
    this.currentStageId = stageId;
    this.currentRoomSeed = roomSeed;

    // Pick a deterministic distant corridor direction in 3D where the faint music emanates from
    const angle = (((roomSeed ^ (stageId * 2654435761)) >>> 0) % 360) * (Math.PI / 180);
    this.musicSourceDir = { x: Math.cos(angle), z: Math.sin(angle) };

    if (!this.ctx) return;

    if (biomeChanged || this.ambientNodes.length === 0) {
      if (this.ctx.state === 'running') {
        this.stopAmbient();
        this.startAmbientForBiome(biome);
      }
    }

    // Update main SFX room reverb impulse to match biome architecture too
    if (biomeChanged && this.reverbNode) {
      this.reverbNode.buffer = this.getBiomeImpulseResponse(this.ctx, biome);
    }

    this.ensureMusicPlaying();
    this.applyMusicBiomeProfile(biome, stageId, roomSeed);
  }

  /**
   * Subtly rotates stereo direction and distance muffle of the far-away music
   * as the camera moves and turns inside the 3D space.
   */
  public updateMusicSpatial(camX: number, camZ: number, lookX: number, lookZ: number): void {
    if (!this.ctx || !this.musicPanner || !this.musicLp1 || !this.musicLp2) return;
    if (this.ctx.state !== 'running') return;

    const fx = lookX - camX;
    const fz = lookZ - camZ;
    const fLen = Math.hypot(fx, fz) || 1;
    // Camera right vector in XZ plane: (-fz, fx) / fLen
    const rx = -fz / fLen;
    const rz = fx / fLen;

    const pan = Math.max(
      -0.48,
      Math.min(0.48, (rx * this.musicSourceDir.x + rz * this.musicSourceDir.z) * 0.44)
    );
    const now = this.ctx.currentTime;
    this.musicPanner.pan.setTargetAtTime(pan, now, 0.12);

    // Slight proximity opening if camera moves toward the distant corridor wing
    const towardWing = (camX * this.musicSourceDir.x + camZ * this.musicSourceDir.z) / 18.0;
    const targetHz = Math.max(
      480,
      Math.min(1450, this.musicBaseLpHz + Math.max(-1, Math.min(1, towardWing)) * 115)
    );
    this.musicLp1.frequency.setTargetAtTime(targetHz, now, 0.18);
    this.musicLp2.frequency.setTargetAtTime(targetHz * 1.12, now, 0.18);
  }

  private getBiomeImpulseResponse(ctx: AudioContext, biome: BiomeId): AudioBuffer {
    const cached = this.biomeIrCache.get(biome);
    if (cached) return cached;

    let dur = 3.6;
    let decay = 2.0;
    let earlyMs: number[] = [26, 54, 89, 132];
    let dampStart = 0.42;
    let dampEnd = 0.88;

    if (biome === 'poolrooms') {
      // Vast ceramic-tiled flooded natatorium: bright tile flutter + long shimmering water-hall tail
      dur = 4.3;
      decay = 1.85;
      earlyMs = [24, 51, 86, 129, 178];
      dampStart = 0.36;
      dampEnd = 0.85;
    } else if (biome === 'mall') {
      // Huge empty dead-mall glass skylight atrium: wide slapbacks + cavernous decay
      dur = 4.8;
      decay = 1.65;
      earlyMs = [64, 122, 188, 256];
      dampStart = 0.38;
      dampEnd = 0.84;
    } else if (biome === 'parking') {
      // Subterranean concrete garage: rhythmic pillar flutter + heavy dark low-mid boom
      dur = 3.9;
      decay = 2.1;
      earlyMs = [34, 68, 102, 138, 174];
      dampStart = 0.54;
      dampEnd = 0.91;
    } else if (biome === 'corridor') {
      // Long narrow sterile white-tile corridor: rapid parallel-wall flutter slapback
      dur = 2.95;
      decay = 2.35;
      earlyMs = [16, 33, 51, 70, 92];
      dampStart = 0.35;
      dampEnd = 0.86;
    } else if (biome === 'level0') {
      // Moist Backrooms carpet & acoustic drop-ceiling: short, dampened, claustrophobic room tail
      dur = 1.75;
      decay = 3.5;
      earlyMs = [14, 29, 47];
      dampStart = 0.65;
      dampEnd = 0.94;
    } else {
      // dreamcore — vast open-air sky sanctuary: smooth diffuse cloud-horizon wash
      dur = 5.2;
      decay = 1.5;
      earlyMs = [92, 176, 265];
      dampStart = 0.48;
      dampEnd = 0.9;
    }

    const sr = ctx.sampleRate;
    const length = Math.floor(sr * dur);
    const ir = ctx.createBuffer(2, length, sr);

    for (let ch = 0; ch < 2; ch++) {
      const out = ir.getChannelData(ch);
      let lpState = 0;
      for (let i = 0; i < length; i++) {
        const frac = i / length;
        const env = Math.pow(1 - frac, decay);
        // Progressive air-absorption lowpass so reverb tail is warm and never hissy
        const damp = dampStart + (dampEnd - dampStart) * Math.pow(frac, 0.7);
        const white = Math.random() * 2 - 1;
        lpState = lpState * damp + white * (1 - damp);
        // Soft 18ms pre-swell so diffuse field blooms naturally behind early reflections
        const swell = Math.min(1, i / (sr * 0.018));
        out[i] = lpState * env * swell;
      }

      // Stamp discrete architectural early wall reflections with slight L/R stereo decorrelation
      earlyMs.forEach((ms, idx) => {
        const offsetMs = ms + (ch === 0 ? -1.8 : 2.1) * ((idx % 2) * 2 - 1);
        const samp = Math.floor((offsetMs / 1000) * sr);
        if (samp > 0 && samp < length - 24) {
          const amp = (0.48 / (1 + idx * 0.42)) * (idx % 2 === ch ? 1 : 0.75);
          for (let k = 0; k < 20; k++) {
            out[samp + k] += amp * Math.exp(-k * 0.22) * (k % 2 === 0 ? 1 : 0.6);
          }
        }
      });
    }

    this.biomeIrCache.set(biome, ir);
    return ir;
  }

  private ensureMusicGraph(): boolean {
    if (!this.ctx || !this.masterGain) return false;
    if (this.musicInputBus) return true;
    const ctx = this.ctx;

    this.musicInputBus = ctx.createGain();
    this.musicInputBus.gain.value = 1.0;

    this.musicHp = ctx.createBiquadFilter();
    this.musicHp.type = 'highpass';
    this.musicHp.frequency.value = 230;
    this.musicHp.Q.value = 0.7;

    this.musicMid = ctx.createBiquadFilter();
    this.musicMid.type = 'peaking';
    this.musicMid.frequency.value = 540;
    this.musicMid.Q.value = 1.1;
    this.musicMid.gain.value = 3.2;

    // Chained 24 dB/oct lowpass occlusion so distant jazz is warm, recognizable, yet blurred/indistinct
    this.musicLp1 = ctx.createBiquadFilter();
    this.musicLp1.type = 'lowpass';
    this.musicLp1.frequency.value = 860;
    this.musicLp1.Q.value = 0.75;

    this.musicLp2 = ctx.createBiquadFilter();
    this.musicLp2.type = 'lowpass';
    this.musicLp2.frequency.value = 960;
    this.musicLp2.Q.value = 0.65;

    this.musicPreDelay = ctx.createDelay(0.35);
    this.musicPreDelay.delayTime.value = 0.068;

    this.musicPanner = ctx.createStereoPanner();
    this.musicPanner.pan.value = 0.15;

    this.musicConvolver = ctx.createConvolver();
    this.musicConvolver.normalize = true;
    this.musicConvolver.buffer = this.getBiomeImpulseResponse(
      ctx,
      this.currentBiome ?? 'poolrooms'
    );

    this.musicDryGain = ctx.createGain();
    this.musicDryGain.gain.value = 0.055;

    this.musicWetGain = ctx.createGain();
    this.musicWetGain.gain.value = 0.34;

    this.musicBusGain = ctx.createGain();
    this.musicBusGain.gain.setValueAtTime(0.001, ctx.currentTime);
    this.musicBusGain.gain.linearRampToValueAtTime(1.0, ctx.currentTime + 1.4);

    // Shared analog tape wow drift applied identically to every playlist track
    const wowOsc = ctx.createOscillator();
    const wowGain = ctx.createGain();
    wowOsc.type = 'sine';
    wowOsc.frequency.value = 0.33;
    wowGain.gain.value = 0.0032;
    wowOsc.connect(wowGain);
    wowOsc.start();
    this.musicWowGain = wowGain;

    this.musicInputBus.connect(this.musicHp);
    this.musicHp.connect(this.musicMid);
    this.musicMid.connect(this.musicLp1);
    this.musicLp1.connect(this.musicLp2);

    // Distant pre-delayed directional early path
    this.musicLp2.connect(this.musicPreDelay);
    this.musicPreDelay.connect(this.musicPanner);
    this.musicPanner.connect(this.musicDryGain);
    this.musicDryGain.connect(this.musicBusGain);

    // Heavy architectural room reverb wash (dominates dry signal so source sounds far away)
    this.musicLp2.connect(this.musicConvolver);
    this.musicConvolver.connect(this.musicWetGain);
    this.musicWetGain.connect(this.musicBusGain);

    this.musicBusGain.connect(this.masterGain);

    this.applyMusicBiomeProfile(
      this.currentBiome ?? 'poolrooms',
      this.currentStageId,
      this.currentRoomSeed
    );
    return true;
  }

  private pickNextPlaylistIndex(): number {
    const count = this.musicPlaylistBufs.length;
    if (count <= 1) return 0;

    if (this.musicQueue.length === 0) {
      const indices = Array.from({ length: count }, (_, i) => i);
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
      }
      // Avoid repeating the exact same track back-to-back across shuffle boundaries
      if (indices[0] === this.currentMusicIdx) {
        const swapIdx = 1 + Math.floor(Math.random() * (indices.length - 1));
        const tmp = indices[0];
        indices[0] = indices[swapIdx];
        indices[swapIdx] = tmp;
      }
      this.musicQueue = indices;
    }

    const next = this.musicQueue.shift() ?? 0;
    this.currentMusicIdx = next;
    return next;
  }

  private ensureMusicPlaying(): void {
    if (!this.ctx || !this.masterGain || this.musicPlaylistBufs.length === 0 || this.musicSrc) {
      return;
    }
    if (!this.ensureMusicGraph()) return;
    this.startNextPlaylistTrack(true);
  }

  private startNextPlaylistTrack(initialStart: boolean): void {
    if (!this.ctx || !this.musicInputBus || this.musicPlaylistBufs.length === 0) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    if (this.musicAdvanceTimer !== null) {
      window.clearTimeout(this.musicAdvanceTimer);
      this.musicAdvanceTimer = null;
    }

    // Smoothly fade out outgoing playlist track into the shared distant acoustic bus
    const oldSrc = this.musicSrc;
    const oldGain = this.musicTrackGain;
    if (oldSrc && oldGain) {
      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setValueAtTime(Math.max(0.0001, oldGain.gain.value), now);
      oldGain.gain.linearRampToValueAtTime(0.0001, now + MUSIC_CROSSFADE_SEC);
      oldSrc.onended = () => {
        try {
          oldSrc.disconnect();
          oldGain.disconnect();
        } catch {
          // ignore already disconnected
        }
      };
      try {
        oldSrc.stop(now + MUSIC_CROSSFADE_SEC + 0.08);
      } catch {
        // ignore already stopped
      }
    }

    const trackIdx = this.pickNextPlaylistIndex();
    const buf = this.musicPlaylistBufs[trackIdx];

    const src = ctx.createBufferSource();
    src.buffer = buf;
    // Short seamless loops (< 65s) play 2 cycles (~84s) before crossfading; full tracks play once
    const cycles = buf.duration < 65 ? 2 : 1;
    src.loop = cycles > 1;
    src.playbackRate.value = MUSIC_TAPE_RATE;
    if (this.musicWowGain) {
      this.musicWowGain.connect(src.playbackRate);
    }

    const trackGain = ctx.createGain();
    if (initialStart) {
      trackGain.gain.setValueAtTime(1.0, now);
    } else {
      trackGain.gain.setValueAtTime(0.0001, now);
      trackGain.gain.linearRampToValueAtTime(1.0, now + MUSIC_CROSSFADE_SEC);
    }

    src.connect(trackGain);
    trackGain.connect(this.musicInputBus);

    // On initial unlock, drop partway into the broadcast; subsequent playlist tracks start from 0s
    const startOffset = initialStart ? Math.random() * Math.min(14, buf.duration * 0.25) : 0;
    const totalBufferSec = Math.max(8, buf.duration * cycles - startOffset);
    const wallPlaySec = totalBufferSec / MUSIC_TAPE_RATE;

    src.start(now, startOffset);
    this.musicSrc = src;
    this.musicTrackGain = trackGain;
    this.musicCrossfadeAt = now + Math.max(4, wallPlaySec - MUSIC_CROSSFADE_SEC);

    this.schedulePlaylistAdvanceCheck();
  }

  private schedulePlaylistAdvanceCheck(): void {
    if (this.musicAdvanceTimer !== null) {
      window.clearTimeout(this.musicAdvanceTimer);
      this.musicAdvanceTimer = null;
    }
    if (!this.ctx || !this.musicSrc) return;

    const remainingSec = this.musicCrossfadeAt - this.ctx.currentTime;
    const waitMs = Math.max(180, Math.min(15000, remainingSec * 1000));
    this.musicAdvanceTimer = window.setTimeout(() => {
      this.musicAdvanceTimer = null;
      if (!this.ctx || !this.musicSrc) return;
      if (this.ctx.state !== 'running' || this.ctx.currentTime < this.musicCrossfadeAt - 0.06) {
        this.schedulePlaylistAdvanceCheck();
        return;
      }
      this.startNextPlaylistTrack(false);
    }, waitMs);
  }

  private applyMusicBiomeProfile(biome: BiomeId, stageId: number, roomSeed: number): void {
    if (
      !this.ctx ||
      !this.musicHp ||
      !this.musicMid ||
      !this.musicLp1 ||
      !this.musicLp2 ||
      !this.musicPreDelay ||
      !this.musicConvolver ||
      !this.musicDryGain ||
      !this.musicWetGain
    ) {
      return;
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;
    // Per-room distance factor (0..1) so different generated layouts vary how far away the speaker sits
    const distJitter = (((roomSeed >>> 4) ^ (stageId * 97)) % 100) / 100;

    let hpHz = 225;
    let midHz = 530;
    let midDb = 3.2;
    let lpHz = 860;
    let delaySec = 0.068;
    let dry = 0.052;
    let wet = 0.34;

    if (biome === 'poolrooms') {
      // Echoing from two tiled natatorium halls away across the water
      hpHz = 215;
      midHz = 520;
      midDb = 3.6;
      lpHz = 850 - distJitter * 130;
      delaySec = 0.065 + distJitter * 0.03;
      dry = 0.048 * (1 - distJitter * 0.25);
      wet = 0.36;
    } else if (biome === 'mall') {
      // Overhead ceiling PA speaker echoing across an empty dead-mall atrium
      hpHz = 360;
      midHz = 890;
      midDb = 4.6;
      lpHz = 1040 - distJitter * 140;
      delaySec = 0.082 + distJitter * 0.035;
      dry = 0.045;
      wet = 0.38;
    } else if (biome === 'level0') {
      // Muffled behind moist yellow Backrooms drywall & damp carpet
      hpHz = 275;
      midHz = 430;
      midDb = 3.0;
      lpHz = 660 - distJitter * 95;
      delaySec = 0.048 + distJitter * 0.025;
      dry = 0.055 * (1 - distJitter * 0.25);
      wet = 0.27;
    } else if (biome === 'parking') {
      // Booming dimly from another deck of an underground concrete parking garage
      hpHz = 180;
      midHz = 305;
      midDb = 4.2;
      lpHz = 760 - distJitter * 110;
      delaySec = 0.075 + distJitter * 0.03;
      dry = 0.042;
      wet = 0.35;
    } else if (biome === 'corridor') {
      // Filtering down a long narrow sterile tiled corridor
      hpHz = 255;
      midHz = 680;
      midDb = 3.5;
      lpHz = 890 - distJitter * 120;
      delaySec = 0.055 + distJitter * 0.025;
      dry = 0.052;
      wet = 0.32;
    } else {
      // dreamcore — floating across open sky clouds from nowhere
      hpHz = 230;
      midHz = 610;
      midDb = 1.8;
      lpHz = 940 - distJitter * 110;
      delaySec = 0.095 + distJitter * 0.03;
      dry = 0.038;
      wet = 0.37;
    }

    this.musicBaseLpHz = lpHz;
    this.musicConvolver.buffer = this.getBiomeImpulseResponse(ctx, biome);

    this.musicHp.frequency.setTargetAtTime(hpHz, now, 0.25);
    this.musicMid.frequency.setTargetAtTime(midHz, now, 0.25);
    this.musicMid.gain.setTargetAtTime(midDb, now, 0.25);
    this.musicLp1.frequency.setTargetAtTime(lpHz, now, 0.25);
    this.musicLp2.frequency.setTargetAtTime(lpHz * 1.12, now, 0.25);
    this.musicPreDelay.delayTime.setTargetAtTime(delaySec, now, 0.25);
    this.musicDryGain.gain.setTargetAtTime(dry, now, 0.3);
    this.musicWetGain.gain.setTargetAtTime(wet, now, 0.3);
  }

  private stopAmbient(): void {
    if (this.dropletTimer !== null) {
      window.clearTimeout(this.dropletTimer);
      this.dropletTimer = null;
    }
    for (const node of this.ambientNodes) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // ignore already stopped
      }
    }
    this.ambientNodes = [];
  }

  private startAmbientForBiome(biome: BiomeId): void {
    if (!this.ctx || !this.ambientGain) return;
    const ctx = this.ctx;
    const out = this.ambientGain;

    // Gentle filtered noise bed (water/HVAC/air)
    const bufSize = ctx.sampleRate * 3;
    const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    noise.loop = true;

    const filter = ctx.createBiquadFilter();
    const noiseGain = ctx.createGain();

    if (biome === 'poolrooms') {
      filter.type = 'bandpass';
      filter.frequency.value = 340;
      filter.Q.value = 0.8;
      noiseGain.gain.value = 0.22;
      this.scheduleDroplet();
    } else if (biome === 'level0') {
      filter.type = 'lowpass';
      filter.frequency.value = 260;
      noiseGain.gain.value = 0.14;
      // Classic 60Hz/120Hz fluorescent tube hum
      this.addHumOsc(ctx, out, 60, 0.16, 'sawtooth', 180);
      this.addHumOsc(ctx, out, 120.4, 0.1, 'triangle', 260);
    } else if (biome === 'parking') {
      filter.type = 'lowpass';
      filter.frequency.value = 180;
      noiseGain.gain.value = 0.22;
      this.addHumOsc(ctx, out, 50, 0.15, 'sine', 120);
      this.addHumOsc(ctx, out, 100.3, 0.08, 'triangle', 210);
    } else if (biome === 'mall') {
      filter.type = 'bandpass';
      filter.frequency.value = 210;
      filter.Q.value = 0.6;
      noiseGain.gain.value = 0.2;
      this.addHumOsc(ctx, out, 98, 0.05, 'sine', 240);
    } else if (biome === 'dreamcore') {
      filter.type = 'lowpass';
      filter.frequency.value = 420;
      noiseGain.gain.value = 0.12;
      // Faint nostalgic dream pad fifth
      this.addHumOsc(ctx, out, 130.81, 0.055, 'sine', 300);
      this.addHumOsc(ctx, out, 196.0, 0.04, 'sine', 320);
      this.addHumOsc(ctx, out, 261.63, 0.025, 'triangle', 420);
    } else {
      // corridor — sterile faint white air + high faint hum
      filter.type = 'bandpass';
      filter.frequency.value = 520;
      filter.Q.value = 0.5;
      noiseGain.gain.value = 0.12;
      this.addHumOsc(ctx, out, 110, 0.06, 'sine', 260);
    }

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(out);
    noise.start();
    this.ambientNodes.push(noise, filter, noiseGain);
  }

  private addHumOsc(
    ctx: AudioContext,
    out: AudioNode,
    freq: number,
    vol: number,
    type: OscillatorType,
    lpFreq: number
  ): void {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = lpFreq;
    const g = ctx.createGain();
    g.gain.value = vol;
    osc.connect(lp);
    lp.connect(g);
    g.connect(out);
    osc.start();
    this.ambientNodes.push(osc, lp, g);
  }

  private scheduleDroplet(): void {
    const delay = 2200 + Math.random() * 4800;
    this.dropletTimer = window.setTimeout(() => {
      if (this.currentBiome !== 'poolrooms') return;
      this.playDroplet();
      this.scheduleDroplet();
    }, delay);
  }

  private playDroplet(): void {
    const ctx = this.getReadyCtx();
    if (!ctx || !this.reverbSend) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    const base = 780 + Math.random() * 520;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.65, now + 0.045);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.035, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g);
    g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  private createImpulseResponse(
    ctx: AudioContext,
    duration: number,
    decay: number
  ): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * duration);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const channel = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        channel[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return impulse;
  }

  private getReadyCtx(): AudioContext | null {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  private connectOutput(node: AudioNode, reverbAmount = 0.45): void {
    if (!this.masterGain || !this.reverbSend || !this.ctx) return;
    node.connect(this.masterGain);
    const send = this.ctx.createGain();
    send.gain.value = reverbAmount;
    node.connect(send);
    send.connect(this.reverbSend);
  }

  private prefetchRaw(url: string): Promise<ArrayBuffer | null> {
    let existing = this.rawSampleCache.get(url);
    if (!existing) {
      existing = fetch(url)
        .then((resp) => (resp.ok ? resp.arrayBuffer() : null))
        .catch(() => null);
      this.rawSampleCache.set(url, existing);
    }
    return existing;
  }

  private async decodeSample(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
    try {
      const raw = await this.prefetchRaw(url);
      if (!raw) return null;
      return await ctx.decodeAudioData(raw.slice(0));
    } catch {
      return null;
    }
  }

  private async decodeAllSamples(ctx: AudioContext): Promise<void> {
    const [
      zoomBuf,
      clickBuf,
      latchBuf,
      rewindBuf,
      cue1,
      cue2,
      hitSoft,
      hit1,
      hit2,
      hit3,
      hit4,
      rail1,
      rail2,
      pocket,
    ] = await Promise.all([
      this.decodeSample(ctx, SFX_FILES.zoom),
      this.decodeSample(ctx, SFX_FILES.click),
      this.decodeSample(ctx, SFX_FILES.latch),
      this.decodeSample(ctx, SFX_FILES.rewind),
      this.decodeSample(ctx, SFX_FILES.cue1),
      this.decodeSample(ctx, SFX_FILES.cue2),
      this.decodeSample(ctx, SFX_FILES.hitSoft),
      this.decodeSample(ctx, SFX_FILES.hit1),
      this.decodeSample(ctx, SFX_FILES.hit2),
      this.decodeSample(ctx, SFX_FILES.hit3),
      this.decodeSample(ctx, SFX_FILES.hit4),
      this.decodeSample(ctx, SFX_FILES.rail1),
      this.decodeSample(ctx, SFX_FILES.rail2),
      this.decodeSample(ctx, SFX_FILES.pocket),
    ]);
    if (zoomBuf) {
      this.zoomForwardBuf = zoomBuf;
      this.zoomReverseBuf = this.createReversedBuffer(ctx, zoomBuf);
    }
    if (clickBuf) this.vcrClickBuf = clickBuf;
    if (latchBuf) this.vcrLatchBuf = latchBuf;
    if (rewindBuf) this.vcrRewindBuf = rewindBuf;
    if (cue1) this.poolCue1Buf = cue1;
    if (cue2) this.poolCue2Buf = cue2;
    if (hitSoft) this.poolHitSoftBuf = hitSoft;
    this.poolHitBufs = [hit1, hit2, hit3, hit4].filter((b): b is AudioBuffer => b !== null);
    this.poolRailBufs = [rail1, rail2].filter((b): b is AudioBuffer => b !== null);
    if (pocket) this.poolPocketBuf = pocket;
  }

  private async decodeMusicPlaylist(ctx: AudioContext): Promise<void> {
    const decoded = await Promise.all(
      MUSIC_PLAYLIST.map((url) => this.decodeSample(ctx, url))
    );
    this.musicPlaylistBufs = decoded.filter((b): b is AudioBuffer => b !== null);
    if (this.musicPlaylistBufs.length > 0) {
      this.ensureMusicPlaying();
    }
  }

  private createReversedBuffer(ctx: AudioContext, src: AudioBuffer): AudioBuffer {
    const rev = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    for (let ch = 0; ch < src.numberOfChannels; ch++) {
      const inData = src.getChannelData(ch);
      const outData = rev.getChannelData(ch);
      const len = inData.length;
      for (let i = 0; i < len; i++) {
        outData[i] = inData[len - 1 - i];
      }
    }
    return rev;
  }

  private stopActiveZoomSource(ctx: AudioContext): void {
    const oldSrc = this.activeZoomSrc;
    const oldGain = this.activeZoomGain;
    this.activeZoomSrc = null;
    this.activeZoomGain = null;
    this.activeZoomDir = 0;

    if (oldSrc && oldGain) {
      const now = ctx.currentTime;
      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setValueAtTime(oldGain.gain.value, now);
      oldGain.gain.linearRampToValueAtTime(0.0001, now + 0.045);
      try {
        oldSrc.stop(now + 0.05);
      } catch {
        // already stopped
      }
    }
  }

  /**
   * Plays the real camera zoom sample forward when zooming IN (`signedZoomVel > 0`)
   * and the sample-reversed AudioBuffer when zooming OUT (`signedZoomVel < 0`).
   */
  public updateZoomServo(signedZoomVel: number): void {
    if (!this.ctx || !this.masterGain || !this.zoomForwardBuf || !this.zoomReverseBuf) return;
    if (this.muted || this.ctx.state !== 'running') {
      if (this.activeZoomSrc) this.stopActiveZoomSource(this.ctx);
      return;
    }

    const speed = Math.abs(signedZoomVel);
    const dir: 1 | -1 | 0 = speed > 0.08 ? (signedZoomVel > 0 ? 1 : -1) : 0;

    if (dir === 0) {
      if (this.activeZoomSrc) {
        this.stopActiveZoomSource(this.ctx);
      }
      return;
    }

    const now = this.ctx.currentTime;
    const normSpeed = Math.min(1, speed / 1.65);

    if (this.activeZoomDir !== dir || !this.activeZoomSrc || !this.activeZoomGain) {
      if (this.activeZoomSrc) {
        this.stopActiveZoomSource(this.ctx);
      }

      const buf = dir === 1 ? this.zoomForwardBuf : this.zoomReverseBuf;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.loopStart = Math.min(0.08, buf.duration * 0.15);
      src.loopEnd = Math.max(src.loopStart + 0.15, buf.duration - 0.08);
      src.playbackRate.value = 0.95 + normSpeed * 0.1;

      const gain = this.ctx.createGain();
      const targetVol = 0.22 + normSpeed * 0.22;
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(targetVol, now + 0.028);

      src.connect(gain);
      this.connectOutput(gain, 0.14);
      src.start(now);

      this.activeZoomSrc = src;
      this.activeZoomGain = gain;
      this.activeZoomDir = dir;
    } else {
      const targetVol = 0.22 + normSpeed * 0.22;
      this.activeZoomGain.gain.setTargetAtTime(targetVol, now, 0.03);
      this.activeZoomSrc.playbackRate.setTargetAtTime(0.95 + normSpeed * 0.1, now, 0.04);
    }
  }

  public playCueStrike(power: number): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const p = Math.max(0.12, Math.min(1, power));

    const cueBuf =
      p >= 0.44 ? (this.poolCue2Buf ?? this.poolCue1Buf) : (this.poolCue1Buf ?? this.poolCue2Buf);
    if (cueBuf) {
      const src = ctx.createBufferSource();
      src.buffer = cueBuf;
      src.playbackRate.value = 0.96 + p * 0.07 + (Math.random() - 0.5) * 0.03;

      const gain = ctx.createGain();
      gain.gain.value = 0.28 + Math.pow(p, 0.85) * 0.56;

      src.connect(gain);
      this.connectOutput(gain, 0.42);
      src.start(now);
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520 + p * 320, now);
    osc.frequency.exponentialRampToValueAtTime(115, now + 0.06);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22 * p, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(gain);
    this.connectOutput(gain, 0.52);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  public playBallHit(intensity: number): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastBallHit < 0.007) return;
    this.lastBallHit = now;

    const k = Math.max(0.05, Math.min(1, intensity));

    if (this.poolHitBufs.length > 0 || this.poolHitSoftBuf) {
      let buf: AudioBuffer | null = null;
      if (k < 0.22 && this.poolHitSoftBuf) {
        buf = this.poolHitSoftBuf;
      } else if (this.poolHitBufs.length > 0) {
        this.hitRoundRobin = (this.hitRoundRobin + 1) % this.poolHitBufs.length;
        if (k >= 0.65 && this.poolHitBufs.length >= 4) {
          // Favor hard phenolic cracks (hit-3 / hit-4) on high-speed impacts while rotating
          const heavyIdx = 2 + (this.hitRoundRobin % 2);
          buf = this.poolHitBufs[heavyIdx];
        } else {
          buf = this.poolHitBufs[this.hitRoundRobin];
        }
      } else {
        buf = this.poolHitSoftBuf;
      }

      if (buf) {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = 0.96 + Math.random() * 0.08;

        // Velocity-coupled brightness filter so gentle kisses sound warm & round, hard breaks crack sharply
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(2200 + Math.pow(k, 0.68) * 14500, now);

        const gain = ctx.createGain();
        gain.gain.value = 0.13 + Math.pow(k, 0.78) * 0.72;

        src.connect(lp);
        lp.connect(gain);
        this.connectOutput(gain, 0.56);
        src.start(now);
        return;
      }
    }

    const vol = Math.max(0.025, Math.min(0.28, k * 0.25));
    const freqs = [1650 + k * 380, 2920 + k * 260];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqs[i], now);
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.62, now + 0.04);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(vol * (i === 0 ? 1 : 0.42), now + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);
      osc.connect(gain);
      this.connectOutput(gain, 0.72);
      osc.start(now);
      osc.stop(now + 0.055);
    }
  }

  public playWallHit(intensity: number): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastWallHit < 0.022) return;
    this.lastWallHit = now;

    const k = Math.max(0.05, Math.min(1, intensity));

    if (this.poolRailBufs.length > 0) {
      let buf = this.poolRailBufs[0];
      if (k >= 0.45 && this.poolRailBufs.length > 1) {
        this.railRoundRobin = (this.railRoundRobin + 1) % this.poolRailBufs.length;
        buf = this.poolRailBufs[this.railRoundRobin];
      }

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = 0.93 + k * 0.1 + (Math.random() - 0.5) * 0.05;

      const gain = ctx.createGain();
      gain.gain.value = 0.16 + Math.pow(k, 0.8) * 0.58;

      src.connect(gain);
      this.connectOutput(gain, 0.48);
      src.start(now);
      return;
    }

    const vol = Math.max(0.025, Math.min(0.22, k * 0.2));
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(190 + k * 100, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.07);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(gain);
    this.connectOutput(gain, 0.58);
    osc.start(now);
    osc.stop(now + 0.085);
  }

  public playPocket(combo: number, cueScratch = false): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (this.poolPocketBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this.poolPocketBuf;
      src.playbackRate.value = (cueScratch ? 0.92 : 0.97) + Math.random() * 0.07;

      const gain = ctx.createGain();
      gain.gain.value = cueScratch ? 0.62 : 0.74;

      src.connect(gain);
      this.connectOutput(gain, 0.62);
      src.start(now);
    } else {
      const drop = ctx.createOscillator();
      const dropGain = ctx.createGain();
      drop.type = 'triangle';
      drop.frequency.setValueAtTime(145, now);
      drop.frequency.exponentialRampToValueAtTime(44, now + 0.22);
      dropGain.gain.setValueAtTime(0.2, now);
      dropGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      drop.connect(dropGain);
      this.connectOutput(dropGain, 0.85);
      drop.start(now);
      drop.stop(now + 0.26);
    }

    if (cueScratch) return;

    // Subtle wistful dreamcore echo chime rising with combo
    const base = 392 * Math.pow(1.06, Math.min(combo, 8) * 1.5);
    [base, base * 1.25].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = now + 0.08 + idx * 0.075;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.052, t + 0.016);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
      osc.connect(gain);
      this.connectOutput(gain, 0.92);
      osc.start(t);
      osc.stop(t + 0.42);
    });
  }

  /**
   * Crisp normalized VCR button click (sliced from 0..5s of the cassette deck recording).
   * Used for HUD buttons, toggles, camera modes, and surface selectors.
   */
  public playUiClick(): void {
    if (this.muted || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    if (now - this.lastUiClick < 0.03) return;
    this.lastUiClick = now;

    const trigger = (): void => {
      if (this.muted || !this.ctx || !this.masterGain) return;
      if (this.vcrClickBuf) {
        const src = ctx.createBufferSource();
        src.buffer = this.vcrClickBuf;
        src.playbackRate.value = 0.97 + Math.random() * 0.06;
        const gain = ctx.createGain();
        gain.gain.value = 0.72;
        src.connect(gain);
        this.connectOutput(gain, 0.08);
        src.start(ctx.currentTime);
      } else {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const t = ctx.currentTime;
        osc.type = 'square';
        osc.frequency.setValueAtTime(520, t);
        osc.frequency.exponentialRampToValueAtTime(120, t + 0.028);
        gain.gain.setValueAtTime(0.16, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.032);
        osc.connect(gain);
        this.connectOutput(gain, 0.08);
        osc.start(t);
        osc.stop(t + 0.035);
      }
    };

    if (this.vcrClickBuf) {
      trigger();
    } else if (this.samplesDecodePromise) {
      void this.samplesDecodePromise.then(trigger);
    } else {
      trigger();
    }
  }

  /**
   * Heavy normalized VCR transport latch clunk (sliced from 0..5s of the cassette deck recording).
   * Used for menu transitions, opening/closing overlays, pause toggles, and channel switches.
   */
  public playMenuTransition(): void {
    if (this.muted || !this.ctx) return;
    const ctx = this.ctx;
    this.lastUiClick = ctx.currentTime;

    const trigger = (): void => {
      if (this.muted || !this.ctx || !this.masterGain) return;
      if (this.vcrLatchBuf) {
        const src = ctx.createBufferSource();
        src.buffer = this.vcrLatchBuf;
        src.playbackRate.value = 0.98 + Math.random() * 0.04;
        const gain = ctx.createGain();
        gain.gain.value = 0.84;
        src.connect(gain);
        this.connectOutput(gain, 0.12);
        src.start(ctx.currentTime);
      } else {
        this.playUiClick();
      }
    };

    if (this.vcrLatchBuf) {
      trigger();
    } else if (this.samplesDecodePromise) {
      void this.samplesDecodePromise.then(trigger);
    } else {
      trigger();
    }
  }

  /** Mechanical VCR pause pinch-roller latch + subtle paused tape-head hum (0.5s). */
  public playVhsPause(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Duck distant tape music while VCR transport pauses for 0.5s + rewinds
    if (this.musicBusGain) {
      this.musicBusGain.gain.cancelScheduledValues(now);
      this.musicBusGain.gain.setTargetAtTime(0.12, now, 0.03);
    }

    if (this.vcrLatchBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this.vcrLatchBuf;
      const gain = ctx.createGain();
      gain.gain.value = 0.86;
      src.connect(gain);
      this.connectOutput(gain, 0.12);
      src.start(now);
    } else {
      // Fallback solenoid mechanical click
      const click = ctx.createOscillator();
      const clickGain = ctx.createGain();
      click.type = 'square';
      click.frequency.setValueAtTime(340, now);
      click.frequency.exponentialRampToValueAtTime(65, now + 0.04);
      clickGain.gain.setValueAtTime(0.18, now);
      clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      click.connect(clickGain);
      this.connectOutput(clickGain, 0.15);
      click.start(now);
      click.stop(now + 0.05);
    }

    // Subtle helical drum head buzz during the 0.5s freeze
    const drum = ctx.createOscillator();
    const drumGain = ctx.createGain();
    drum.type = 'sawtooth';
    drum.frequency.setValueAtTime(118, now + 0.02);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(320, now);
    drumGain.gain.setValueAtTime(0.001, now);
    drumGain.gain.linearRampToValueAtTime(0.045, now + 0.04);
    drumGain.gain.setValueAtTime(0.045, now + 0.44);
    drumGain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    drum.connect(lp);
    lp.connect(drumGain);
    this.connectOutput(drumGain, 0.1);
    drum.start(now);
    drum.stop(now + 0.52);
  }

  public stopVhsRewind(): void {
    if (this.musicBusGain && this.ctx) {
      const t = this.ctx.currentTime;
      this.musicBusGain.gain.cancelScheduledValues(t);
      this.musicBusGain.gain.setTargetAtTime(1.0, t, 0.25);
    }
    const src = this.activeRewindSrc;
    const gain = this.activeRewindGain;
    this.activeRewindSrc = null;
    this.activeRewindGain = null;
    if (src && gain && this.ctx) {
      const now = this.ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0.0001, now + 0.035);
      try {
        src.stop(now + 0.04);
      } catch {
        // already stopped
      }
    }
  }

  /**
   * Plays the loud-normalized cassette rewind sample (sliced from 5s+ of the VCR recording),
   * offset-aligned so its authentic mechanical auto-stop CLACK lands right as the cue ball
   * reaches its pre-shot position.
   */
  public playVhsRewind(durationSec = 0.92): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    this.stopVhsRewind();

    const now = ctx.currentTime;
    const d = Math.max(0.3, durationSec);

    if (this.musicBusGain) {
      this.musicBusGain.gain.cancelScheduledValues(now);
      this.musicBusGain.gain.setValueAtTime(0.14, now);
      this.musicBusGain.gain.setValueAtTime(0.14, now + d);
      this.musicBusGain.gain.linearRampToValueAtTime(1.0, now + d + 0.35);
    }

    if (this.vcrRewindBuf) {
      const buf = this.vcrRewindBuf;
      // Last 0.22s of vcr-rewind.wav is the mechanical cassette reel auto-stop clack (at 3.38s..3.60s)
      const clackTail = 0.22;
      const offset = Math.max(0, buf.duration - clackTail - d);
      const playDur = Math.min(buf.duration - offset, d + clackTail);

      const src = ctx.createBufferSource();
      src.buffer = buf;

      const fadeInSec = Math.min(0.28, d * 0.35);
      const targetVol = 0.36;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(targetVol, now + fadeInSec);

      src.connect(gain);
      this.connectOutput(gain, 0.1);
      src.start(now, offset, playDur);

      this.activeRewindSrc = src;
      this.activeRewindGain = gain;
      src.onended = () => {
        if (this.activeRewindSrc === src) {
          this.activeRewindSrc = null;
          this.activeRewindGain = null;
        }
      };
      return;
    }

    // Fallback procedural rewind if WAV has not decoded yet
    const motor = ctx.createOscillator();
    const motorGain = ctx.createGain();
    motor.type = 'triangle';
    motor.frequency.setValueAtTime(310, now);
    motor.frequency.linearRampToValueAtTime(640, now + d * 0.45);
    motor.frequency.linearRampToValueAtTime(430, now + d - 0.04);
    motorGain.gain.setValueAtTime(0.001, now);
    motorGain.gain.linearRampToValueAtTime(0.075, now + 0.06);
    motorGain.gain.setValueAtTime(0.07, now + d - 0.08);
    motorGain.gain.exponentialRampToValueAtTime(0.001, now + d);
    motor.connect(motorGain);
    this.connectOutput(motorGain, 0.18);
    motor.start(now);
    motor.stop(now + d + 0.02);
  }

  public playScratch(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 1. Analog VHS tape-tear noise burst matching GlitchPass frames
    const noiseLen = Math.floor(ctx.sampleRate * 0.24);
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) {
      // Choppy gated static blocks
      const gate = Math.sin(i * 0.045) > -0.25 ? 1 : 0.15;
      ch[i] = (Math.random() * 2 - 1) * gate;
    }
    const staticSrc = ctx.createBufferSource();
    staticSrc.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1350, now);
    bp.Q.setValueAtTime(1.4, now);
    const staticGain = ctx.createGain();
    staticGain.gain.setValueAtTime(0.14, now);
    staticGain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
    staticSrc.connect(bp);
    bp.connect(staticGain);
    this.connectOutput(staticGain, 0.35);
    staticSrc.start(now);

    // 2. Low descending signal-drop buzz
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(170, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.48);
    gain.gain.setValueAtTime(0.085, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(520, now);
    osc.connect(filter);
    filter.connect(gain);
    this.connectOutput(gain, 0.78);
    osc.start(now);
    osc.stop(now + 0.54);
  }

  public playStageClear(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Soft melancholic major-7th dreamcore chord
    const chord = [349.23, 440.0, 523.25, 659.25];
    chord.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = now + i * 0.11;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.095, t + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
      osc.connect(gain);
      this.connectOutput(gain, 0.95);
      osc.start(t);
      osc.stop(t + 0.95);
    });
  }
}
