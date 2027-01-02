export type Shape = { readonly kind: "circle"; readonly radius: number } | { readonly kind: "square"; readonly side: number };
export const area = (shape: Shape): number => shape.kind === "circle" ? Math.PI * shape.radius ** 2 : shape.side ** 2;
export function largest<const T extends readonly Shape[]>(shapes: T): Shape | undefined {
  return shapes.toSorted((a, b) => area(b) - area(a))[0];
}
