import { connection, NextResponse, type NextRequest } from "next/server";
import { pedidoDaIA } from "@/lib/ia-ponte";
import { waCredentials } from "@/lib/whatsapp/client";
import { downloadMedia, mediaInfo } from "@/lib/whatsapp/graph";
import { loadOrgMap } from "@/lib/whatsapp/ingest";

/** A IA baixa a mídia (foto, áudio, comprovante) que o cliente mandou ao número do CRM. */
export async function GET(req: NextRequest) {
  await connection();
  const id = req.nextUrl.searchParams.get("id") ?? "";
  const phoneNumberId = req.nextUrl.searchParams.get("phoneNumberId") ?? "";
  if (!pedidoDaIA(req.headers.get("x-ponte-ts"), req.headers.get("x-ponte-sig"), `GET ${id} ${phoneNumberId}`)) {
    return new NextResponse("assinatura inválida", { status: 401 });
  }
  const orgId = (await loadOrgMap()).byPhone.get(phoneNumberId);
  const creds = orgId ? await waCredentials(orgId) : null;
  if (!creds || !id) return new NextResponse("indisponível", { status: 404 });
  try {
    const info = await mediaInfo(id, creds.token);
    const res = await downloadMedia(info.url, creds.token);
    return new NextResponse(res.body, { status: 200, headers: { "Content-Type": info.mime_type || "application/octet-stream" } });
  } catch (e) {
    return new NextResponse(`falha: ${(e as Error).message}`, { status: 502 });
  }
}
