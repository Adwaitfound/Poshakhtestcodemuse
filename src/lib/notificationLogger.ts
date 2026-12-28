import { supabase } from "./supabase";
import { logChange } from "./changeLogger";

const NOTIFICATIONS_TABLE = "notifications";

export const logNotification = async (
  title: string,
  message: string,
  type: string = "info",
  user: string = "System"
): Promise<void> => {
  try {
    // Include both `message` (legacy) and `description` (current) to tolerate schema drift
    const payload: Record<string, unknown> = {
      title,
      message,
      description: message,
      type,
      user,
      read: false,
    };
    const { error } = await supabase.from(NOTIFICATIONS_TABLE).insert(payload);
    if (error) {
      // Retry without unknown columns if schema cache complains
      if (error.code === 'PGRST204') {
        const minimal: Record<string, unknown> = { title, type, user };
        if (/message/i.test(error.message || '')) minimal.description = message;
        else minimal.message = message;
        await supabase.from(NOTIFICATIONS_TABLE).insert(minimal);
        return;
      }
      throw error;
    }
  } catch (error) {
    // Non-critical: swallow silently so it doesn't spam the console
    if (process.env.NODE_ENV !== 'production') console.debug("notification log skipped:", error);
  }
};

export const logLogin = async (userName: string): Promise<void> => {
  await logNotification(
    "User Login",
    `${userName} logged in to the app`,
    "login",
    userName
  );
  await logChange("auth", "login", `${userName} logged in`, null, userName);
};

export const logOrderCreated = async (
  orderNumber: string,
  customerName: string,
  user: string
): Promise<void> => {
  await logNotification(
    "Order Created",
    `Order #${orderNumber} created for ${customerName}`,
    "order",
    user
  );
  await logChange(
    "orders",
    "created",
    `Order #${orderNumber} created for ${customerName}`,
    { orderNumber, customerName },
    user
  );
};

export const logOrderStatusChanged = async (
  orderNumber: string,
  newStatus: string,
  user: string = "Unknown",
  oldStatus: string = ""
): Promise<void> => {
  const changeMsg = oldStatus
    ? `Order #${orderNumber}: ${oldStatus} → ${newStatus}`
    : `Order #${orderNumber}: ${newStatus}`;
  await logNotification("Order Status Changed", changeMsg, "order", user);
  const action = newStatus === "Deleted" ? "deleted" : "updated";
  await logChange(
    "orders",
    action,
    changeMsg,
    { orderNumber, oldStatus, newStatus },
    user
  );
};

export const logInventoryAdded = async (
  itemName: string,
  itemType: string = "inventory",
  user: string = "Unknown"
): Promise<void> => {
  await logNotification(
    "Inventory Added",
    `${itemName} added (${itemType})`,
    "inventory",
    user
  );
  await logChange(
    "inventory",
    "created",
    `${itemName} added (${itemType})`,
    { itemName, itemType },
    user
  );
};

export const logStockAdjusted = async (
  itemName: string,
  type: string,
  amount: number,
  user: string
): Promise<void> => {
  await logNotification(
    `Stock ${type === "ADD" ? "Added" : "Deducted"}`,
    `${itemName}: ${type === "ADD" ? "+" : "-"}${amount}`,
    "stock",
    user
  );
  await logChange(
    "inventory",
    "updated",
    `${itemName} stock ${type === "ADD" ? "added" : "deducted"} by ${amount}`,
    { itemName, type, amount },
    user
  );
};

export const logLowStockAlert = async (
  itemName: string,
  currentStock: number
): Promise<void> => {
  await logNotification(
    "Low Stock Alert",
    `${itemName} is running low: ${currentStock} left`,
    "warning",
    "System"
  );
  await logChange(
    "inventory",
    "warning",
    `${itemName} low stock (${currentStock} left)`,
    { itemName, currentStock },
    "System"
  );
};
