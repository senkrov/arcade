import type { UprightCrtVisualManifest } from '../../scene/UnifiedMachineLoader';
import { VP_LOGICAL_HEIGHT, VP_LOGICAL_WIDTH } from './types';

/**
 * 1:1 visual & camera geometry manifest for Machine #4 — Upright Casino-Arcade Video Poker Cabinet.
 * Coordinates mirror `blender_scripts/video_poker_cabinet.py` (`video_poker_cabinet.glb`) and
 * `scripts/build_video_poker_textures.py` (`public/assets/textures/video_poker/*.webp`).
 */
export const VIDEO_POKER_VISUAL_MANIFEST: UprightCrtVisualManifest = {
  kind: 'arcade-crt',
  id: 'video_poker',
  cabinetModelUrl: '/assets/models/video_poker_cabinet.glb',
  textures: {
    marqueeUrl: '/assets/textures/video_poker/marquee.webp',
    sidesUrl: '/assets/textures/video_poker/cabinet_sides.webp',
    frontUrl: '/assets/textures/video_poker/cabinet_front.webp',
    bezelUrl: '/assets/textures/video_poker/bezel.webp',
    controlPanelUrl: '/assets/textures/video_poker/control_panel.webp',
  },
  crtLogicalWidth: VP_LOGICAL_WIDTH,
  crtLogicalHeight: VP_LOGICAL_HEIGHT,
  crtFullScale: 2,
  crtCurvature: 0.020,
  // Recessed center of curved 4:3 landscape CRT_Screen (0.480m W x 0.360m H) along 17.1-deg tilted bay
  crtCenterY: 1.1859,
  crtCenterZ: -0.0834,
  crtTiltRad: 0.2985,
  crtWidth: 0.4800,
  crtHeight: 0.3600,
  marqueeTintHex: 0xffffff,
  sideFallbackColorHex: 0x062c21,
};
