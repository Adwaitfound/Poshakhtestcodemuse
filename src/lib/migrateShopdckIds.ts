/**
 * Migration script to rename existing Shopdeck order IDs sequentially
 *
 * Two modes:
 * 1. renumberShopdeckOrders() - Renumber ALL Shopdeck orders chronologically: Shpdck1001, 1002, etc.
 * 2. migrateShopdeckOrderIds() - Format fix only (legacy): Shpdck23 -> Shpdck1023
 */

import { supabase } from "./supabase";

interface OrderRow {
  id: string;
  order_number: string;
  platform: string;
  created_at: string;
  [key: string]: unknown;
}

interface MigrationSummary {
  success: number;
  failed: number;
  total: number;
  errors: string[];
  timestamp: string;
  fixed?: number;
  duplicatesFound?: number;
  startDate?: string;
  endDate?: string;
}

function isShopdeckPlatform(platform: string | null): boolean {
  if (!platform) return false;
  const p = platform.toLowerCase();
  return p === "shopdeck" || p === "shopodeck";
}

export async function cleanupShopdeckDuplicates(): Promise<MigrationSummary> {
  try {
    console.log("Starting cleanup of duplicate Shopdeck order IDs...");

    const { data: allOrders, error } = await supabase
      .from("production_orders")
      .select("*")
      .order("created_at", { ascending: true });

    if (error) throw error;

    const orders = (allOrders || [])
      .filter((o: OrderRow) => isShopdeckPlatform(o.platform))
      .map((o: OrderRow) => ({
        id: o.id,
        order: o,
        createdDate: new Date(o.created_at || 0),
      }));

    console.log(`Found ${orders.length} Shopdeck orders for cleanup`);

    orders.sort(
      (a: { createdDate: Date }, b: { createdDate: Date }) =>
        a.createdDate.getTime() - b.createdDate.getTime()
    );

    // Check for duplicates
    const numberMap: Record<number, string[]> = {};
    orders.forEach(({ order }: { order: OrderRow }) => {
      const orderId = order.order_number || "";
      const match = orderId.match(/[Ss]hpdck(\d+)/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!numberMap[num]) {
          numberMap[num] = [];
        }
        numberMap[num].push(orderId);
      }
    });

    const duplicates = Object.entries(numberMap).filter(
      ([, ids]) => ids.length > 1
    );
    console.log("Found duplicates:", duplicates);

    let successCount = 0;
    let fixedCount = 0;
    const errors: string[] = [];

    for (let idx = 0; idx < orders.length; idx++) {
      const { id, order } = orders[idx];
      const oldOrderId = order.order_number;
      const newOrderId = `Shpdck${1001 + idx}`;

      try {
        const { error: updateError } = await supabase
          .from("production_orders")
          .update({
            order_number: newOrderId,
            previous_order_number: oldOrderId,
            renumbered_at: new Date().toISOString(),
            sequence_number: 1001 + idx,
          })
          .eq("id", id);

        if (updateError) throw updateError;

        if (oldOrderId !== newOrderId) {
          console.log(
            `✓ [${idx + 1}/${orders.length}] ${oldOrderId} → ${newOrderId}`
          );
          fixedCount++;
        }
        successCount++;
      } catch (err) {
        const errorMsg = `Failed to update order ${idx}: ${(err as Error).message}`;
        errors.push(errorMsg);
        console.error(`✗ ${errorMsg}`);
      }
    }

    const summary: MigrationSummary = {
      success: successCount,
      fixed: fixedCount,
      duplicatesFound: duplicates.length,
      failed: errors.length,
      total: orders.length,
      errors,
      timestamp: new Date().toISOString(),
    };

    console.log("Cleanup complete:", summary);
    return summary;
  } catch (error) {
    console.error("Cleanup failed:", error);
    throw error;
  }
}

export async function renumberShopdeckOrders(): Promise<MigrationSummary> {
  try {
    console.log("Starting sequential renumbering of Shopdeck orders...");

    const { data: allOrders, error } = await supabase
      .from("production_orders")
      .select("*")
      .order("created_at", { ascending: true });

    if (error) throw error;

    const orders = (allOrders || [])
      .filter((o: OrderRow) => isShopdeckPlatform(o.platform))
      .map((o: OrderRow) => ({
        id: o.id,
        order: o,
        createdDate: new Date(o.created_at || 0),
      }));

    console.log(`Found ${orders.length} Shopdeck orders for renumbering`);

    orders.sort(
      (a: { createdDate: Date }, b: { createdDate: Date }) =>
        a.createdDate.getTime() - b.createdDate.getTime()
    );

    let successCount = 0;
    const errors: string[] = [];

    for (let idx = 0; idx < orders.length; idx++) {
      const { id, order } = orders[idx];
      const newOrderId = `Shpdck${1001 + idx}`;
      const oldOrderId = order.order_number;

      try {
        const { error: updateError } = await supabase
          .from("production_orders")
          .update({
            order_number: newOrderId,
            previous_order_number: oldOrderId,
            renumbered_at: new Date().toISOString(),
            sequence_number: 1001 + idx,
          })
          .eq("id", id);

        if (updateError) throw updateError;

        console.log(
          `✓ [${idx + 1}/${orders.length}] ${oldOrderId} → ${newOrderId}`
        );
        successCount++;
      } catch (err) {
        const errorMsg = `Failed to update ${oldOrderId}: ${(err as Error).message}`;
        errors.push(errorMsg);
        console.error(`✗ ${errorMsg}`);
      }
    }

    const summary: MigrationSummary = {
      success: successCount,
      failed: errors.length,
      total: orders.length,
      errors,
      timestamp: new Date().toISOString(),
      startDate: orders[0]?.createdDate.toISOString() || "unknown",
      endDate:
        orders[orders.length - 1]?.createdDate.toISOString() || "unknown",
    };

    console.log("Renumbering complete:", summary);
    return summary;
  } catch (error) {
    console.error("Renumbering failed:", error);
    throw error;
  }
}

