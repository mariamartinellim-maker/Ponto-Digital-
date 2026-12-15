import "server-only";
import { createHmac, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { env } from "./env";
import type { WaEnvelope } from "./whatsapp/events";

/**
 * Ponte CRM ⇄ IA de atendimento (servidor da Ponto Digital).
 *
 * - O CRM encaminha as mensagens recebidas para a IA, assinadas com uma chave Ed25519 derivada
 *   do App Secret da Meta (nada novo para configurar; a chave pública fica em /api/ia/chave).
 * - A IA responde chamando /api/ia/enviar e /api/ia/midia, assinando com a chave dela, cuja
 *   parte PÚBLICA está fixa abaixo (a privada só existe no servidor da IA).
 * Sem IA_PONTE_URL a ponte fica desligada.
 */

const CHAVE_PUBLICA_IA = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAZAj2YitMjVchSip/jy+f/pGP+imvutkbIaQXnEmal/4=
-----END PUBLIC KEY-----`;

const URL_PADRAO = "http://189.24.10.69:8791/crm/entrada";
const VALIDADE_MS = 5 * 60_000;

export function urlPonte(): string | null {
  const v = process.env.IA_PONTE_URL;
  if (v === "desligada") return null;
  return v || URL_PADRAO;
}

/** Números (phone_number_id) cujas mensagens vão para a IA. Vazio = todos os números do CRM. */
function numerosDaPonte(): string[] {
  return (process.env.IA_PONTE_NUMEROS || "").split(/[,;\s]+/).filter(Boolean);
}

function chavePrivadaCRM() {
  const secret = env().WHATSAPP_APP_SECRET;
  if (!secret) return null;
  const seed = createHmac("sha256", secret).update("ponte-ia-v1").digest();
  // PKCS#8 de uma chave Ed25519 a partir da semente de 32 bytes
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

export function chavePublicaCRM(): string | null {
  const k = chavePrivadaCRM();
  return k ? String(createPublicKey(k).export({ type: "spki", format: "pem" })) : null;
}

function assinar(texto: string): string | null {
  const k = chavePrivadaCRM();
  return k ? sign(null, Buffer.from(texto), k).toString("base64") : null;
}

/** Confere se um pedido veio mesmo da IA (assinatura Ed25519 + horário recente). */
export function pedidoDaIA(ts: string | null, sig: string | null, conteudo: string): boolean {
  if (!ts || !sig) return false;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > VALIDADE_MS) return false;
  try {
    return verify(null, Buffer.from(`${ts}.${conteudo}`), createPublicKey(CHAVE_PUBLICA_IA), Buffer.from(sig, "base64"));
  } catch {
    return false;
  }
}

/** Manda para a IA as mensagens de clientes que chegaram (não bloqueia o webhook se a IA estiver fora). */
export async function encaminharParaIA(envelopes: WaEnvelope[]): Promise<void> {
  const url = urlPonte();
  if (!url) return;
  const filtro = numerosDaPonte();
  const itens = [];
  for (const envl of envelopes) {
    if (!envl.phoneNumberId || (filtro.length && !filtro.includes(envl.phoneNumberId))) continue;
    for (const ev of envl.events) {
      if (ev.kind !== "inbound") continue;
      itens.push({
        phoneNumberId: envl.phoneNumberId,
        waMessageId: ev.waMessageId,
        from: ev.from,
        name: ev.profileName,
        text: ev.text,
        timestamp: ev.timestamp,
        media: ev.media,
      });
    }
  }
  if (!itens.length) return;
  const corpo = JSON.stringify({ mensagens: itens });
  const ts = String(Date.now());
  const sig = assinar(`${ts}.${corpo}`);
  if (!sig) return;
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ponte-ts": ts, "x-ponte-sig": sig },
      body: corpo,
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!r.ok) console.warn(`[ponte-ia] IA respondeu HTTP ${r.status}`);
  } catch (e) {
    console.warn("[ponte-ia] IA fora do ar:", (e as Error).message);
  }
}
