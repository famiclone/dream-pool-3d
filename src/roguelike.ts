import type { BallState, TableDef } from './types';

export type ItemRarity = 'common' | 'uncommon' | 'rare';
export type ItemKind = 'artifact' | 'consumable';

export type ArtifactId =
  | 'scissors'
  | 'chalk'
  | 'ashtray'
  | 'coin_purse'
  | 'cigarettes'
  | 'mirror'
  | 'twin_cue'
  | 'drain_magnet';

export type ConsumableId = 'matches' | 'candle' | 'glass_marble' | 'magnet_coil';
export type RoguelikeItemId = ArtifactId | ConsumableId;

export type BossModifierId = 'no_aim' | 'slick_floor' | 'sealed_drain' | 'half_shots';

export interface RoguelikeItemDef {
  id: RoguelikeItemId;
  name: string;
  kind: ItemKind;
  rarity: ItemRarity;
  cost: number;
  sellValue: number;
  shortDesc: string;
}

export interface BossModifierDef {
  id: BossModifierId;
  name: string;
  subtitle: string;
  bonusReward: number;
}

export interface ShopOffer {
  uid: number;
  item: RoguelikeItemDef;
  sold: boolean;
}

export interface PocketedBallShotRecord {
  num: number;
  banked: boolean;
  carom: boolean;
  bonusChips: number;
}

export interface ShotScoreBreakdown {
  chips: number;
  mult: number;
  total: number;
  tags: string[];
  triggeredArtifactSlots: number[];
}

export const MAX_ARTIFACTS = 5;
export const MAX_CONSUMABLES = 2;

export const ROGUELIKE_ITEMS: readonly RoguelikeItemDef[] = [
  // Passive 3D Rim Artifacts (8)
  {
    id: 'scissors',
    name: 'SCISSORS',
    kind: 'artifact',
    rarity: 'common',
    cost: 4,
    sellValue: 2,
    shortDesc: '+2 EXTRA OBJECT BALLS ON EVERY RACK',
  },
  {
    id: 'chalk',
    name: 'SOGGY CHALK',
    kind: 'artifact',
    rarity: 'common',
    cost: 4,
    sellValue: 2,
    shortDesc: '+35 CHIPS PER POCKETED BALL',
  },
  {
    id: 'ashtray',
    name: 'BRASS ASHTRAY',
    kind: 'artifact',
    rarity: 'common',
    cost: 5,
    sellValue: 2,
    shortDesc: '+3 MULT FOR EACH BANKED BALL',
  },
  {
    id: 'coin_purse',
    name: 'COIN PURSE',
    kind: 'artifact',
    rarity: 'common',
    cost: 5,
    sellValue: 2,
    shortDesc: '+$3 BLIND PAYOUT & +$3 MAX INTEREST',
  },
  {
    id: 'cigarettes',
    name: 'CIGARETTES',
    kind: 'artifact',
    rarity: 'uncommon',
    cost: 6,
    sellValue: 3,
    shortDesc: '+6 BASE MULT, -1 SHOT PER BLIND',
  },
  {
    id: 'mirror',
    name: 'CRACKED MIRROR',
    kind: 'artifact',
    rarity: 'uncommon',
    cost: 7,
    sellValue: 3,
    shortDesc: 'X1.75 MULT ON CAROM OR 2+ BALL SHOT',
  },
  {
    id: 'twin_cue',
    name: 'TWIN CUE',
    kind: 'artifact',
    rarity: 'rare',
    cost: 9,
    sellValue: 4,
    shortDesc: 'DUPLICATES CUE BALL FOR DUAL SHOTS',
  },
  {
    id: 'drain_magnet',
    name: 'DRAIN MAGNET',
    kind: 'artifact',
    rarity: 'rare',
    cost: 10,
    sellValue: 5,
    shortDesc: '1ST HIT BALL EACH SHOT HOMES TO DRAIN',
  },

  // Single-Use 3D Rim Consumables (4)
  {
    id: 'matches',
    name: 'WET MATCHES',
    kind: 'consumable',
    rarity: 'common',
    cost: 3,
    sellValue: 1,
    shortDesc: 'USE: +2 SHOTS THIS BLIND',
  },
  {
    id: 'candle',
    name: 'MELTING CANDLE',
    kind: 'consumable',
    rarity: 'uncommon',
    cost: 4,
    sellValue: 2,
    shortDesc: 'USE: X2 TOTAL MULT ON NEXT SHOT',
  },
  {
    id: 'glass_marble',
    name: 'GLASS MARBLE',
    kind: 'consumable',
    rarity: 'uncommon',
    cost: 4,
    sellValue: 2,
    shortDesc: 'USE: SPAWN 3 GOLD MARBLES (+80 CHIPS)',
  },
  {
    id: 'magnet_coil',
    name: 'MAGNET COIL',
    kind: 'consumable',
    rarity: 'rare',
    cost: 5,
    sellValue: 2,
    shortDesc: 'USE: +2 DRAIN MAGNET CHARGES THIS SHOT',
  },
];

