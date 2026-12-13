import { useWorkbench } from './hooks';
import { PerformancePanel } from './PerformancePanel';
import { ViewGizmo } from './ViewGizmo';

/**
 * The viewport's own readouts, in the right-hand column under the corner controls (beside the
 * inspector while it is open): the view gizmo, and the performance readings when switched on.
 */
export function ViewportCorner() {
  const inspectorOpen = useWorkbench((state) => state.layout.inspectorOpen);
  const fpsVisible = useWorkbench((state) => state.layout.fpsVisible);
  return (
    <div
      className={`hgrp-viewport-corner${inspectorOpen ? ' hgrp-viewport-corner--beside-inspector' : ''}`}
    >
      <ViewGizmo />
      {fpsVisible && <PerformancePanel />}
    </div>
  );
}
