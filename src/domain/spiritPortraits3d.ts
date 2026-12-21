import { resolveSpiritGuitarFaction, type GuitarFactionId } from './factions'

/**
 * v9 Unique 1:1 Luminous Storybook Fantasy Scene Portraits for all 200 Spirit Cards + Summon Token.
 *
 * - 201 unique 600x800 full-bleed WebP illustrations (0 duplicates, 0 shared slots).
 * - Zero default cartoon protagonists (胖哒 / 墨墨 / 阿橘 / 莉莉 / 阿萌 / 奇奇 / 小红狐狸 / 蓝恐龙等).
 * - Strictly differentiated creature species across all 6 Guitar Factions:
 *   指弹 (Forest/Woodland Sprites) / 弹唱 (Meadow Campfire Bards) / 古典 (Moonlit Celestial Wildlife) /
 *   尤克里里 (Tropical Island & Reef Creatures) / 贝斯 (Chubby Harbor Gentle-Giants) /
 *   电吉他 (Lightning & Star-Storm Rockers).
 * - All filenames carry 12-hex SHA-256 content hashes for automatic cache busting and satisfy
 *   `REDISTRIBUTABLE_DIST_PATHS` in `scripts/release-public-assets.mjs`.
 */

export type Spirit3dPortraitSpec =
  | {
      mode: 'full3d'
      primaryUrl: string
      fallbackBackdropUrl: string
      fallbackCharacterUrl: string
      objectPosition?: string
    }
  | {
      mode: 'diorama'
      backdropUrl: string
      backdropPosition: string
      characterUrl: string
      characterScale: number
      characterFlip?: boolean
      propUrl?: string
      spotlightColor: string
    }

export const TOKEN_ISLAND_BREEZE_PORTRAIT_URL = './assets/spirit-portrait-201-4d58679a5411.webp'

