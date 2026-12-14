import { Component } from '@ecs/core/ecs/Component';
import type { IEntity } from '@ecs/core/ecs/types';
import { Vec3 } from '@ecs/types/types';
import { AssetDescriptor, assetRegistry, AssetType } from '@renderer/webGPU/core/AssetRegistry';
import { GeometryData, GeometryFactory } from '@renderer/geometry/GeometryFactory';
import {
  AnyMesh3DShapeDescriptor,
  GeometryPrimitiveOptions,
  Vertex3D,
} from '@renderer/geometry/types';

interface Mesh3DProps {
  descriptor: AnyMesh3DShapeDescriptor;
  vertices?: Vertex3D[]; // pre-calculated vertex cache
  indices?: number[]; // pre-calculated indices cache
  bounds?: { min: Vec3; max: Vec3 }; // bounding box cache
  primitiveType?: GPUPrimitiveTopology; // primitive topology for rendering
}

export class Mesh3DComponent extends Component {
  static componentName = 'Mesh3D';

  descriptor!: AnyMesh3DShapeDescriptor;
  geometryData?: GeometryData;
  vertices: Vertex3D[] = []; // vertex cache
  indices: number[] = []; // indices cache
  bounds: { min: Vec3; max: Vec3 } | null = null;

  assetDescriptor: AssetDescriptor<AssetType> | undefined;
  assetId: string = '';

  private dirty: boolean = true;
  // The asset this component counts as a user of while it is attached (AssetRegistry)
  private using: string | undefined;

  constructor(props: Mesh3DProps) {
    super('Mesh3D');
    this.applyProps(props);
  }

  // A pooled component is reset and handed new props on reuse (ObjectPool.get): it must end up
  // exactly as the constructor leaves it, its asset resolved anew — a glTF mesh keeping the
  // previous owner's asset would draw that model on the new entity.
  recreate(props: Mesh3DProps): void {
    this.reset();
    this.applyProps(props);
  }

  private applyProps(props: Mesh3DProps): void {
    this.descriptor = this.normalizeDescriptor(props.descriptor);

    if (props.vertices) {
      this.vertices = [...props.vertices];
    }
    if (props.indices) {
      this.indices = [...props.indices];
    }
    if (props.bounds) {
      this.bounds = {
        min: [...props.bounds.min] as Vec3,
        max: [...props.bounds.max] as Vec3,
      };
    }

    this.initializeData();
  }

  /**
   * Gives a procedural mesh new vertices and indices: its geometry is built anew from them on
   * the next frame, under the same identity (GeometryManager.drawGeometry retires the old one).
   * For a mesh whose shape changes by other means than an animation.
   */
  setMesh(vertices: Vertex3D[], indices: number[]): void {
    if (this.descriptor.type !== 'mesh') {
      throw new Error(`Mesh3D: setMesh on a ${this.descriptor.type} mesh`);
    }
    this.descriptor = { ...this.descriptor, vertices, indices };
    this.geometryData = undefined;
  }

  private initializeData(): void {
    if (this.descriptor.type === 'gltf') {
      this.assetId = this.descriptor.assetId;
      this.resolveAsset<'gltf'>();
    }
  }

  /**
   * Resolve asset reference from registry
   */
  resolveAsset<T extends AssetType>(): AssetDescriptor<T> | undefined {
    if (!this.assetDescriptor) {
      this.assetDescriptor = assetRegistry.getAssetDescriptor<T>(this.assetId);
    }
    return this.assetDescriptor as AssetDescriptor<T> | undefined;
  }

  // An entity drawing an asset is what keeps it loaded: attached, the component is one of its
  // users; detached (its entity removed), it no longer is
  onAttach(entity: IEntity): void {
    super.onAttach(entity);
    if (this.assetId) {
      assetRegistry.acquire(this.assetId);
      this.using = this.assetId;
    }
  }

  onDetach(): void {
    if (this.using !== undefined) assetRegistry.release(this.using);
    this.using = undefined;
    super.onDetach();
  }

  /**
   * check if need to recalculate cache
   */
  isDirty(): boolean {
    return this.dirty;
  }

  /**
   * mark cache as latest
   */
  markClean(): void {
    this.dirty = false;
  }

  /**
   * force mark as need to update
   */
  markDirty(): void {
    this.dirty = true;
  }

  /**
   * set vertex cache
   */
  setVertices(vertices: Vertex3D[]): void {
    this.vertices = [...vertices];
    this.dirty = false;
  }

