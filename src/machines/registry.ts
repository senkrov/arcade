export type MachineId = 'space_cadet' | 'batman_1991' | 'galaga_1981' | 'video_poker';

export type MachineKind = 'pinball' | 'arcade-crt';

export type MachineControlScheme = 'pinball' | 'arcade-shooter' | 'arcade-4way' | 'video-poker';

export type PlayCameraProfile = 'overhead-pinball' | 'upright-crt';

export interface MachineBayConfig {
  id: MachineId;
  title: string;
  worldX: number;
}

export interface MachineManifest extends MachineBayConfig {
  id: MachineId;
  bayIndex: number;
  slug: string;
  title: string;
  subtitle: string;
  accentHex: string;
  accentColorHex?: number;
  accentGlowRgba: string;
  worldX: number;
  /** Cabinet architecture class (`'pinball'` default when omitted for backward compatibility) */
  machineKind?: MachineKind;
  /** Active input mapping & touch control layout (`'pinball'` default when omitted) */
  controlScheme?: MachineControlScheme;
  /** Play View camera orientation profile (`'overhead-pinball'` default when omitted) */
  playCameraProfile?: PlayCameraProfile;
  /** Whether pressing Escape mid-run auto-pauses the simulation instead of letting it run live */
  autoPauseOnEscape?: boolean;
}

export function getManifestMachineKind(manifest: Pick<MachineManifest, 'machineKind'>): MachineKind {
  return manifest.machineKind ?? 'pinball';
}

export function getManifestControlScheme(
  manifest: Pick<MachineManifest, 'controlScheme' | 'machineKind'>,
): MachineControlScheme {
  if (manifest.controlScheme) return manifest.controlScheme;
  return manifest.machineKind === 'arcade-crt' ? 'arcade-shooter' : 'pinball';
}

export function getManifestPlayCameraProfile(
  manifest: Pick<MachineManifest, 'playCameraProfile' | 'machineKind'>,
): PlayCameraProfile {
  if (manifest.playCameraProfile) return manifest.playCameraProfile;
  return manifest.machineKind === 'arcade-crt' ? 'upright-crt' : 'overhead-pinball';
}

export const BAY_SPACING = 1.65;

export function computeBayWorldX(index: number, totalCount: number): number {
  const safeCount = Math.max(1, totalCount);
  const raw = (index - (safeCount - 1) / 2) * BAY_SPACING;
  const rounded = Number(raw.toFixed(6));
  return rounded === 0 ? 0 : rounded;
}

