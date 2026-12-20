import { PerformancePanel } from '../hgrp/components/PerformancePanel';
import { ViewGizmo } from '../hgrp/components/ViewGizmo';

/**
 * The viewport's own readouts, in the right-hand column under the corner controls (beside the
 * inspector while it is open): the view gizmo, and the performance readings when switched on.
 */
export function ViewportCorner({
  inspectorOpen,
  fpsVisible,
}: {
  inspectorOpen: boolean;
  fpsVisible: boolean;
}) {
  return (
    <div
      className={`hgrp-viewport-corner${inspectorOpen ? ' hgrp-viewport-corner--beside-inspector' : ''}`}
    >
      <ViewGizmo />
      {fpsVisible && <PerformancePanel />}
    </div>
  );
}