/** Complete 1:1 unique portrait map for all 200 Spirit Cards (spirit-001..spirit-200) */
export const SPIRIT_PORTRAITS_V9: Readonly<Record<string, string>> = {
  'spirit-001': './assets/spirit-portrait-001-0ef94471ef00.webp',
  'spirit-002': './assets/spirit-portrait-002-4fd283e5f34b.webp',
  'spirit-003': './assets/spirit-portrait-003-dfab5b2116b6.webp',
  'spirit-004': './assets/spirit-portrait-004-284e3d1a4ebd.webp',
  'spirit-005': './assets/spirit-portrait-005-d7127dcd6c95.webp',
  'spirit-006': './assets/spirit-portrait-006-efe21fa46a6b.webp',
  'spirit-007': './assets/spirit-portrait-007-66396a940433.webp',
  'spirit-008': './assets/spirit-portrait-008-fc8482fd7709.webp',
  'spirit-009': './assets/spirit-portrait-009-ec2d88220a51.webp',
  'spirit-010': './assets/spirit-portrait-010-a014a5a0637f.webp',
  'spirit-011': './assets/spirit-portrait-011-82031b109843.webp',
  'spirit-012': './assets/spirit-portrait-012-35349345e6ab.webp',
  'spirit-013': './assets/spirit-portrait-013-2c4c21d26731.webp',
  'spirit-014': './assets/spirit-portrait-014-94f4ec9adbc9.webp',
  'spirit-015': './assets/spirit-portrait-015-794c29e5e311.webp',
  'spirit-016': './assets/spirit-portrait-016-ac18cc76721a.webp',
  'spirit-017': './assets/spirit-portrait-017-3c4443973637.webp',
  'spirit-018': './assets/spirit-portrait-018-2c36f7bb7bce.webp',
  'spirit-019': './assets/spirit-portrait-019-baee15b0b6b3.webp',
  'spirit-020': './assets/spirit-portrait-020-50cb6932b596.webp',
  'spirit-021': './assets/spirit-portrait-021-5865679e133a.webp',
  'spirit-022': './assets/spirit-portrait-022-218f0105c5c5.webp',
  'spirit-023': './assets/spirit-portrait-023-a53bc4bcef4a.webp',
  'spirit-024': './assets/spirit-portrait-024-be79ea19ed42.webp',
  'spirit-025': './assets/spirit-portrait-025-e96d9bf403d7.webp',
  'spirit-026': './assets/spirit-portrait-026-1bced0611875.webp',
  'spirit-027': './assets/spirit-portrait-027-b862bc09dcb2.webp',
  'spirit-028': './assets/spirit-portrait-028-6d04b0b6d447.webp',
  'spirit-029': './assets/spirit-portrait-029-0388473db495.webp',
  'spirit-030': './assets/spirit-portrait-030-5c532656894a.webp',
  'spirit-031': './assets/spirit-portrait-031-07451fdca07b.webp',
  'spirit-032': './assets/spirit-portrait-032-77d1d8424494.webp',
  'spirit-033': './assets/spirit-portrait-033-8c2e92338693.webp',
  'spirit-034': './assets/spirit-portrait-034-68eb285395be.webp',
  'spirit-035': './assets/spirit-portrait-035-76511dc3f45e.webp',
  'spirit-036': './assets/spirit-portrait-036-707a52d6de81.webp',
  'spirit-037': './assets/spirit-portrait-037-0c7c714e5c85.webp',
  'spirit-038': './assets/spirit-portrait-038-09e774946010.webp',
  'spirit-039': './assets/spirit-portrait-039-1c90a48225ee.webp',
  'spirit-040': './assets/spirit-portrait-040-38e96bda323c.webp',
  'spirit-041': './assets/spirit-portrait-041-b6568aa3f801.webp',
  'spirit-042': './assets/spirit-portrait-042-00aa89a19acf.webp',
  'spirit-043': './assets/spirit-portrait-043-d2bdb441ab7b.webp',
  'spirit-044': './assets/spirit-portrait-044-23ec8fd2f370.webp',
  'spirit-045': './assets/spirit-portrait-045-dea7b156bcb1.webp',
  'spirit-046': './assets/spirit-portrait-046-49d9874894c3.webp',
  'spirit-047': './assets/spirit-portrait-047-a6a13bb2387e.webp',
  'spirit-048': './assets/spirit-portrait-048-dc0e9713c26d.webp',
  'spirit-049': './assets/spirit-portrait-049-f1b184c57933.webp',
  'spirit-050': './assets/spirit-portrait-050-b8da24e46edc.webp',
  'spirit-051': './assets/spirit-portrait-051-91afb0ca3a95.webp',
  'spirit-052': './assets/spirit-portrait-052-1603ee9c0068.webp',
  'spirit-053': './assets/spirit-portrait-053-992b60c9fc90.webp',
  'spirit-054': './assets/spirit-portrait-054-4721d73f1c9b.webp',
  'spirit-055': './assets/spirit-portrait-055-c69688145939.webp',
  'spirit-056': './assets/spirit-portrait-056-209b83c79069.webp',
  'spirit-057': './assets/spirit-portrait-057-fa743d9d072a.webp',
  'spirit-058': './assets/spirit-portrait-058-2a6d6d4fa18a.webp',
  'spirit-059': './assets/spirit-portrait-059-124b8c7265b8.webp',
  'spirit-060': './assets/spirit-portrait-060-9f854507212e.webp',
  'spirit-061': './assets/spirit-portrait-061-8f449e582e37.webp',
  'spirit-062': './assets/spirit-portrait-062-677477ccf0e2.webp',
  'spirit-063': './assets/spirit-portrait-063-c573b47ac569.webp',
  'spirit-064': './assets/spirit-portrait-064-70af03a1c1c3.webp',
  'spirit-065': './assets/spirit-portrait-065-2f441fbd5910.webp',
  'spirit-066': './assets/spirit-portrait-066-35b31f1ae6b7.webp',
  'spirit-067': './assets/spirit-portrait-067-62dfb5bb6561.webp',
  'spirit-068': './assets/spirit-portrait-068-a409ffa9f645.webp',
  'spirit-069': './assets/spirit-portrait-069-e82ab35a4953.webp',
  'spirit-070': './assets/spirit-portrait-070-abe9f5db6689.webp',
  'spirit-071': './assets/spirit-portrait-071-cc613903ff9c.webp',
  'spirit-072': './assets/spirit-portrait-072-c58034e320e9.webp',
  'spirit-073': './assets/spirit-portrait-073-28f5ac0f0450.webp',
  'spirit-074': './assets/spirit-portrait-074-d92d285ae853.webp',
  'spirit-075': './assets/spirit-portrait-075-e8361c31c2b5.webp',
  'spirit-076': './assets/spirit-portrait-076-2ce834a763d5.webp',
  'spirit-077': './assets/spirit-portrait-077-3636592b90fb.webp',
  'spirit-078': './assets/spirit-portrait-078-4cff6d3d5fd7.webp',
  'spirit-079': './assets/spirit-portrait-079-990234b249d4.webp',
  'spirit-080': './assets/spirit-portrait-080-8e79ae122bac.webp',
  'spirit-081': './assets/spirit-portrait-081-5d3e1eee401d.webp',
  'spirit-082': './assets/spirit-portrait-082-b680e6850634.webp',
  'spirit-083': './assets/spirit-portrait-083-2859e20ebd3f.webp',
  'spirit-084': './assets/spirit-portrait-084-dba4fbc75f6f.webp',
  'spirit-085': './assets/spirit-portrait-085-35925af9a03f.webp',
  'spirit-086': './assets/spirit-portrait-086-740338610a4e.webp',
  'spirit-087': './assets/spirit-portrait-087-55cf9ae8c3f5.webp',
  'spirit-088': './assets/spirit-portrait-088-c8ef35ce36a2.webp',
  'spirit-089': './assets/spirit-portrait-089-a2b5b112d890.webp',
  'spirit-090': './assets/spirit-portrait-090-46d906a91572.webp',
  'spirit-091': './assets/spirit-portrait-091-b245641ca928.webp',
  'spirit-092': './assets/spirit-portrait-092-94639ca95c9a.webp',
  'spirit-093': './assets/spirit-portrait-093-d234023e66f8.webp',
  'spirit-094': './assets/spirit-portrait-094-d94206ec91ff.webp',
  'spirit-095': './assets/spirit-portrait-095-f4381675ad55.webp',
  'spirit-096': './assets/spirit-portrait-096-57cfea4f8fa6.webp',
  'spirit-097': './assets/spirit-portrait-097-d19510d4178d.webp',
  'spirit-098': './assets/spirit-portrait-098-7c35a2bb41c0.webp',
  'spirit-099': './assets/spirit-portrait-099-ad050fe1690b.webp',
  'spirit-100': './assets/spirit-portrait-100-f09511c9b6d1.webp',
  'spirit-101': './assets/spirit-portrait-101-4ef387755a69.webp',
  'spirit-102': './assets/spirit-portrait-102-c0e49f3fc350.webp',
  'spirit-103': './assets/spirit-portrait-103-43dba3dc5305.webp',
  'spirit-104': './assets/spirit-portrait-104-27c5eec5224c.webp',
  'spirit-105': './assets/spirit-portrait-105-15c6d283845f.webp',
  'spirit-106': './assets/spirit-portrait-106-740dcf67b0d9.webp',
  'spirit-107': './assets/spirit-portrait-107-23868e9e49f9.webp',
  'spirit-108': './assets/spirit-portrait-108-c9115c6654a7.webp',
  'spirit-109': './assets/spirit-portrait-109-3f384e4c52f5.webp',
  'spirit-110': './assets/spirit-portrait-110-6ed981dd7676.webp',
  'spirit-111': './assets/spirit-portrait-111-675c96646884.webp',
  'spirit-112': './assets/spirit-portrait-112-5917ecf24666.webp',
  'spirit-113': './assets/spirit-portrait-113-5847c42b2e4a.webp',
  'spirit-114': './assets/spirit-portrait-114-fc34aeeaee54.webp',
  'spirit-115': './assets/spirit-portrait-115-dc3a2a2f2a4f.webp',
  'spirit-116': './assets/spirit-portrait-116-3728f44c2962.webp',
  'spirit-117': './assets/spirit-portrait-117-2b1fe7f559cb.webp',
  'spirit-118': './assets/spirit-portrait-118-295e25827f0a.webp',
  'spirit-119': './assets/spirit-portrait-119-b88be9a414fd.webp',
  'spirit-120': './assets/spirit-portrait-120-e384bdc76c59.webp',
  'spirit-121': './assets/spirit-portrait-121-5b80eb19a23d.webp',
  'spirit-122': './assets/spirit-portrait-122-5230be9f54a3.webp',
  'spirit-123': './assets/spirit-portrait-123-0afaa5cbcb73.webp',
  'spirit-124': './assets/spirit-portrait-124-745fd4ef2d19.webp',
  'spirit-125': './assets/spirit-portrait-125-4849e2080dd4.webp',
  'spirit-126': './assets/spirit-portrait-126-c06c54ecebbb.webp',
  'spirit-127': './assets/spirit-portrait-127-595b326ceff3.webp',
  'spirit-128': './assets/spirit-portrait-128-9e1e6e31cd5f.webp',
  'spirit-129': './assets/spirit-portrait-129-a4f77d38b64c.webp',
  'spirit-130': './assets/spirit-portrait-130-010a6cd9aad7.webp',
  'spirit-131': './assets/spirit-portrait-131-76727492cb7b.webp',
  'spirit-132': './assets/spirit-portrait-132-1f863e4401bf.webp',
  'spirit-133': './assets/spirit-portrait-133-53c5d3cb600b.webp',
  'spirit-134': './assets/spirit-portrait-134-3bcf47d194c1.webp',
  'spirit-135': './assets/spirit-portrait-135-22435f4d7312.webp',
  'spirit-136': './assets/spirit-portrait-136-a2bfcae63011.webp',
  'spirit-137': './assets/spirit-portrait-137-a65d444c46fc.webp',
  'spirit-138': './assets/spirit-portrait-138-afbd5ec22798.webp',
  'spirit-139': './assets/spirit-portrait-139-95566fed9a40.webp',
  'spirit-140': './assets/spirit-portrait-140-4461388ce0f5.webp',
  'spirit-141': './assets/spirit-portrait-141-fcfc0a1f17c0.webp',
  'spirit-142': './assets/spirit-portrait-142-cdaef9dc6af2.webp',
  'spirit-143': './assets/spirit-portrait-143-6f6b84d6f1c3.webp',
  'spirit-144': './assets/spirit-portrait-144-d7f67bc9e7b5.webp',
  'spirit-145': './assets/spirit-portrait-145-6efb5f709edf.webp',
  'spirit-146': './assets/spirit-portrait-146-178a429f16b6.webp',
  'spirit-147': './assets/spirit-portrait-147-d7dd890b50cd.webp',
  'spirit-148': './assets/spirit-portrait-148-f2ae9624b60f.webp',
  'spirit-149': './assets/spirit-portrait-149-4dc42c05b8d5.webp',
  'spirit-150': './assets/spirit-portrait-150-965e12e39e53.webp',
  'spirit-151': './assets/spirit-portrait-151-e44b9d1921a2.webp',
  'spirit-152': './assets/spirit-portrait-152-3eb96fad808e.webp',
  'spirit-153': './assets/spirit-portrait-153-aa0ad7916825.webp',
  'spirit-154': './assets/spirit-portrait-154-982381d8577d.webp',
  'spirit-155': './assets/spirit-portrait-155-e3653d21eb80.webp',
  'spirit-156': './assets/spirit-portrait-156-c91d32ae165e.webp',
  'spirit-157': './assets/spirit-portrait-157-4ab74e6cf45c.webp',
  'spirit-158': './assets/spirit-portrait-158-db53019d57de.webp',
  'spirit-159': './assets/spirit-portrait-159-704bae2d1373.webp',
  'spirit-160': './assets/spirit-portrait-160-739d196a175a.webp',
  'spirit-161': './assets/spirit-portrait-161-a505665a0a5c.webp',
  'spirit-162': './assets/spirit-portrait-162-a635be026fde.webp',
  'spirit-163': './assets/spirit-portrait-163-75cc469129df.webp',
  'spirit-164': './assets/spirit-portrait-164-c77a323bcfda.webp',
  'spirit-165': './assets/spirit-portrait-165-0c8e41b86f52.webp',
  'spirit-166': './assets/spirit-portrait-166-da40b77ff8d2.webp',
  'spirit-167': './assets/spirit-portrait-167-587d8b198b03.webp',
  'spirit-168': './assets/spirit-portrait-168-a99865df4b95.webp',
  'spirit-169': './assets/spirit-portrait-169-49715051cb49.webp',
  'spirit-170': './assets/spirit-portrait-170-718604801af8.webp',
  'spirit-171': './assets/spirit-portrait-171-6fc5c15330fd.webp',
  'spirit-172': './assets/spirit-portrait-172-cc91454eec51.webp',
  'spirit-173': './assets/spirit-portrait-173-c6d93b6cf86f.webp',
  'spirit-174': './assets/spirit-portrait-174-777c3cfeb2fb.webp',
  'spirit-175': './assets/spirit-portrait-175-7d4bffbd00f0.webp',
  'spirit-176': './assets/spirit-portrait-176-92ec53653298.webp',
  'spirit-177': './assets/spirit-portrait-177-ec1e69767cfc.webp',
  'spirit-178': './assets/spirit-portrait-178-200602c2fda1.webp',
  'spirit-179': './assets/spirit-portrait-179-9c91aebb56af.webp',
  'spirit-180': './assets/spirit-portrait-180-daabb6a795dd.webp',
  'spirit-181': './assets/spirit-portrait-181-4da1d4c4db67.webp',
  'spirit-182': './assets/spirit-portrait-182-f91a139e371a.webp',
  'spirit-183': './assets/spirit-portrait-183-496e420310a2.webp',
  'spirit-184': './assets/spirit-portrait-184-1e382936921f.webp',
  'spirit-185': './assets/spirit-portrait-185-73fe4686f2d1.webp',
  'spirit-186': './assets/spirit-portrait-186-4fa423a3ff8f.webp',
  'spirit-187': './assets/spirit-portrait-187-62431e24f7b9.webp',
  'spirit-188': './assets/spirit-portrait-188-1ecb642b6115.webp',
  'spirit-189': './assets/spirit-portrait-189-d9bfbfab591b.webp',
  'spirit-190': './assets/spirit-portrait-190-99ccf2088550.webp',
  'spirit-191': './assets/spirit-portrait-191-5b43833c5d66.webp',
  'spirit-192': './assets/spirit-portrait-192-e77e86aa750b.webp',
  'spirit-193': './assets/spirit-portrait-193-c1b6780da036.webp',
  'spirit-194': './assets/spirit-portrait-194-6322f4a9399e.webp',
  'spirit-195': './assets/spirit-portrait-195-4551990ed79f.webp',
  'spirit-196': './assets/spirit-portrait-196-8dc2c1140031.webp',
  'spirit-197': './assets/spirit-portrait-197-10417b91a7ef.webp',
  'spirit-198': './assets/spirit-portrait-198-6e7ea8d31ec2.webp',
  'spirit-199': './assets/spirit-portrait-199-2a76e5696c3b.webp',
  'spirit-200': './assets/spirit-portrait-200-79d53d8b23d6.webp',
}

