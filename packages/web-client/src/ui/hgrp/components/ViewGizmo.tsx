import { orbitCameraBy, viewFromAxis } from '../../workbench/world';
import { AxisGizmo } from './AxisGizmo';
import { useMessages } from './messages';
import { useViewBasis } from './hooks';

/**
 * The world axes as the camera sees them: a click on an axis looks at the subject from that
 * axis' end, a drag turns the camera.
 */
export function ViewGizmo() {
  const basis = useViewBasis();
  const t = useMessages().camera;
  return (
    <AxisGizmo
      basis={basis}
      size={84}
      title={t.viewGizmo}
      onAxis={(axis) => viewFromAxis(axis.direction)}
      onDrag={orbitCameraBy}
    />
  );
}