export async function migrateShopdeckOrderIds(): Promise<MigrationSummary> {
  try {
    console.log("Starting Shopdeck Order ID migration...");

    const { data: allOrders, error } = await supabase
      .from("production_orders")
      .select("*");

    if (error) throw error;

    let migrationCount = 0;
    const errors: string[] = [];

    for (const order of allOrders || []) {
      const orderId = order.order_number || "";

      if (orderId.startsWith("Shpdck") && !orderId.match(/Shpdck\d{4,}/)) {
        const match = orderId.match(/Shpdck(\d+)/);
        if (match) {
          const originalNum = parseInt(match[1], 10);
          const newNum = 1000 + originalNum;
          const newOrderId = `Shpdck${newNum}`;

          try {
            const { error: updateError } = await supabase
              .from("production_orders")
              .update({
                order_number: newOrderId,
                migrated_at: new Date().toISOString(),
                migrated_from: orderId,
              })
              .eq("id", order.id);

            if (updateError) throw updateError;

            console.log(`✓ ${orderId} → ${newOrderId}`);
            migrationCount++;
          } catch (err) {
            errors.push(
              `Failed to update ${orderId}: ${(err as Error).message}`
            );
            console.error(`✗ Failed to update ${orderId}:`, err);
          }
        }
      }
    }

    const summary: MigrationSummary = {
      success: migrationCount,
      failed: errors.length,
      total: (allOrders || []).length,
      errors,
      timestamp: new Date().toISOString(),
    };

    console.log("Migration complete:", summary);
    return summary;
  } catch (error) {
    console.error("Migration failed:", error);
    throw error;
  }
}

export async function getMigrationStats(): Promise<{
  shopdeckTotal: number;
  needsRenumbering: number;
  needsFormatFix: number;
  alreadyCorrect: number;
  duplicatesFound: number;
  gapsFound: number;
  otherPlatforms: number;
  total: number;
  details: {
    needsRenumbering: string[];
    alreadyCorrect: string[];
    duplicates: string[];
    gaps: number[];
  };
}> {
  try {
    const { data: allOrders, error } = await supabase
      .from("production_orders")
      .select("*");

    if (error) throw error;
    const all = allOrders || [];

    const shopdeckOrders = all.filter((o: OrderRow) =>
      isShopdeckPlatform(o.platform)
    );

    console.log(
      `Found ${shopdeckOrders.length} Shopdeck orders for migration stats`
    );

    const needsRenumbering = shopdeckOrders.filter((o: OrderRow) => {
      const orderId = o.order_number || "";
      return !orderId.match(/Shpdck\d{4,}/);
    });

    const numberMap: Record<number, Array<{ id: string; order_number: string }>> = {};
    const usedNumbers = new Set<number>();

    shopdeckOrders.forEach((o: OrderRow) => {
      const orderId = o.order_number || "";
      const match = orderId.match(/[Ss]hpdck(\d+)/);
      if (match) {
        const num = parseInt(match[1], 10);
        usedNumbers.add(num);
        if (!numberMap[num]) {
          numberMap[num] = [];
        }
        numberMap[num].push({ id: o.id, order_number: orderId });
      }
    });

    const sortedNums = Array.from(usedNumbers).sort((a, b) => a - b);
    console.log("Shopdeck order numbers found:", sortedNums.join(", "));

    const duplicates = Object.entries(numberMap).filter(
      ([, ids]) => ids.length > 1
    );
    console.log(
      `Duplicate numbers detected: ${duplicates.length}`,
      duplicates.map(
        ([num, ids]) => `Shpdck${num} (${ids.length}x)`
      )
    );

    let gaps = 0;
    const gapList: number[] = [];
    if (usedNumbers.size > 0) {
      const numsArray = Array.from(usedNumbers);
      const minNum = Math.min(...numsArray);
      const maxNum = Math.max(...numsArray);
      for (let i = minNum; i <= maxNum; i++) {
        if (!usedNumbers.has(i)) {
          gaps++;
          gapList.push(i);
        }
      }
    }
    if (gapList.length > 0) {
      console.log(`Gaps found in sequence: ${gapList.join(", ")}`);
    }

    const needsFormatFix = shopdeckOrders.filter((o: OrderRow) => {
      const orderId = o.order_number || "";
      return (
        orderId.toLowerCase().startsWith("shpdck") &&
        !!orderId.match(/[Ss]hpdck\d{1,3}$/)
      );
    });

    return {
      shopdeckTotal: shopdeckOrders.length,
      needsRenumbering: needsRenumbering.length,
      needsFormatFix: needsFormatFix.length,
      alreadyCorrect:
        shopdeckOrders.length -
        needsRenumbering.length -
        needsFormatFix.length,
      duplicatesFound: duplicates.length,
      gapsFound: gaps,
      otherPlatforms: all.length - shopdeckOrders.length,
      total: all.length,
      details: {
        needsRenumbering: needsRenumbering
          .slice(0, 5)
          .map((o: OrderRow) => o.order_number),
        alreadyCorrect: shopdeckOrders
          .filter((o: OrderRow) =>
            o.order_number?.match(/[Ss]hpdck\d{4,}/)
          )
          .slice(0, 5)
          .map((o: OrderRow) => o.order_number),
        duplicates: duplicates
          .slice(0, 3)
          .map(([num, ids]) => `Shpdck${num} (${ids.length}x)`),
        gaps: gapList.slice(0, 10),
      },
    };
  } catch (error) {
    console.error("Failed to get migration stats:", error);
    throw error;
  }
}
