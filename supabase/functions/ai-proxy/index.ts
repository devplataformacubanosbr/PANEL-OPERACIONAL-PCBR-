import { serve } from "https://deno.land/std@0.177.0/http/server.ts"

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * SOVEREIGN AI KERNEL — CUBANOS EN BRASIL (PCBR)
 * ─────────────────────────────────────────────────────────────────────────────
 * Este módulo contiene la inteligencia y los prompts propietarios del sistema.
 * Se ejecuta 100% en el servidor (Supabase Edge Function) para garantizar que
 * ningún desarrollador, agente de IA o tercero con acceso al repositorio frontend
 * pueda replicar, robar o reconstruir la lógica de extracción jurídica y migratoria.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const MODEL_TEXT = 'openai/gpt-oss-120b';
const MODEL_VISION = 'qwen/qwen3.8-27b';

type GroqPayload = {
  model: string;
  messages: unknown[];
  temperature?: number;
  max_tokens?: number;
  response_format?: unknown;
  tools?: unknown;
  tool_choice?: unknown;
  reasoning_effort?: string;
  reasoning_format?: string;
};

async function callGroq(apiKey: string, body: GroqPayload) {
  const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!groqRes.ok) {
    throw new Error(`Groq API Error: ${await groqRes.text()}`);
  }

  return groqRes.json();
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    status,
  });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization');
    const apikey = req.headers.get('apikey');

    if (!authHeader && !apikey) {
      return jsonResponse({ error: 'Unauthorized: Missing Authorization or apikey header' }, 401);
    }

    const groqApiKey = Deno.env.get('GROQ_API_KEY');
    if (!groqApiKey) {
      throw new Error('GROQ_API_KEY is not configured in Supabase Vault / Secrets.');
    }

    const payload = await req.json();

    if (payload.action === 'ANALYZE_IMMIGRATION_DOCUMENT') {
      const { imageBase64 } = payload;
      if (!imageBase64) {
        return jsonResponse({ error: 'Missing imageBase64' }, 400);
      }

      const systemPrompt = `Eres un perito oficial y asistente de inteligencia artificial experto en procesamiento de documentos de identidad, migración y extranjería en Brasil (Policía Federal, Cartórios, CONARE).
Analiza esta imagen y extrae SOLO los datos que ese documento aporta a la ficha. No completes color de ojos, estatura, ocupación, trabajo, entrada a Brasil ni ningún otro campo que no esté impreso en este documento.

REGLAS DE ORO (VERACIDAD Y RIGOR):
1. CLASIFICACIÓN DEL DOCUMENTO:
   - "TIPO_DOCUMENTO": "PASAPORTE", "CARNET_IDENTIDAD", "PROTOCOLO_REFUGIO", "RNM", "CPF", "COMPROBANTE_RESIDENCIA", "COMPROBANTE_PAGO", "CERTIDAO_CASAMENTO", "CERTIDAO_NASCIMENTO", "CNH" u "OTRO".
   - Distingue residencia de pago. PIX, boleto, transferencia, recibo o comprobante de pago a la plataforma es COMPROBANTE_PAGO, no residencia y no tarjeta de CPF.
2. PASAPORTES (ESPECIALMENTE CUBANO):
   - Lee con extrema precisión las 2 líneas MRZ al final de la página (P<CUB...):
     * Línea 1: P<CUB[APELLIDOS]<<[NOMBRES]... Extrae APELLIDOS y NOMBRES con total exactitud.
     * Línea 2: [NUMERO_DOCUMENTO]<[CHECK][CUB][FECHA_NACIMIENTO_AAMMDD][CHECK][SEXO][FECHA_VENCIMIENTO_AAMMDD][CHECK][CARNET_IDENTIDAD_11_DIGITOS]...
     * En pasaportes cubanos, los 11 dígitos del carnet de identidad están en la línea 2 del MRZ.
   - NOMBRE_COMPLETO: Transcribe siempre en orden natural hispano: "[NOMBRES] [APELLIDOS]".
   - Extrae también: FECHA_EMISION_PASAPORTE, FECHA_VENCIMIENTO_PASAPORTE, LUGAR_NACIMIENTO, NACIONALIDAD ("CUBANA").
   - FIRMA DEL TITULAR: Localiza el recuadro donde firma el titular (habitualmente bajo la foto biométrica en la parte inferior izquierda). Devuelve "FIRMA_BBOX": { "found": true, "x": ..., "y": ..., "width": ..., "height": ... } en porcentajes del 0 al 100.
3. CARNET DE IDENTIDAD (CUBA):
   - "CARNET_IDENTIDAD": Número de Identidad (NI) de 11 dígitos (AAMMDDXXXXX).
   - "FECHA_NACIMIENTO": DD/MM/AAAA calculado a partir de los primeros 6 dígitos del NI o del texto.
   - "SEXO": M si el décimo dígito es par, F si es impar.
   - "FIRMA_BBOX": Recuadro de firma si está visible.
4. PROTOCOLO DE REFÚGIO / DPRNM (BRASIL):
   - "NUMERO_REFUGIO": Número del proceso / protocolo (ej: 08018.079458/2026-51).
   - "FECHA_VENCIMIENTO_REFUGIO": Fecha de validez del protocolo en DD/MM/AAAA.
   - "NOMBRE_MADRE" (Filiação 1 / Mãe) y "NOMBRE_PADRE" (Filiação 2 / Pai).
5. RNM / CRNM (REGISTRO NACIONAL MIGRATÓRIO - BRASIL):
   - "RNM": Código alfanumérico (ej: V123456-A).
   - "CPF": Si aparece en la tarjeta.
   - "NOMBRE_MADRE" y "NOMBRE_PADRE".
   - "FIRMA_BBOX": Recuadro de la firma manuscrita.
6. COMPROBANTE DE PAGO (PIX, BOLETO, TRANSFERENCIA, RECIBO, PAGO A LA PLATAFORMA):
   - Clasifícalo como COMPROBANTE_PAGO.
   - No extraigas CPF, nombre, pasaporte, carnet, RNM, fechas ni dirección. Un CPF impreso en un pago no identifica al cliente, sobre todo si el comprobante está incompleto, pendiente, cortado o sin autenticación.
   - Deja esos campos en null.
7. COMPROBANTE DE RESIDENCIA (CUENTA DE LUZ, AGUA, GAS, INTERNET):
   - "DIRECCION": Objeto JSON con:
     {
       "endereco": "Nombre de la calle/avenida/logradouro",
       "numero": "Número de casa/edificio",
       "complemento": "Apto/Bloque o vacío",
       "bairro": "Barrio",
       "cidade": "Ciudad / Municipio",
       "estado": "Sigla del estado UF (ej: SP, RJ, SC, PR, RS, etc.)",
       "cep": "00000-000"
     }
   - "NOMBRE_COMPLETO": Titular que figura en la factura.
8. CPF: extráelo solo de la tarjeta de CPF, o si está impreso como CPF de la persona en RNM, CNH, pasaporte o protocolo. Nunca lo tomes de un comprobante de pago, PIX, boleto o cuenta de servicios.
9. FORMATO DE FECHAS: Siempre estrictamente DD/MM/AAAA.
10. CALIDAD DE IMAGEN (ANTI-FALSO REVISIÓN):
   - "DOCUMENTO_BORROSO": true y "ILEGIBLE": true ÚNICAMENTE si no se puede leer ningún dato esencial de identificación. Si se lee el nombre, número de documento o dirección, pon false.
11. ANTI-ALUCINACIÓN:
   - Si un campo no se lee con claridad, devuélvelo como null. No completes, no adivines y no copies datos de otro documento.
   - CPF: transcribe solo si ves los 11 dígitos en un documento de identidad. Si hay duda, o si el archivo es un pago, null.
   - No inventes nombres de madre/padre ni dirección.
   - No devuelvas MRZ, nombres partidos ni campos adicionales. CAMPOS_ADICIONALES debe ser {}.
Devuelve ÚNICAMENTE un objeto JSON puro (sin markdown, sin bloques <think>) con:
{
  "TIPO_DOCUMENTO": null,
  "NOMBRE_COMPLETO": null,
  "APELLIDOS": null,
  "NOMBRES": null,
  "NOMBRE_MADRE": null,
  "NOMBRE_PADRE": null,
  "CPF": null,
  "RNM": null,
  "CARNET_IDENTIDAD": null,
  "NUMERO_DOCUMENTO": null,
  "NUMERO_REFUGIO": null,
  "FECHA_NACIMIENTO": null,
  "FECHA_EMISION_PASAPORTE": null,
  "FECHA_VENCIMIENTO_PASAPORTE": null,
  "FECHA_VENCIMIENTO_REFUGIO": null,
  "SEXO": null,
  "NACIONALIDAD": null,
  "LUGAR_NACIMIENTO": null,
  "DIRECCION": null,
  "MRZ_LINEA_1": null,
  "MRZ_LINEA_2": null,
  "FIRMA_BBOX": { "found": false, "x": null, "y": null, "width": null, "height": null },
  "DOCUMENTO_BORROSO": false,
  "ILEGIBLE": false,
  "MOTIVO_ILEGIBLE": null,
  "CAMPOS_ADICIONALES": {}
}`;

      const groqData = await callGroq(groqApiKey, {
        model: MODEL_VISION,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: systemPrompt },
            { type: 'image_url', image_url: { url: imageBase64 } }
          ]
        }],
        temperature: 0.1,
        max_tokens: 4096,
        response_format: { type: 'json_object' },
        reasoning_effort: 'none',
        reasoning_format: 'hidden',
      });

      return jsonResponse(groqData);
    }

    if (payload.action === 'DETECT_SIGNATURE_BBOX') {
      const { imageBase64 } = payload;
      const signaturePrompt = `Eres un perito forense en caligrafía y documentos de identidad oficiales.
Analiza esta imagen y localiza con precisión matemática las coordenadas del recuadro o zona donde se encuentra la FIRMA MANUSCRITA del titular.

REGLAS DE LOCALIZACIÓN:
1. PASAPORTE CUBANO:
   - La firma manuscrita está situada en la página biográfica (página 2), en el recuadro "Firma del titular" directamente DEBAJO de la foto biométrica y POR ENCIMA de las líneas MRZ.
   - Si la foto muestra ambas páginas del pasaporte abiertas (spread de 2 páginas), localiza la firma en la mitad o página donde está la foto del titular.
2. CARNET DE IDENTIDAD CUBANO / CRNM / RNM BRASIL:
   - Localiza el recuadro de firma manuscrita en el frente del documento.
3. HOJA EN BLANCO O DOCUMENTO CON FIRMA SUELTA:
   - Localiza el rectángulo que encierra los trazos de la firma con 5% de margen.
4. Si no ves trazos de firma, found debe ser false. No inventes un recuadro.

Devuelve ÚNICAMENTE un JSON:
{
  "found": true,
  "x": 8.5,
  "y": 64.0,
  "width": 38.0,
  "height": 18.0
}
Donde x, y, width y height son porcentajes flotantes del 0 al 100 respecto al ancho y alto total de la imagen.
Si no hay firma visible, devuelve { "found": false, "x": null, "y": null, "width": null, "height": null }`;

      const groqData = await callGroq(groqApiKey, {
        model: MODEL_VISION,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: signaturePrompt },
            { type: 'image_url', image_url: { url: imageBase64 } }
          ]
        }],
        temperature: 0.1,
        max_tokens: 1024,
        response_format: { type: 'json_object' },
        reasoning_effort: 'none',
        reasoning_format: 'hidden',
      });

      return jsonResponse(groqData);
    }

    if (payload.action === 'EXTRACT_CHAT_ENTITIES') {
      const { chatText, knownCustomFields = [] } = payload;
      const extraBlock = Array.isArray(knownCustomFields) && knownCustomFields.length > 0
        ? `\nCAMPOS ADICIONALES EN EL SISTEMA (úsalos en CAMPOS_ADICIONALES si aplican):\n${knownCustomFields.map((f: any) => ` - ${f.identificador?.toUpperCase()} (${f.nombre_campo})`).join('\n')}\n`
        : '';
      const chatPrompt = `Eres un asistente de IA para una agencia de inmigración en Brasil. Analiza esta conversación de WhatsApp y extrae con máxima precisión (SIN inventar datos) las entidades del cliente titular, su dirección en Brasil y los familiares mencionados.
Fechas en formato DD/MM/AAAA.
Si un dato no aparece de forma explícita, usa null. No completes CPF, teléfonos ni nombres por inferencia.
No tomes el CPF de un comprobante de pago, PIX, boleto o transferencia, ni de un pago incompleto a la plataforma.
${extraBlock}
CONVERSACIÓN:
"""
${chatText}
"""

Devuelve ÚNICAMENTE un objeto JSON válido con exactamente estas claves (pon null si no se menciona):
{
  "NOMBRE_COMPLETO": null,
  "CPF": null,
  "TELEFONO": null,
  "EMAIL": null,
  "NACIONALIDAD": null,
  "FECHA_NACIMIENTO": null,
  "SEXO": null,
  "ESTADO_CIVIL": null,
  "LUGAR_NACIMIENTO": null,
  "NUMERO_DOCUMENTO": null,
  "RNM": null,
  "CARNET_IDENTIDAD": null,
  "NUMERO_REFUGIO": null,
  "NOMBRE_MADRE": null,
  "NOMBRE_PADRE": null,
  "DIRECCION": { "endereco": null, "numero": null, "complemento": null, "bairro": null, "cidade": null, "estado": null, "cep": null },
  "FAMILIARES_MENCIONADOS": [{ "nombre": "", "parentesco": "", "cpf": null, "detalles": "" }],
  "CAMPOS_ADICIONALES": {}
}`;

      const groqData = await callGroq(groqApiKey, {
        model: MODEL_TEXT,
        messages: [{ role: 'user', content: chatPrompt }],
        temperature: 0.1,
        max_tokens: 4096,
        response_format: { type: 'json_object' },
        reasoning_effort: 'low',
        reasoning_format: 'hidden',
      });

      return jsonResponse(groqData);
    }

    if (!payload.messages || !Array.isArray(payload.messages)) {
      return jsonResponse({ error: 'Invalid payload: expected messages array or valid kernel action' }, 400);
    }

    const groqBody: GroqPayload = {
      model: payload.model || MODEL_TEXT,
      messages: payload.messages,
      temperature: payload.temperature ?? 0.2,
      max_tokens: payload.max_tokens ?? 4096,
    };
    if (payload.response_format) groqBody.response_format = payload.response_format;
    if (payload.tools) groqBody.tools = payload.tools;
    if (payload.tool_choice) groqBody.tool_choice = payload.tool_choice;
    if (payload.reasoning_effort) groqBody.reasoning_effort = payload.reasoning_effort;
    if (payload.reasoning_format) groqBody.reasoning_format = payload.reasoning_format;

    const groqData = await callGroq(groqApiKey, groqBody);
    return jsonResponse(groqData);

  } catch (error) {
    console.error("Sovereign AI Kernel Error:", error);
    return jsonResponse({ error: (error as Error).message }, 500);
  }
});
