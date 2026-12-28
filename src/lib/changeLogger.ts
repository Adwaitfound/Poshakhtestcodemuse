import { supabase } from "./supabase";

export const logChange = async (
  type: string,
  action: string,
  description: string,
  details: Record<string, unknown> | null = null,
  user: string = "Unknown"
): Promise<void> => {
  try {
    // Tolerate schema drift: try both `action` + `activity` aliases
    const payload: Record<string, unknown> = {
      type,
      action,
      activity: action,
      description,
      details,
      user,
    };
    const { error } = await supabase.from("change_history").insert(payload);
    if (error) {
      if (error.code === 'PGRST204') {
        const minimal: Record<string, unknown> = { type, description, user };
        if (/action/i.test(error.message || '')) minimal.activity = action;
        else minimal.action = action;
        if (details) minimal.details = details;
        await supabase.from("change_history").insert(minimal);
        return;
      }
      throw error;
    }
  } catch (error) {
    // Non-critical: swallow silently so it doesn't spam the console
    if (process.env.NODE_ENV !== 'production') console.debug("change log skipped:", error);
  }
};