export const BOSS_MODIFIERS: readonly BossModifierDef[] = [
  {
    id: 'no_aim',
    name: 'BLINDFOLD',
    subtitle: 'NO AIM LINE OR GHOST BALL',
    bonusReward: 2,
  },
  {
    id: 'slick_floor',
    name: 'FLOODED TILE',
    subtitle: 'ULTRA-SLIPPERY WET SURFACE',
    bonusReward: 2,
  },
  {
    id: 'sealed_drain',
    name: 'SEALED DRAIN',
    subtitle: '1 DRAIN POCKET BOLTED SHUT',
    bonusReward: 3,
  },
  {
    id: 'half_shots',
    name: 'DEAD TAPE',
    subtitle: '-2 SHOTS BUDGET, +$4 PAYOUT',
    bonusReward: 4,
  },
];

export function getItemDef(id: RoguelikeItemId): RoguelikeItemDef {
  return ROGUELIKE_ITEMS.find((it) => it.id === id) ?? ROGUELIKE_ITEMS[0];
}

const ANTE_BASE_TARGETS = [220, 920, 3200, 9500, 26000, 70000, 185000, 480000];
const BLIND_MULTS = [1.0, 1.55, 2.35] as const;
const BLIND_NAMES = ['SMALL BLIND', 'BIG BLIND', 'BOSS BLIND'] as const;

export function computeBlindTargetScore(ante: number, blindIdx: 0 | 1 | 2): number {
  const idx = Math.max(0, ante - 1);
  const base =
    idx < ANTE_BASE_TARGETS.length
      ? ANTE_BASE_TARGETS[idx]
      : Math.round(ANTE_BASE_TARGETS[ANTE_BASE_TARGETS.length - 1] * Math.pow(2.55, idx - 7));
  const raw = base * BLIND_MULTS[blindIdx];
  return Math.round(raw / 10) * 10;
}

export class RoguelikeRunState {
  public active = false;
  public ante = 1;
  public blindIdx: 0 | 1 | 2 = 0; // 0 = Small, 1 = Big, 2 = Boss
  public stageIndex = 0;

  public targetScore = 220;
  public roundScore = 0;
  public bestShotScore = 0;
  public blindsCleared = 0;

  public shotsLeft = 6;
  public maxShotsThisBlind = 6;
  public streak = 0;

  public coins = 4;
  public rerollCost = 3;

  public artifacts: ArtifactId[] = [];
  public consumables: ConsumableId[] = [];
  public shopOffers: ShopOffer[] = [];
  private offerUidCounter = 1;

  // Per-blind & per-shot active modifiers
  public bossModifier: BossModifierDef | null = null;
  public sealedPocketIds = new Set<string>();
  public candleDoubleNextShot = false;
  public bonusMagnetChargesThisShot = 0;
  public liveOneTouchCharges = 0;

  // Last shot & payout display info
  public lastShotBreakdown: ShotScoreBreakdown | null = null;
  public lastPayoutSummary = '';

  public startNewRun(totalStages: number): void {
    this.active = true;
    this.ante = 1;
    this.blindIdx = 0;
    this.stageIndex = 0;
    this.coins = 4;
    this.artifacts = [];
    this.consumables = [];
    this.shopOffers = [];
    this.bestShotScore = 0;
    this.blindsCleared = 0;
    this.prepareCurrentBlind(totalStages, true);
  }

