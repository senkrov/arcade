import * as THREE from 'three';
import { TABLE } from '../config/tableLayout';

/**
 * Skeuomorphic remaining ball tray controller mounted directly inside the
 * Blender-exported `BallTray_Root` recess on the lower cabinet apron beside the shooter lane.
 * Physically displays 0..3 actual 3D metallic steel pinballs waiting in the clear-windowed trough.
 */
export class BallTrayView {
  private readonly ballMeshes: THREE.Mesh[] = [];
  private readonly slotOffsets: number[] = [];
  private currentCount: number = TABLE.ballsPerGame;

  constructor(trayRoot: THREE.Object3D, pinballPrototype: THREE.Mesh) {
    const spacing = TABLE.ballRadius * 2.18;
    const baseRightX = spacing; // Rightmost ball sits closest to the shooter lane feed lip

    for (let i = 0; i < TABLE.ballsPerGame; i++) {
      const slotX = baseRightX - i * spacing;
      this.slotOffsets.push(slotX);

      const ball = pinballPrototype.clone();
      ball.name = `BallTray_SpareBall_${i}`;
      ball.position.set(slotX, 0.0005, 0);
      ball.visible = true;
      ball.castShadow = true;
      ball.receiveShadow = true;
      this.ballMeshes.push(ball);
      trayRoot.add(ball);
    }
  }

  /**
   * Smoothly shift remaining waiting balls right toward the shooter lane feed lip
   * as balls leave the tray (3 in idle -> 2 during Ball 1 -> 1 during Ball 2 -> 0 during Ball 3).
   */
  public update(ballsInTray: number, dt: number): void {
    const clamped = Math.max(0, Math.min(TABLE.ballsPerGame, ballsInTray));
    this.currentCount = clamped;

    for (let i = 0; i < this.ballMeshes.length; i++) {
      const mesh = this.ballMeshes[i];
      const shouldShow = i < this.currentCount;
      mesh.visible = shouldShow;
      if (shouldShow) {
        const targetX = this.slotOffsets[i];
        mesh.position.x += (targetX - mesh.position.x) * Math.min(1, 14 * dt);
      }
    }
  }
}
