import { connection, NextResponse } from "next/server";
import { chavePublicaCRM } from "@/lib/ia-ponte";

/** Chave PÚBLICA do CRM: a IA usa para conferir que as mensagens encaminhadas vieram daqui. */
export async function GET() {
  await connection();
  const k = chavePublicaCRM();
  return k ? new NextResponse(k, { headers: { "Content-Type": "text/plain" } }) : new NextResponse("indisponível", { status: 503 });
}