  public countArtifact(id: ArtifactId): number {
    let n = 0;
    for (const a of this.artifacts) {
      if (a === id) n++;
    }
    return n;
  }

  public hasArtifact(id: ArtifactId): boolean {
    return this.artifacts.includes(id);
  }

  public getBlindLabel(): string {
    if (this.blindIdx === 2 && this.bossModifier) {
      return `BOSS: ${this.bossModifier.name}`;
    }
    return BLIND_NAMES[this.blindIdx];
  }

  public prepareCurrentBlind(totalStages: number, isFirstBlind = false): void {
    this.targetScore = computeBlindTargetScore(this.ante, this.blindIdx);
    this.roundScore = 0;
    this.streak = 0;
    this.candleDoubleNextShot = false;
    this.bonusMagnetChargesThisShot = 0;
    this.lastShotBreakdown = null;
    this.sealedPocketIds.clear();

    if (isFirstBlind) {
      this.stageIndex = 0;
    } else {
      // Pick a varied stage geometry across blinds
      const step = 1 + Math.floor(Math.random() * Math.max(1, totalStages - 2));
      this.stageIndex = (this.stageIndex + step) % totalStages;
    }

    if (this.blindIdx === 2) {
      const modIdx = (this.ante - 1 + Math.floor(Math.random() * BOSS_MODIFIERS.length)) % BOSS_MODIFIERS.length;
      this.bossModifier = BOSS_MODIFIERS[modIdx];
    } else {
      this.bossModifier = null;
    }

    let shots = 6 - this.countArtifact('cigarettes');
    if (this.bossModifier?.id === 'half_shots') {
      shots -= 2;
    }
    this.maxShotsThisBlind = Math.max(2, shots);
    this.shotsLeft = this.maxShotsThisBlind;
  }

  public configureSealedPockets(table: TableDef): void {
    this.sealedPocketIds.clear();
    if (this.bossModifier?.id === 'sealed_drain' && table.pockets.length > 2) {
      const idx = Math.floor(Math.random() * table.pockets.length);
      this.sealedPocketIds.add(table.pockets[idx].id);
    }
  }

  public getEffectiveFriction(table: TableDef): number {
    if (this.bossModifier?.id === 'slick_floor') {
      return Math.max(0.24, table.defaultFriction * 0.44);
    }
    return table.defaultFriction;
  }

  public isAimGuideAllowed(): boolean {
    return this.bossModifier?.id !== 'no_aim';
  }

  /** Resets per-shot One-Touch Drain charges right when a shot is struck. */
  public prepareShotCharges(): { charges: number } {
    const baseCharges = this.countArtifact('drain_magnet');
    this.liveOneTouchCharges = baseCharges + this.bonusMagnetChargesThisShot;
    this.bonusMagnetChargesThisShot = 0;
    return { charges: this.liveOneTouchCharges };
  }

  public previewIdleMagnetCharges(): number {
    return this.countArtifact('drain_magnet') + this.bonusMagnetChargesThisShot;
  }