/** Backwards-compatible alias referencing the full 200-card v9 storybook set */
export const UPGRADED_NATIVE_3D_PORTRAITS: Readonly<Record<string, string>> = SPIRIT_PORTRAITS_V9

const FACTION_DEFAULT_PORTRAIT: Record<GuitarFactionId, string> = {
  fingerstyle: './assets/spirit-portrait-001-0ef94471ef00.webp',
  strum_vocal: './assets/spirit-portrait-002-4fd283e5f34b.webp',
  classical: './assets/spirit-portrait-003-dfab5b2116b6.webp',
  ukulele: './assets/spirit-portrait-004-284e3d1a4ebd.webp',
  bass: './assets/spirit-portrait-005-d7127dcd6c95.webp',
  electric: './assets/spirit-portrait-006-efe21fa46a6b.webp',
}

export function resolveSpirit3dPortrait(
  cardId: string,
  explicitFaction?: string,
): Spirit3dPortraitSpec {
  const normalizedId = cardId.startsWith('spirit:') ? cardId.slice(7) : cardId
  const factionId = resolveSpiritGuitarFaction(normalizedId, explicitFaction)
  const fallbackUrl = FACTION_DEFAULT_PORTRAIT[factionId]

  if (normalizedId === 'token-island-breeze') {
    return {
      mode: 'full3d',
      primaryUrl: TOKEN_ISLAND_BREEZE_PORTRAIT_URL,
      fallbackBackdropUrl: fallbackUrl,
      fallbackCharacterUrl: fallbackUrl,
      objectPosition: 'center 48%',
    }
  }

  const exactPortrait = SPIRIT_PORTRAITS_V9[normalizedId]
  if (exactPortrait) {
    return {
      mode: 'full3d',
      primaryUrl: exactPortrait,
      fallbackBackdropUrl: fallbackUrl,
      fallbackCharacterUrl: fallbackUrl,
      objectPosition: 'center 48%',
    }
  }

  return {
    mode: 'full3d',
    primaryUrl: fallbackUrl,
    fallbackBackdropUrl: fallbackUrl,
    fallbackCharacterUrl: fallbackUrl,
    objectPosition: 'center 48%',
  }
}
