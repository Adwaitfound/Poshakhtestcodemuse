export type StockCommitment = {
  order_id: string | null;
  order_number: string;
  platform: string;
  product_id: string;
  size: string;
  quantity: number;
  allocated_quantity: number;
};

export type AvailabilityBySize = Record<string, {
  physical: number;
  reserved: number;
  available: number;
  awaitingProduction: number;
  committed: number;
  orders: StockCommitment[];
}>;

export type AvailabilitySnapshot = Record<string, AvailabilityBySize>;

export function stockAvailability(physical: number, commitments: StockCommitment[]) {
  const quantity = Math.max(0, Number(physical) || 0);
  const committed = commitments.reduce((total, line) => total + Number(line.quantity), 0);
  const reserved = Math.min(quantity, committed);
  return {
    physical: quantity,
    reserved,
    available: Math.max(0, quantity - committed),
    awaitingProduction: Math.max(0, committed - quantity),
    committed,
  };
}