  /** Evaluates Balatro-style `CHIPS × MULT` after a non-scratched shot settles. */
  public evaluateShot(
    pocketed: PocketedBallShotRecord[],
    rackCleared: boolean
  ): ShotScoreBreakdown {
    const tags: string[] = [];
    const triggeredArtifactSlots: number[] = [];

    if (pocketed.length === 0) {
      this.streak = 0;
      this.candleDoubleNextShot = false;
      const zero: ShotScoreBreakdown = {
        chips: 0,
        mult: 0,
        total: 0,
        tags: ['MISS'],
        triggeredArtifactSlots: [],
      };
      this.lastShotBreakdown = zero;
      return zero;
    }

    this.streak += 1;

    let chips = 0;
    let bankedCount = 0;
    let caromCount = 0;

    for (const b of pocketed) {
      chips += 45 + b.num * 5 + b.bonusChips;
      if (b.banked) bankedCount += 1;
      if (b.carom) caromCount += 1;
    }

    if (rackCleared) {
      chips += 100;
      tags.push('CLEAR +100C');
    }

    let mult = 1;

    if (this.streak >= 2) {
      const streakBonus = this.streak - 1;
      mult += streakBonus;
      tags.push(`STREAK +${streakBonus}M`);
    }

    if (bankedCount > 0) {
      mult += bankedCount * 2;
      tags.push(`BANK +${bankedCount * 2}M`);
    }

    if (caromCount > 0) {
      mult += caromCount * 2;
      tags.push(`CAROM +${caromCount * 2}M`);
    }

    if (pocketed.length >= 2) {
      const multiX = 1 + (pocketed.length - 1) * 0.65;
      mult *= multiX;
      tags.push(`${pocketed.length}-BALL X${multiX.toFixed(2)}`);
    }

    // Evaluate owned 3D rim artifacts in left-to-right slot order!
    this.artifacts.forEach((artId, slotIdx) => {
      if (artId === 'chalk') {
        const bonus = 35 * pocketed.length;
        chips += bonus;
        triggeredArtifactSlots.push(slotIdx);
      } else if (artId === 'ashtray' && bankedCount > 0) {
        mult += 3 * bankedCount;
        triggeredArtifactSlots.push(slotIdx);
      } else if (artId === 'cigarettes') {
        mult += 6;
        triggeredArtifactSlots.push(slotIdx);
      } else if (artId === 'mirror' && (caromCount > 0 || pocketed.length >= 2)) {
        mult *= 1.75;
        triggeredArtifactSlots.push(slotIdx);
      } else if (artId === 'twin_cue' || artId === 'drain_magnet' || artId === 'scissors') {
        triggeredArtifactSlots.push(slotIdx);
      }
    });

    if (this.candleDoubleNextShot) {
      this.candleDoubleNextShot = false;
      mult *= 2;
      tags.push('CANDLE X2');
    }

    const roundedChips = Math.round(chips);
    const roundedMult = Math.round(mult * 100) / 100;
    const total = Math.round(roundedChips * roundedMult);

    this.roundScore += total;
    if (total > this.bestShotScore) {
      this.bestShotScore = total;
    }

    const breakdown: ShotScoreBreakdown = {
      chips: roundedChips,
      mult: roundedMult,
      total,
      tags,
      triggeredArtifactSlots,
    };
    this.lastShotBreakdown = breakdown;
    return breakdown;
  }

  public onScratchFoul(): void {
    this.streak = 0;
    this.candleDoubleNextShot = false;
    this.lastShotBreakdown = {
      chips: 0,
      mult: 0,
      total: 0,
      tags: ['SCRATCH FOUL'],
      triggeredArtifactSlots: [],
    };
  }

  /** Settles post-Blind `$` payout (base + unused shots + interest + Coin Purse + Boss bonus) & rolls 3 shop offers. */
  public completeBlindAndOpenShop(): void {
    this.blindsCleared += 1;
    const baseReward = this.blindIdx === 0 ? 3 : this.blindIdx === 1 ? 4 : 6;
    const bossExtra = this.bossModifier?.bonusReward ?? 0;
    const purseCount = this.countArtifact('coin_purse');
    const purseBonus = purseCount * 3;
    const maxInterest = 5 + purseCount * 3;
    const interest = Math.min(maxInterest, Math.floor(this.coins / 5));
    const shotsBonus = Math.max(0, this.shotsLeft);

    const earned = baseReward + bossExtra + purseBonus + interest + shotsBonus;
    this.coins += earned;
    this.rerollCost = 3;

    const parts = [`BLIND +$${baseReward + bossExtra}`];
    if (shotsBonus > 0) parts.push(`SHOTS +$${shotsBonus}`);
    if (interest > 0) parts.push(`INT +$${interest}`);
    if (purseBonus > 0) parts.push(`PURSE +$${purseBonus}`);
    this.lastPayoutSummary = `${parts.join(' • ')} = +$${earned}`;

    this.rollShopOffers();
  }

  public advanceToNextBlind(totalStages: number): void {
    if (this.blindIdx < 2) {
      this.blindIdx = (this.blindIdx + 1) as 0 | 1 | 2;
    } else {
      this.blindIdx = 0;
      this.ante += 1;
    }
    this.prepareCurrentBlind(totalStages, false);
  }

