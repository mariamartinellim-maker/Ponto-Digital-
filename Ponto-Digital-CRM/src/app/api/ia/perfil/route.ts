import { connection, NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { pedidoDaIA } from "@/lib/ia-ponte";
import { waCredentials } from "@/lib/whatsapp/client";
import { loadOrgMap } from "@/lib/whatsapp/ingest";

/** Troca a foto do perfil comercial do número (pedido assinado pela IA). Body: { phoneNumberId, b64, mime }. */
export async function POST(req: NextRequest) {
  await connection();
  const corpo = await req.text();
  if (!pedidoDaIA(req.headers.get("x-ponte-ts"), req.headers.get("x-ponte-sig"), corpo)) {
    return NextResponse.json({ error: "assinatura inválida" }, { status: 401 });
  }
  const { phoneNumberId, b64, mime, about: aboutIn, description, websites } = JSON.parse(corpo) as { phoneNumberId: string; b64?: string; mime?: string; about?: string; description?: string; websites?: string[] };
  const about = aboutIn ?? (description !== undefined || websites ? "" : undefined);
  const orgId = (await loadOrgMap()).byPhone.get(phoneNumberId);
  const creds = orgId ? await waCredentials(orgId) : null;
  const e = env();
  if (!creds || creds.phoneNumberId !== phoneNumberId) return NextResponse.json({ error: "número desconhecido" }, { status: 404 });
  if (!e.META_APP_ID) return NextResponse.json({ error: "META_APP_ID ausente" }, { status: 500 });
  const base = `https://graph.facebook.com/${e.WHATSAPP_GRAPH_VERSION}`;
  if (about !== undefined) {
    const p = await fetch(`${base}/${phoneNumberId}/whatsapp_business_profile`, {
      method: "POST", headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        ...(aboutIn !== undefined ? { about: aboutIn.slice(0, 139) } : {}),
        ...(description !== undefined ? { description: description.slice(0, 512) } : {}),
        ...(websites ? { websites: websites.slice(0, 2) } : {}),
      }),
    }).then((r) => r.json() as Promise<{ success?: boolean; error?: { message: string } }>);
    return p.success ? NextResponse.json({ ok: true }) : NextResponse.json({ error: `recado: ${p.error?.message ?? "?"}` }, { status: 502 });
  }
  if (!b64 || !mime) return NextResponse.json({ error: "faltou a imagem" }, { status: 400 });
  const bytes = Buffer.from(b64, "base64");
  try {
    const s = await fetch(`${base}/${e.META_APP_ID}/uploads?file_length=${bytes.length}&file_type=${encodeURIComponent(mime)}`, {
      method: "POST", headers: { Authorization: `Bearer ${creds.token}` },
    }).then((r) => r.json() as Promise<{ id?: string; error?: { message: string } }>);
    if (!s.id) return NextResponse.json({ error: `sessão: ${s.error?.message ?? "?"}` }, { status: 502 });
    const u = await fetch(`${base}/${s.id}`, {
      method: "POST", headers: { Authorization: `OAuth ${creds.token}`, file_offset: "0" }, body: bytes,
    }).then((r) => r.json() as Promise<{ h?: string; error?: { message: string } }>);
    if (!u.h) return NextResponse.json({ error: `upload: ${u.error?.message ?? "?"}` }, { status: 502 });
    const p = await fetch(`${base}/${phoneNumberId}/whatsapp_business_profile`, {
      method: "POST", headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", profile_picture_handle: u.h }),
    }).then((r) => r.json() as Promise<{ success?: boolean; error?: { message: string } }>);
    if (!p.success) return NextResponse.json({ error: `perfil: ${p.error?.message ?? "?"}` }, { status: 502 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 502 });
  }
}