export function getManifestAccentColorHex(manifest: MachineManifest): number {
  if (typeof manifest.accentColorHex === 'number' && Number.isFinite(manifest.accentColorHex)) {
    return manifest.accentColorHex;
  }
  const parsed = Number.parseInt(manifest.accentHex.replace(/^#/, ''), 16);
  return Number.isFinite(parsed) ? parsed : 0x38bdf8;
}

const RAW_MACHINE_MANIFESTS: ReadonlyArray<Omit<MachineManifest, 'bayIndex' | 'worldX'>> = [
  {
    id: 'space_cadet',
    slug: 'space-cadet',
    title: 'SPACE CADET',
    subtitle: 'ORBITAL PINBALL • 1995',
    accentHex: '#38bdf8',
    accentColorHex: 0x38bdf8,
    accentGlowRgba: 'rgba(56, 189, 248, 0.42)',
    machineKind: 'pinball',
    controlScheme: 'pinball',
    playCameraProfile: 'overhead-pinball',
    autoPauseOnEscape: false,
  },
  {
    id: 'batman_1991',
    slug: 'batman-1991',
    title: 'BATMAN',
    subtitle: 'DATA EAST • 1991',
    accentHex: '#fbbf24',
    accentColorHex: 0xfbbf24,
    accentGlowRgba: 'rgba(251, 191, 36, 0.42)',
    machineKind: 'pinball',
    controlScheme: 'pinball',
    playCameraProfile: 'overhead-pinball',
    autoPauseOnEscape: false,
  },
  {
    id: 'galaga_1981',
    slug: 'galaga',
    title: 'GALAGA',
    subtitle: 'STARFIGHTER • 1981',
    accentHex: '#ef4444',
    accentColorHex: 0xef4444,
    accentGlowRgba: 'rgba(239, 68, 68, 0.44)',
    machineKind: 'arcade-crt',
    controlScheme: 'arcade-shooter',
    playCameraProfile: 'upright-crt',
    autoPauseOnEscape: true,
  },
  {
    id: 'video_poker',
    slug: 'video-poker',
    title: 'VIDEO POKER',
    subtitle: 'ROYAL DRAW • 1994',
    accentHex: '#10b981',
    accentColorHex: 0x10b981,
    accentGlowRgba: 'rgba(16, 185, 129, 0.44)',
    machineKind: 'arcade-crt',
    controlScheme: 'video-poker',
    playCameraProfile: 'upright-crt',
    autoPauseOnEscape: true,
  },
];

export const MACHINE_REGISTRY: readonly MachineManifest[] = RAW_MACHINE_MANIFESTS.map(
  (manifest, index, all) => ({
    ...manifest,
    bayIndex: index,
    worldX: computeBayWorldX(index, all.length),
  }),
);

export function normalizeMachineManifests(
  raw: readonly MachineManifest[],
): readonly MachineManifest[] {
  if (raw === MACHINE_REGISTRY) {
    return MACHINE_REGISTRY;
  }
  const count = raw.length;
  const seenWorldX = new Set<number>();
  let needsRecomputeWorldX = false;
  for (let i = 0; i < count; i++) {
    const wx = raw[i].worldX;
    if (!Number.isFinite(wx) || seenWorldX.has(wx)) {
      needsRecomputeWorldX = true;
      break;
    }
    seenWorldX.add(wx);
  }
  return raw.map((m, index) => ({
    ...m,
    bayIndex: index,
    worldX: needsRecomputeWorldX ? computeBayWorldX(index, count) : m.worldX,
  }));
}

export function buildBayConfigs(
  manifests: readonly MachineManifest[] = MACHINE_REGISTRY,
): readonly MachineBayConfig[] {
  const totalCount = manifests.length;
  return manifests.map((manifest, index) => ({
    id: manifest.id,
    title: manifest.title,
    worldX: computeBayWorldX(index, totalCount),
  }));
}

export const ARCADE_BAYS: readonly MachineBayConfig[] = buildBayConfigs(MACHINE_REGISTRY);

export function getMachineManifest(
  id: MachineId,
  manifests: readonly MachineManifest[] = MACHINE_REGISTRY,
): MachineManifest {
  const found = manifests.find((m) => m.id === id);
  return found ?? manifests[0] ?? MACHINE_REGISTRY[0];
}

export function getMachineSlug(
  id: MachineId,
  manifests: readonly MachineManifest[] = MACHINE_REGISTRY,
): string {
  const found = manifests.find((m) => m.id === id);
  return found ? found.slug : id.replace(/_/g, '-');
}

function normalizeBasePath(basePath = ''): string {
  const trimmed = basePath.trim().split('?')[0].split('#')[0].replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function buildMachinePath(
  mode: 'ARCADE' | 'PLAY',
  id: MachineId,
  basePath = '',
  manifests: readonly MachineManifest[] = MACHINE_REGISTRY,
): string {
  const prefix = normalizeBasePath(basePath);
  if (mode === 'PLAY') {
    return `${prefix}/play/${getMachineSlug(id, manifests)}`;
  }
  return prefix || '/';
}

export function resolveMachineFromPathname(
  pathname: string,
  basePath = '',
  manifests: readonly MachineManifest[] = MACHINE_REGISTRY,
): MachineId | null {
  const rawClean = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '');
  const cleanPath = rawClean.startsWith('/') ? rawClean : `/${rawClean}`;
  const prefix = normalizeBasePath(basePath);

  let subPath = cleanPath;
  if (prefix) {
    const lowerClean = cleanPath.toLowerCase();
    const lowerPrefix = prefix.toLowerCase();
    if (lowerClean === lowerPrefix) {
      return null;
    }
    if (lowerClean.startsWith(`${lowerPrefix}/`)) {
      subPath = cleanPath.slice(prefix.length);
    } else {
      return null;
    }
  }

  const match = /^\/play\/([^/]+)$/i.exec(subPath);
  if (!match) return null;

  let decoded = '';
  try {
    decoded = decodeURIComponent(match[1]).toLowerCase();
  } catch {
    return null;
  }

  const found = manifests.find(
    (m) => m.slug.toLowerCase() === decoded || m.id.toLowerCase() === decoded,
  );
  return found ? found.id : null;
}
