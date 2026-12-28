import { getSessionUser } from "@/lib/server-auth";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextRequest } from "next/server";
import "server-only";
export async function requireOperator() {
    const jar = cookies();
    const request = new NextRequest("https://poshakh.invalid/ads", {
        headers: { cookie: jar.toString() },
    });
    const user = getSessionUser(request);
    const operators = (process.env.POSHAKH_ADS_OPERATOR_NAMES || "").split(",").map(name => name.trim().toLowerCase()).filter(Boolean);
    if (!user || user.role !== "admin" || !operators.includes(user.name.toLowerCase()))
        redirect("/");
    return { ...user, email: user.name };
}
