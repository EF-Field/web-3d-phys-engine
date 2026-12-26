import type { GLTFPrimitiveMaterial } from '@renderer/assets/GltfModel';
import type { GeometryData } from '@renderer/geometry/GeometryFactory';
import { Component } from '../../../core/ecs/Component';

export interface MeshRenderProps {
  visible?: boolean;
  castShadow?: boolean;
  renderOrder?: number;
}

/**
 * How WebGPURenderSystem draws an entity's mesh (Mesh3DComponent / PMXMeshComponent): whether it
 * is drawn at all, which of its glTF mesh instances are, whether it casts a shadow and where it
 * sorts. Its presence is what puts the entity in the frame. The material is not here: a model
 * asset carries its own per primitive, and a procedural shape takes MaterialComponent. What is
 * here is the entity's own replacement of an asset material (a character's alternate look), by
 * the asset material's materialKey.
 */
export class MeshRenderComponent extends Component {
  static componentName = 'MeshRender';

  // A hidden entity contributes no RenderData, so its GPU resources are never created either
  visible = true;
  castShadow = true;
  renderOrder = 0;
  // Mesh instances of the entity's glTF document that are not drawn, by instance index. A character
  // document carries its props (a weapon rigged onto a hand socket) as mesh instances of its own,
  // shown or hidden per situation; hiding them is a property of this entity's rendering, not of the
  // shared asset.
  private hiddenInstances = new Set<number>();
  // Mesh instances that are no part of what the entity is dressed in (entities/wardrobe.ts): a
  // fact of their own, so showing an instance for a situation never puts back what was taken off
  private unwornInstances = new Set<number>();
  // Asset material's materialKey -> the material this entity draws in its place. The asset is
  // shared by every entity that carries it, so a swap is the entity's and never the asset's.
  private replacedMaterials = new Map<string, GLTFPrimitiveMaterial>();
  // The geometry this entity draws a primitive of a mesh instance with, in place of the asset's:
  // the same vertices with fewer triangles (a body under what it wears). By `instance:primitive`
  private ownGeometry = new Map<string, GeometryData>();

  constructor(props: MeshRenderProps = {}) {
    super(MeshRenderComponent.componentName);
    this.apply(props);
  }

  recreate(props: MeshRenderProps = {}): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.visible = true;
    this.castShadow = true;
    this.renderOrder = 0;
    this.hiddenInstances.clear();
    this.unwornInstances.clear();
    this.replacedMaterials.clear();
    this.ownGeometry.clear();
  }

  /** Whether mesh instance `index` of the entity's glTF document is drawn. */
  isInstanceVisible(index: number): boolean {
    return !this.hiddenInstances.has(index) && !this.unwornInstances.has(index);
  }

  setInstanceVisible(index: number, visible: boolean): void {
    if (visible) this.hiddenInstances.delete(index);
    else this.hiddenInstances.add(index);
  }

  /** Whether mesh instance `index` is part of what the entity is dressed in; one that is not is not drawn. */
  setInstanceWorn(index: number, worn: boolean): void {
    if (worn) this.unwornInstances.delete(index);
    else this.unwornInstances.add(index);
  }

  /** The material this entity draws a primitive of its glTF asset with. */
  materialOf(material: GLTFPrimitiveMaterial): GLTFPrimitiveMaterial {
    return this.replacedMaterials.get(material.materialKey) ?? material;
  }

  /** Draws `replacement` wherever the asset has the material `materialKey`; undefined restores it. */
  replaceMaterial(materialKey: string, replacement: GLTFPrimitiveMaterial | undefined): void {
    if (replacement) this.replacedMaterials.set(materialKey, replacement);
    else this.replacedMaterials.delete(materialKey);
  }

  /** The entity's own geometry of a primitive of mesh instance `instance`, where it has one. */
  geometryOf(instance: number, primitive: number): GeometryData | undefined {
    return this.ownGeometry.get(`${instance}:${primitive}`);
  }

  /**
   * Draws that primitive with `geometry` (the asset's with other indices); undefined restores the
   * asset's. A new object each time the triangles change: a draw's geometry is rebuilt when the
   * object under its id is another.
   */
  setGeometry(instance: number, primitive: number, geometry: GeometryData | undefined): void {
    const key = `${instance}:${primitive}`;
    if (geometry) this.ownGeometry.set(key, geometry);
    else this.ownGeometry.delete(key);
  }

  private apply(props: MeshRenderProps): void {
    this.visible = props.visible ?? true;
    this.castShadow = props.castShadow ?? true;
    this.renderOrder = props.renderOrder ?? 0;
  }
}
