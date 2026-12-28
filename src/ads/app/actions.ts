"use server";
import { SESSION_COOKIE } from "@/lib/server-auth";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireOperator } from "../lib/auth";
export async function signOut() {
    await requireOperator();
    cookies().delete(SESSION_COOKIE);
    redirect("/");
}
