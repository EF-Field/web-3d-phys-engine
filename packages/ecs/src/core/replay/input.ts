/**
 * What the player did, as the world's input takes it (Input3DSystem): the device events it
 * listens to, reduced to what changes its state. A recorded run keeps them in order; played,
 * they reach the system in place of the devices.
 */
export type InputAction =
  /** A key of the scene's key map went down or up (`repeat`: the device's auto-repeat) */
  | { kind: 'key'; action: string; down: boolean; repeat: boolean }
  /** The cursor moved by this much while locked (pointer lock reports deltas) */
  | { kind: 'look'; dx: number; dy: number }
  /** The cursor moved to this client position while free */
  | { kind: 'move'; x: number; y: number }
  /**
   * A mouse button (a touch is the left one) went down / up on the scene at this client
   * position; `cancelled`: it was taken for another gesture, which is never a click
   */
  | { kind: 'button'; button: number; down: boolean; x: number; y: number; cancelled?: boolean }
  /** The pointer lock was taken or given up */
  | { kind: 'lock'; locked: boolean }
  /**
   * The wheel turned by `deltaY` (pixels) over the scene, the cursor at this point of it in
   * normalized device coordinates
   */
  | { kind: 'wheel'; deltaY: number; ndcX: number; ndcY: number }
  /** Two fingers scaled the camera's distance by `factor` */
  | { kind: 'pinch'; factor: number };
