export interface PurchaseCostLineInput {
  quantity: number;
  unitCost: number;
}

export interface PurchaseAdditionalCostInput {
  label: string;
  amount: number;
}

export interface ProratedPurchaseLine {
  quantity: number;
  unitCost: number;
  lineTotal: number;
  allocatedExtraUnitCost: number;
  landedUnitCost: number;
  landedLineTotal: number;
}

export interface PurchaseLandedSummary {
  itemsSubtotal: number;
  additionalCostsTotal: number;
  landedTotal: number;
  lines: ProratedPurchaseLine[];
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Calcula el prorrateo de gastos adicionales (movilidad, envío, taxi, comida, etc.)
 * sobre las líneas de una compra/lote usando la misma regla que PostgreSQL:
 * - Si hay subtotal de productos > 0, prorratea proporcionalmente al valor de la línea.
 * - Si el subtotal es 0 pero hay unidades > 0, prorratea de forma uniforme por unidad.
 */
export function calculatePurchaseLandedCosts(
  lines: PurchaseCostLineInput[],
  additionalCosts: PurchaseAdditionalCostInput[]
): PurchaseLandedSummary {
  const additionalCostsTotal = roundTo(
    additionalCosts.reduce((acc, c) => acc + Math.max(0, Number(c.amount) || 0), 0),
    2
  );

  const normalizedLines = lines.map((l) => {
    const quantity = Math.max(0, Number(l.quantity) || 0);
    const unitCost = Math.max(0, Number(l.unitCost) || 0);
    const lineTotal = roundTo(quantity * unitCost, 2);
    return { quantity, unitCost, lineTotal };
  });

  const itemsSubtotal = roundTo(
    normalizedLines.reduce((acc, l) => acc + l.lineTotal, 0),
    2
  );
  const totalQty = normalizedLines.reduce((acc, l) => acc + l.quantity, 0);

  const prorated: ProratedPurchaseLine[] = normalizedLines.map((l) => {
    let allocatedExtraUnitCost = 0;
    if (additionalCostsTotal > 0 && l.quantity > 0) {
      if (itemsSubtotal > 0) {
        allocatedExtraUnitCost = roundTo(
          (additionalCostsTotal * (l.lineTotal / itemsSubtotal)) / l.quantity,
          4
        );
      } else if (totalQty > 0) {
        allocatedExtraUnitCost = roundTo(additionalCostsTotal / totalQty, 4);
      }
    }

    const landedUnitCost = roundTo(l.unitCost + allocatedExtraUnitCost, 4);
    const landedLineTotal = roundTo(l.quantity * landedUnitCost, 2);

    return {
      quantity: l.quantity,
      unitCost: l.unitCost,
      lineTotal: l.lineTotal,
      allocatedExtraUnitCost,
      landedUnitCost,
      landedLineTotal,
    };
  });

  return {
    itemsSubtotal,
    additionalCostsTotal,
    landedTotal: roundTo(itemsSubtotal + additionalCostsTotal, 2),
    lines: prorated,
  };
}

export interface SalePriceValidationResult {
  valid: boolean;
  isBelowListPrice: boolean;
  minAllowedPrice: number;
  reason?: string;
}

/**
 * Valida si un precio de venta negociado es permitido:
 * - Puede ser menor al precio de lista (listPrice), pero nunca menor al costo mínimo
 *   evaluado (precio de compra + gastos adicionales).
 */
export function validateNegotiatedSalePrice(
  unitPrice: number,
  listPrice: number,
  minSalePrice: number
): SalePriceValidationResult {
  const cleanUnit = roundTo(Number(unitPrice), 2);
  const cleanList = roundTo(Math.max(0, Number(listPrice) || 0), 2);
  const cleanMin = roundTo(Math.max(0, Number(minSalePrice) || 0), 2);

  if (!Number.isFinite(cleanUnit) || cleanUnit < 0) {
    return {
      valid: false,
      isBelowListPrice: false,
      minAllowedPrice: cleanMin,
      reason: 'El precio unitario no puede ser negativo.',
    };
  }

  if (cleanMin > 0 && cleanUnit < cleanMin) {
    return {
      valid: false,
      isBelowListPrice: cleanUnit < cleanList,
      minAllowedPrice: cleanMin,
      reason: `El precio (S/ ${cleanUnit.toFixed(2)}) no puede ser menor al mínimo con gastos (S/ ${cleanMin.toFixed(2)}).`,
    };
  }

  return {
    valid: true,
    isBelowListPrice: cleanList > 0 && cleanUnit < cleanList,
    minAllowedPrice: cleanMin,
  };
}