  /**
   * set indices cache
   */
  setIndices(indices: number[]): void {
    this.indices = [...indices];
  }

  /**
   * set bounding box cache
   */
  setBounds(min: Vec3, max: Vec3): void {
    this.bounds = {
      min: [...min] as Vec3,
      max: [...max] as Vec3,
    };
  }

  /**
   * get mesh type
   */
  getType(): string {
    return this.descriptor.type;
  }

  /**
   * get primitive type
   */
  getPrimitiveType(): GPUPrimitiveTopology {
    return this.descriptor.primitiveType ?? 'triangle-list';
  }

  /**
   * get mesh size
   */
  getSize(): Vec3 {
    const desc = this.descriptor;
    switch (desc.type) {
      //
      default:
        return [0, 0, 0];
    }
  }

  /**
   * get half size (for collision detection)
   */
  getHalfExtents(): Vec3 {
    const size = this.getSize();
    return [size[0] / 2, size[1] / 2, size[2] / 2];
  }

  /**
   * get vertex count
   */
  getVertexCount(): number {
    return this.vertices.length;
  }

  /**
   * get index count
   */
  getIndexCount(): number {
    return this.indices.length;
  }

  reset(): void {
    super.reset();
    this.assetDescriptor = undefined;
    this.assetId = '';
    this.geometryData = undefined;
    this.vertices = [];
    this.indices = [];
    this.bounds = null;
    this.dirty = true;
    this.descriptor = { type: 'unset', primitiveType: 'triangle-list' };
  }

  // ===== Convenient create methods =====

  static createBox(params: GeometryPrimitiveOptions['box']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'box', params },
    });
  }

  static createSphere(params: GeometryPrimitiveOptions['sphere']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'sphere', params },
    });
  }

  static createCylinder(params: GeometryPrimitiveOptions['cylinder']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'cylinder', params },
    });
  }

  static createPlane(params: GeometryPrimitiveOptions['plane']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'plane', params },
    });
  }

  static createCone(params: GeometryPrimitiveOptions['cone']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'cone', params },
    });
  }

  static createIcosphere(params: GeometryPrimitiveOptions['icosphere']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'icosphere', params },
    });
  }

  static createEllipsoid(params: GeometryPrimitiveOptions['ellipsoid']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'ellipsoid', params },
    });
  }

  static createCapsule(params: GeometryPrimitiveOptions['capsule']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'capsule', params },
    });
  }

  static createTorus(params: GeometryPrimitiveOptions['torus']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'torus', params },
    });
  }

  static createTetrahedron(params: GeometryPrimitiveOptions['tetrahedron']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'tetrahedron', params },
    });
  }

  static createIcosahedron(params: GeometryPrimitiveOptions['icosahedron']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'icosahedron', params },
    });
  }

  static createQuad(params: GeometryPrimitiveOptions['quad']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'quad', params },
    });
  }

  static createRoundedCube(params: GeometryPrimitiveOptions['roundedCube']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'roundedCube', params },
    });
  }

  static createEllipse(params: GeometryPrimitiveOptions['ellipse']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'ellipse', params },
    });
  }

  static createDisc(params: GeometryPrimitiveOptions['disc']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'disc', params },
    });
  }

  static createCircle(params: GeometryPrimitiveOptions['circle']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'circle', params },
    });
  }

  static createRoundedRectangle(
    params: GeometryPrimitiveOptions['roundedRectangle'],
  ): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'roundedRectangle', params },
    });
  }

  static createStadium(params: GeometryPrimitiveOptions['stadium']): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'stadium', params },
    });
  }

  static createMesh(vertices: Vertex3D[], indices?: number[]): Mesh3DComponent {
    return new Mesh3DComponent({
      descriptor: { type: 'mesh', vertices: [...vertices] },
      indices,
    });
  }

  /**
   * Normalize descriptor by ensuring params is defined with default values
   */
  private normalizeDescriptor(descriptor: AnyMesh3DShapeDescriptor): AnyMesh3DShapeDescriptor {
    // Handle unset or mesh descriptors
    if (descriptor.type === 'unset' || descriptor.type === 'mesh') {
      return descriptor;
    }

    // For primitive geometry types, ensure params is defined
    if (!descriptor.params) {
      // Create a new descriptor with default params based on geometry type
      const defaultParams = GeometryFactory.getDefaultParams(descriptor.type);
      return {
        ...descriptor,
        params: defaultParams,
      } as AnyMesh3DShapeDescriptor;
    }

    return descriptor;
  }
}
