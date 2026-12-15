import { connection, NextResponse, type NextRequest } from "next/server";
import { pedidoDaIA } from "@/lib/ia-ponte";
import { normalizePhone } from "@/lib/phone";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sendDecision, sendWhatsApp, waCredentials } from "@/lib/whatsapp/client";
import { uploadMedia } from "@/lib/whatsapp/graph";
import { classifyMedia } from "@/lib/whatsapp/guard";
import { loadOrgMap } from "@/lib/whatsapp/ingest";

/**
 * A IA de atendimento envia uma mensagem pelo número oficial do CRM.
 * Corpo: { phoneNumberId, to, texto? , midia?: { b64, mime, nome?, legenda? } }
 * Só aceita pedidos assinados pela IA (ver lib/ia-ponte.ts). As travas de envio do CRM valem igual.
 */
export async function POST(req: NextRequest) {
  await connection();
  const raw = await req.text();
  if (raw.length > 24 * 1024 * 1024) return NextResponse.json({ ok: false, erro: "grande demais" }, { status: 413 });
  if (!pedidoDaIA(req.headers.get("x-ponte-ts"), req.headers.get("x-ponte-sig"), raw)) {
    return NextResponse.json({ ok: false, erro: "assinatura inválida" }, { status: 401 });
  }
  let b: { phoneNumberId?: string; to?: string; texto?: string; midia?: { b64?: string; mime?: string; nome?: string; legenda?: string } };
  try {
    b = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false, erro: "json inválido" }, { status: 400 });
  }
  const to = String(b.to ?? "").replace(/\D/g, "");
  const phoneNumberId = String(b.phoneNumberId ?? "");
  if (!to || !phoneNumberId) return NextResponse.json({ ok: false, erro: "faltou número" }, { status: 400 });

  const orgId = (await loadOrgMap()).byPhone.get(phoneNumberId);
  if (!orgId) return NextResponse.json({ ok: false, erro: "número não vinculado ao CRM" }, { status: 404 });

  let resultado;
  let texto = String(b.texto ?? "");
  let media: Record<string, unknown> | null = null;
  if (b.midia?.b64) {
    const buf = Buffer.from(b.midia.b64, "base64");
    const mime = String(b.midia.mime || "application/octet-stream");
    const tipo = classifyMedia(mime, buf.length);
    if ("error" in tipo) return NextResponse.json({ ok: false, erro: tipo.error }, { status: 400 });
    const nome = String(b.midia.nome || `arquivo.${mime.split("/")[1]?.split(";")[0] || "bin"}`);
    const legenda = b.midia.legenda ? String(b.midia.legenda).slice(0, 1024) : undefined;
    texto = legenda ?? "";
    const decisao = sendDecision(to);
    let mediaId = "simulado";
    if (decisao.mode === "live") {
      const creds = await waCredentials(orgId);
      if (!creds) return NextResponse.json({ ok: false, erro: "credenciais ausentes" }, { status: 503 });
      try {
        mediaId = await uploadMedia(creds.phoneNumberId, creds.token, new Blob([buf], { type: mime.split(";")[0] }), nome);
      } catch (e) {
        return NextResponse.json({ ok: false, erro: `upload: ${(e as Error).message}` }, { status: 502 });
      }
    }
    resultado = await sendWhatsApp({ type: "media", to, media: tipo.type, mediaId, caption: legenda, filename: nome }, { orgId });
    media = { type: tipo.type, id: mediaId, mime, filename: nome, caption: legenda };
  } else {
    if (!texto.trim()) return NextResponse.json({ ok: false, erro: "mensagem vazia" }, { status: 400 });
    resultado = await sendWhatsApp({ type: "text", to, body: texto.slice(0, 4096) }, { orgId });
  }
  if (!resultado.ok) return NextResponse.json({ ok: false, erro: resultado.error }, { status: 422 });

  // Registra no CRM como mensagem enviada (aparece na conversa).
  try {
    await supabaseAdmin().rpc("wa_ingest_batch", {
      p_org: orgId,
      p_events: [
        {
          kind: "echo",
          waMessageId: resultado.waMessageId,
          phone: normalizePhone(to) ?? to,
          text: texto || (media ? `[${String(media.type)}]` : ""),
          timestamp: Math.floor(Date.now() / 1000),
          media,
        },
      ],
    });
  } catch {
    /* o envio já foi feito; o registro é só para consulta */
  }
  return NextResponse.json({ ok: true, id: resultado.waMessageId, simulado: resultado.simulated });
}