  public rollShopOffers(): void {
    const pickedIds = new Set<RoguelikeItemId>();
    const offers: ShopOffer[] = [];

    // Do not offer duplicate Twin Cue if player already owns Twin Cue
    const ownsTwinCue = this.hasArtifact('twin_cue');

    for (let slot = 0; slot < 3; slot++) {
      const roll = Math.random();
      const targetRarity: ItemRarity =
        roll < 0.14 ? 'rare' : roll < 0.46 ? 'uncommon' : 'common';

      let pool = ROGUELIKE_ITEMS.filter(
        (it) =>
          it.rarity === targetRarity &&
          !pickedIds.has(it.id) &&
          !(ownsTwinCue && it.id === 'twin_cue')
      );
      if (pool.length === 0) {
        pool = ROGUELIKE_ITEMS.filter(
          (it) => !pickedIds.has(it.id) && !(ownsTwinCue && it.id === 'twin_cue')
        );
      }
      if (pool.length === 0) break;

      const chosen = pool[Math.floor(Math.random() * pool.length)];
      pickedIds.add(chosen.id);
      offers.push({
        uid: this.offerUidCounter++,
        item: chosen,
        sold: false,
      });
    }

    this.shopOffers = offers;
  }

  public rerollShop(): boolean {
    if (this.coins < this.rerollCost) return false;
    this.coins -= this.rerollCost;
    this.rerollCost += 1;
    this.rollShopOffers();
    return true;
  }

  public canBuyOffer(idx: number): { ok: boolean; reason?: string } {
    const offer = this.shopOffers[idx];
    if (!offer || offer.sold) return { ok: false, reason: 'SOLD OUT' };
    if (this.coins < offer.item.cost) return { ok: false, reason: 'NOT ENOUGH $' };
    if (offer.item.kind === 'artifact' && this.artifacts.length >= MAX_ARTIFACTS) {
      return { ok: false, reason: '5/5 ARTIFACT SLOTS FULL (SELL ONE)' };
    }
    if (offer.item.kind === 'consumable' && this.consumables.length >= MAX_CONSUMABLES) {
      return { ok: false, reason: '2/2 CONSUMABLE SLOTS FULL' };
    }
    return { ok: true };
  }

  public buyOffer(idx: number): boolean {
    const check = this.canBuyOffer(idx);
    if (!check.ok) return false;
    const offer = this.shopOffers[idx];
    this.coins -= offer.item.cost;
    offer.sold = true;
    if (offer.item.kind === 'artifact') {
      this.artifacts.push(offer.item.id as ArtifactId);
    } else {
      this.consumables.push(offer.item.id as ConsumableId);
    }
    return true;
  }

  public sellArtifact(slotIdx: number): number {
    if (slotIdx < 0 || slotIdx >= this.artifacts.length) return 0;
    const [removed] = this.artifacts.splice(slotIdx, 1);
    const val = getItemDef(removed).sellValue;
    this.coins += val;
    return val;
  }

  public sellConsumable(slotIdx: number): number {
    if (slotIdx < 0 || slotIdx >= this.consumables.length) return 0;
    const [removed] = this.consumables.splice(slotIdx, 1);
    const val = getItemDef(removed).sellValue;
    this.coins += val;
    return val;
  }

  public consumeSlot(slotIdx: number): ConsumableId | null {
    if (slotIdx < 0 || slotIdx >= this.consumables.length) return null;
    const [item] = this.consumables.splice(slotIdx, 1);
    if (item === 'matches') {
      this.shotsLeft += 2;
    } else if (item === 'candle') {
      this.candleDoubleNextShot = true;
    } else if (item === 'magnet_coil') {
      this.bonusMagnetChargesThisShot += 2;
    }
    return item;
  }
}

/**
 * Helper resetting per-shot tracking flags on all active balls right before a cue strike.
 */
export function resetShotBallFlags(balls: BallState[]): void {
  for (const b of balls) {
    b.homingPocket = null;
    b.railBounces = 0;
    b.caromTouched = false;
  }
}
