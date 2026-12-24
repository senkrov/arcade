import type { UprightCrtVisualManifest } from '../../scene/UnifiedMachineLoader';

/**
 * 1:1 visual & camera geometry manifest for Machine #3 — 1981 Galaga Upright Arcade Cabinet.
 * Coordinates mirror `blender_scripts/galaga_cabinet.py` (`galaga_cabinet.glb`) and
 * `scripts/build_galaga_textures.py` (`public/assets/textures/galaga/*.webp`).
 */
export const GALAGA_VISUAL_MANIFEST: UprightCrtVisualManifest = {
  kind: 'arcade-crt',
  id: 'galaga_1981',
  cabinetModelUrl: '/assets/models/galaga_cabinet.glb',
  textures: {
    marqueeUrl: '/assets/textures/galaga/marquee.webp',
    sidesUrl: '/assets/textures/galaga/cabinet_sides.webp',
    frontUrl: '/assets/textures/galaga/cabinet_front.webp',
    bezelUrl: '/assets/textures/galaga/bezel.webp',
    controlPanelUrl: '/assets/textures/galaga/control_panel.webp',
  },
  crtLogicalWidth: 224,
  crtLogicalHeight: 288,
  crtFullScale: 2,
  crtCurvature: 0.022,
  // Recessed center of curved CRT_Screen along 17.1-deg tilted monitor bay
  crtCenterY: 1.1859,
  crtCenterZ: -0.0834,
  crtTiltRad: 0.2985,
  crtWidth: 0.3733,
  crtHeight: 0.4800,
  marqueeTintHex: 0xffffff,
  sideFallbackColorHex: 0x0a102a,
};
