/**
 * aiService.js
 * Servicio centralizado de IA. Todas las llamadas pasan por la Edge Function
 * `ai-proxy`; la clave de Groq no viaja al navegador.
 *
 * Texto / herramientas : openai/gpt-oss-120b
 * Visión / OCR         : qwen/qwen3.8-27b
 */

import { supabase } from '../supabaseClient';
import { resizeImageToBase64 } from '../utils/canvasUtils';
import { extractEntitiesRegex } from '../utils/entityParser';
import {
  hasCoreDocumentData,
  mergeExtractedDocumentData,
  normalizeExtractedDocumentData,
  sanitizeClienteForAi,
} from '../utils/aiExtractionNormalize';
import {
  describeDocumentForAssistant,
  isPaymentDocument,
  keepUsefulExtractedFields,
  restrictExtractedDataByDocumentType,
} from '../utils/documentExtractionPolicy';

const MODEL_TEXT = 'openai/gpt-oss-120b';
const MODEL_VISION = 'qwen/qwen3.8-27b';

function extractMessageContent(message) {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content.trim();
  if (Array.isArray(message.content)) {
    return message.content.map((part) => part?.text || '').join('').trim();
  }
  return '';
}

async function invokeAiProxy(body) {
  const { data, error } = await supabase.functions.invoke('ai-proxy', { body });
  if (error) throw new Error(error.message || 'ai-proxy no respondió');
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * Llamada base al kernel de IA. Reintenta una vez si el proxy falla.
 */
async function callGroq(model, messages, temperature = 0.1, responseFormat = null, reasoningEffort = null, extra = {}) {
  const payload = {
    model,
    messages,
    temperature,
    max_tokens: extra.max_tokens || 8192,
    reasoning_format: 'hidden',
    ...extra,
  };
  if (responseFormat) payload.response_format = responseFormat;
  if (reasoningEffort) payload.reasoning_effort = reasoningEffort;

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = await invokeAiProxy(payload);
      const content = extractMessageContent(data?.choices?.[0]?.message);
      if (content) return content;
      lastError = new Error('La IA no devolvió contenido');
    } catch (err) {
      lastError = err;
      console.warn('[aiService] ai-proxy falló:', err.message);
    }
  }
  throw lastError || new Error('No se pudo contactar al servicio de IA');
}

/** Limpia JSON que el modelo a veces envuelve en ```json ... ``` y remueve bloques <think> */
function cleanJson(raw) {
  let cleaned = raw;
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '');
  if (cleaned.includes('<think>')) {
    cleaned = cleaned.replace(/<think>[\s\S]*/gi, '');
  }
  cleaned = cleaned.trim();

  const match = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (match) {
    return match[1].trim();
  }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) {
    return cleaned.substring(start, end + 1).trim();
  }
  return cleaned;
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN 1 — Analizar imagen de documento de identidad (OCR IA)
// ──────────────────────────────────────────────────────────────
/**
 * Extrae datos personales de la foto de un documento.
 */
export async function analyzeDocumentImage(fileOrBase64, knownCustomFields = [], sourceName = '') {
  const fileName = sourceName || (typeof fileOrBase64 === 'object' && fileOrBase64?.name) || '';
  const base64 = await resizeImageToBase64(fileOrBase64, 1600, 0.90);

  let raw = '';
  try {
    const data = await invokeAiProxy({
      action: 'ANALYZE_IMMIGRATION_DOCUMENT',
      imageBase64: base64,
      knownCustomFields
    });
    raw = extractMessageContent(data?.choices?.[0]?.message);
  } catch (proxyErr) {
    console.warn('[aiService] ai-proxy OCR falló, reintentando con prompt local:', proxyErr.message);
  }

  // Fallback por el mismo proxy si el kernel no devolvió respuesta válida
  if (!raw) {
    const directPrompt = `Eres un perito oficial y asistente de inteligencia artificial experto en procesamiento de documentos de identidad, migración y extranjería en Brasil (Policía Federal, Cartórios, CONARE).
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
   - No extraigas CPF, nombre, pasaporte, carnet, RNM, fechas ni dirección. Un número de CPF impreso en un pago no es el documento de identidad del cliente, sobre todo si el comprobante está incompleto, pendiente, cortado o sin autenticación.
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
11. No devuelvas MRZ, nombres partidos, ni campos adicionales. CAMPOS_ADICIONALES debe ser {}.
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

    raw = await callGroq(
      MODEL_VISION,
      [{
        role: 'user',
        content: [
          { type: 'text', text: directPrompt },
          { type: 'image_url', image_url: { url: base64 } }
        ]
      }],
      0.1,
      { type: "json_object" },
      'none'
    );
  }

  try {
    const parsed = JSON.parse(cleanJson(raw));
    const adicionales = parsed.CAMPOS_ADICIONALES && typeof parsed.CAMPOS_ADICIONALES === 'object'
      ? parsed.CAMPOS_ADICIONALES
      : {};
    delete parsed.CAMPOS_ADICIONALES;
    const merged = keepUsefulExtractedFields(
      restrictExtractedDataByDocumentType(
        normalizeExtractedDocumentData({ ...parsed, ...adicionales }),
        fileName
      ),
      fileName
    );

    // Un documento es borroso ÚNICAMENTE si no tiene datos mínimos de identidad o domicilio
    const hasAnyId = hasCoreDocumentData(merged);

    const esBorroso = (parsed.DOCUMENTO_BORROSO === true || parsed.ILEGIBLE === true) && !hasAnyId;
    if (esBorroso) {
      merged.DOCUMENTO_BORROSO = true;
      merged.ILEGIBLE = true;
      merged.MOTIVO_ILEGIBLE = parsed.MOTIVO_ILEGIBLE || 'Imagen borrosa o ilegible';
    } else {
      merged.DOCUMENTO_BORROSO = false;
      merged.ILEGIBLE = false;
      merged.MOTIVO_ILEGIBLE = null;
    }

    return Object.fromEntries(
      Object.entries(merged).filter(([k, v]) => {
        if (k === 'DOCUMENTO_BORROSO' || k === 'ILEGIBLE') return true;
        if (k === 'FIRMA_BBOX' && v && typeof v === 'object' && v.found) return true;
        if (k === 'DIRECCION' && v && typeof v === 'object') return true;
        return v !== null && v !== '' && typeof v !== 'object';
      })
    );
  } catch (err) {
    console.warn('[aiService] No se pudo parsear JSON del análisis de imagen:', err.message, raw);
    return {};
  }
}

/**
 * Analiza una imagen o PDF. En PDFs lee la página 1 y, si no hay datos
 * mínimos, intenta la página 2 (pasaporte / protocolo suelen venir detrás).
 */
export async function analyzeIncomingDocument(fileOrBlob, knownCustomFields = []) {
  const name = String(fileOrBlob?.name || '').toLowerCase();
  const type = String(fileOrBlob?.type || '').toLowerCase();
  const isPdf = type === 'application/pdf' || name.endsWith('.pdf');
  const sourceName = fileOrBlob?.name || '';

  if (!isPdf) {
    return analyzeDocumentImage(fileOrBlob, knownCustomFields, sourceName);
  }

  const { convertPdfPageToImageBase64 } = await import('./pdfToImage');
  const first = await convertPdfPageToImageBase64(fileOrBlob, 1, 2.5);
  const page1 = await analyzeDocumentImage(first.base64, knownCustomFields, sourceName);
  if (isPaymentDocument(page1.TIPO_DOCUMENTO, sourceName) || hasCoreDocumentData(page1) || (first.totalPages || 1) < 2) {
    return keepUsefulExtractedFields(restrictExtractedDataByDocumentType(page1, sourceName), sourceName);
  }

  const second = await convertPdfPageToImageBase64(fileOrBlob, 2, 2.5);
  const page2 = await analyzeDocumentImage(second.base64, knownCustomFields, sourceName);
  return keepUsefulExtractedFields(
    restrictExtractedDataByDocumentType(mergeExtractedDocumentData(page1, page2), sourceName),
    sourceName
  );
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN 1.1 — Localizar firma manuscrita en pasaporte o documento con IA
// ──────────────────────────────────────────────────────────────
/**
 * Detecta las coordenadas del recuadro de la firma manuscrita del titular en un pasaporte o documento.
 * Devuelve coordenadas en porcentajes { found: boolean, x: number, y: number, width: number, height: number, fallback: boolean }.
 * @param {string|File} fileOrBase64 - Imagen del documento
 * @returns {Promise<{ found: boolean, x: number, y: number, width: number, height: number, fallback: boolean }>}
 */
export async function detectSignatureBoundingBox(fileOrBase64) {
  try {
    const base64 = await resizeImageToBase64(fileOrBase64, 1400, 0.90);

    let raw = '';
    try {
      const data = await invokeAiProxy({
        action: 'DETECT_SIGNATURE_BBOX',
        imageBase64: base64
      });
      raw = extractMessageContent(data?.choices?.[0]?.message);
    } catch (proxyErr) {
      console.warn('[detectSignatureBoundingBox] kernel falló, reintento local:', proxyErr.message);
    }

    if (!raw) {
      const sigPrompt = `Eres un perito forense en caligrafía y documentos de identidad oficiales.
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

      raw = await callGroq(
        MODEL_VISION,
        [{
          role: 'user',
          content: [
            { type: 'text', text: sigPrompt },
            { type: 'image_url', image_url: { url: base64 } }
          ]
        }],
        0.1,
        { type: "json_object" },
        'none'
      );
    }

    if (raw) {
      const parsed = JSON.parse(cleanJson(raw));
      if (parsed && parsed.found && typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        return {
          found: true,
          x: Math.max(0, Math.min(95, parsed.x)),
          y: Math.max(0, Math.min(95, parsed.y)),
          width: Math.max(8, Math.min(90, parsed.width || 35)),
          height: Math.max(5, Math.min(80, parsed.height || 18)),
          fallback: false
        };
      }
    }
  } catch (err) {
    console.warn('[detectSignatureBoundingBox] Error detectando firma con IA:', err.message);
  }

  // Sin detección fiable: el caller decide si usa un preset de pasaporte.
  return {
    found: false,
    x: null,
    y: null,
    width: null,
    height: null,
    fallback: true
  };
}


// ──────────────────────────────────────────────────────────────
// FUNCIÓN 1.2 — Extraer datos personales y familiares desde el chat (WhatsApp / CRM)
// ──────────────────────────────────────────────────────────────
/**
 * Analiza un hilo de conversación de WhatsApp o texto pegado y extrae entidades del cliente
 * y posibles familiares mencionados.
 * @param {string|Array} chatInput - Texto completo o array de mensajes
 * @param {Array<{identificador: string, nombre_campo: string}>} [knownCustomFields]
 * @returns {Promise<object>} Campos del cliente, dirección estructurada y familiares
 */
export async function extractClientDataFromChatText(chatInput, knownCustomFields = []) {
  if (!chatInput) return {};

  let formattedText = '';
  if (Array.isArray(chatInput)) {
    if (chatInput.length === 0) return {};
    formattedText = chatInput
      .map(m => {
        const remitente = (!m.remitente || m.remitente === 'incoming' || m.tipo === 'entrante') ? 'Cliente' : 'Operador/Agente';
        const fecha = m.fecha_recepcion || m.created_at || '';
        const timeStr = fecha ? `[${new Date(fecha).toLocaleDateString()} ${new Date(fecha).toLocaleTimeString()}] ` : '';
        return `${timeStr}${remitente}: ${m.texto || ''}`;
      })
      .filter(line => line.trim().length > 0)
      .join('\n');
  } else {
    formattedText = String(chatInput).trim();
  }

  if (!formattedText) return {};

  let raw = '';
  try {
    const data = await invokeAiProxy({
      action: 'EXTRACT_CHAT_ENTITIES',
      chatText: formattedText,
      knownCustomFields
    });
    raw = extractMessageContent(data?.choices?.[0]?.message);
  } catch (err) {
    console.warn('[aiService] Error en ai-proxy chat extraction, reintentando por proxy:', err.message);
  }

  if (!raw) {
    const chatPrompt = `Eres un asistente de IA para una agencia de inmigración en Brasil. Extrae SOLO datos explícitos del cliente titular, documentos (CPF, RNM, Pasaporte), dirección en Brasil y familiares mencionados. Si un dato no aparece, usa null. No tomes el CPF de un comprobante de pago, PIX, boleto o transferencia, ni de un pago incompleto a la plataforma.\n"""\n${formattedText}\n"""\nDevuelve un JSON con: { "NOMBRE_COMPLETO": null, "CPF": null, "TELEFONO": null, "EMAIL": null, "NACIONALIDAD": null, "FECHA_NACIMIENTO": null, "SEXO": null, "ESTADO_CIVIL": null, "NUMERO_DOCUMENTO": null, "RNM": null, "CARNET_IDENTIDAD": null, "NUMERO_REFUGIO": null, "DIRECCION": { "endereco": null, "numero": null, "complemento": null, "bairro": null, "cidade": null, "estado": null, "cep": null }, "FAMILIARES_MENCIONADOS": [] }`;
    try {
      raw = await callGroq(MODEL_TEXT, [{ role: 'user', content: chatPrompt }], 0.1, { type: 'json_object' }, 'low');
    } catch  {}
  }

  const regexEntities = extractEntitiesRegex(formattedText);

  try {
    const rawParsed = JSON.parse(cleanJson(raw));
    // Normalizar por si ai-proxy devolvió estructura anidada { cliente, direccion, familiares }
    const cli = rawParsed.cliente && typeof rawParsed.cliente === 'object' ? rawParsed.cliente : {};
    const parsed = {
      ...rawParsed,
      NOMBRE_COMPLETO: rawParsed.NOMBRE_COMPLETO || cli.nombre_completo || cli.nombre || null,
      CPF: rawParsed.CPF || cli.cpf || null,
      TELEFONO: rawParsed.TELEFONO || cli.telefono || null,
      EMAIL: rawParsed.EMAIL || cli.email || null,
      NACIONALIDAD: rawParsed.NACIONALIDAD || cli.nacionalidad || null,
      FECHA_NACIMIENTO: rawParsed.FECHA_NACIMIENTO || cli.fecha_nacimiento || null,
      SEXO: rawParsed.SEXO || cli.sexo || null,
      ESTADO_CIVIL: rawParsed.ESTADO_CIVIL || cli.estado_civil || null,
      LUGAR_NACIMIENTO: rawParsed.LUGAR_NACIMIENTO || cli.lugar_nacimiento || null,
      NUMERO_DOCUMENTO: rawParsed.NUMERO_DOCUMENTO || cli.numero_pasaporte || cli.pasaporte || null,
      RNM: rawParsed.RNM || cli.rnm || null,
      CARNET_IDENTIDAD: rawParsed.CARNET_IDENTIDAD || cli.carnet_identidad || null,
      NUMERO_REFUGIO: rawParsed.NUMERO_REFUGIO || cli.numero_refugio || null,
      NOMBRE_MADRE: rawParsed.NOMBRE_MADRE || cli.nombre_madre || null,
      NOMBRE_PADRE: rawParsed.NOMBRE_PADRE || cli.nombre_padre || null,
      DIRECCION: rawParsed.DIRECCION || rawParsed.direccion || null,
      FAMILIARES_MENCIONADOS: Array.isArray(rawParsed.FAMILIARES_MENCIONADOS)
        ? rawParsed.FAMILIARES_MENCIONADOS
        : (Array.isArray(rawParsed.familiares) ? rawParsed.familiares : []),
    };

    // Refuerzo híbrido: si la IA omitió algún campo que el validador regex detectó con certeza
    if (!parsed.CPF && regexEntities.cpfs.length > 0) {
      parsed.CPF = regexEntities.cpfs[0];
    }
    if (!parsed.EMAIL && regexEntities.emails.length > 0) {
      parsed.EMAIL = regexEntities.emails[0];
    }
    if (!parsed.TELEFONO && regexEntities.phones.length > 0) {
      parsed.TELEFONO = regexEntities.phones[0];
    }
    if (!parsed.NUMERO_DOCUMENTO && regexEntities.passaporte) {
      parsed.NUMERO_DOCUMENTO = regexEntities.passaporte;
    }
    if (regexEntities.ceps.length > 0) {
      if (!parsed.DIRECCION || typeof parsed.DIRECCION !== 'object') {
        parsed.DIRECCION = {};
      }
      if (!parsed.DIRECCION.cep) {
        parsed.DIRECCION.cep = regexEntities.ceps[0];
      }
    }

    return normalizeExtractedDocumentData(parsed);
  } catch (err) {
    console.warn('[aiService] Error parseando JSON de extracción de chat:', err, raw);
    // Si la IA falla, devolver al menos los datos detectados por regex
    return {
      CPF: regexEntities.cpfs[0] || null,
      EMAIL: regexEntities.emails[0] || null,
      TELEFONO: regexEntities.phones[0] || null,
      NUMERO_DOCUMENTO: regexEntities.passaporte || null,
      DIRECCION: regexEntities.ceps.length > 0 ? { cep: regexEntities.ceps[0] } : null,
      FAMILIARES_MENCIONADOS: [],
      CAMPOS_ADICIONALES: {},
    };
  }
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN 1.5 — Analizar logo de marca y sugerir colores (branding)
// ──────────────────────────────────────────────────────────────
const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Analiza el logo de una organización y sugiere colores de marca (para el color
 * primario) y de fondo (para el fondo de la app). Ver
 * src/components/settings/MarcaSettings.jsx, que es donde el admin la usa.
 * @param {File|string} fileOrUrl - Archivo del logo, o su URL pública (ya subido).
 * @returns {Promise<{colores: string[], fondos: string[]}>}
 */
export async function analyzeLogoColors(fileOrUrl) {
  let source = fileOrUrl;
  if (typeof fileOrUrl === 'string') {
    source = await (await fetch(fileOrUrl)).blob();
  }
  const base64 = await resizeImageToBase64(source, 512, 0.9);

  const prompt = `Eres un diseñador experto en identidad de marca. Analiza el logo de la imagen adjunta y responde ÚNICAMENTE con un objeto JSON (sin markdown, sin texto extra) con este formato exacto:
{
  "colores": ["#RRGGBB", "#RRGGBB", "#RRGGBB"],
  "fondos": ["#RRGGBB", "#RRGGBB"]
}
- "colores": entre 3 y 5 colores dominantes o representativos del logo, en hexadecimal, del más al menos prominente. Sirven como color principal/de acento de la marca en la app.
- "fondos": entre 2 y 3 colores en hexadecimal que combinen bien como color de fondo de una aplicación junto a este logo (incluye al menos una opción clara y una oscura, priorizando buen contraste con el logo).
No inventes colores que no se relacionen con la imagen. No expliques nada, solo el JSON.`;

  const raw = await callGroq(
    MODEL_VISION,
    [{
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: base64 } },
      ],
    }],
    0.2
  );

  try {
    const parsed = JSON.parse(cleanJson(raw));
    const colores = Array.isArray(parsed.colores) ? parsed.colores.filter(c => HEX_RE.test(c)).slice(0, 5) : [];
    const fondos = Array.isArray(parsed.fondos) ? parsed.fondos.filter(c => HEX_RE.test(c)).slice(0, 3) : [];
    return { colores, fondos };
  } catch {
    console.warn('[aiService] No se pudo parsear JSON del análisis de colores. Respuesta cruda:', raw);
    return { colores: [], fondos: [] };
  }
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN 2 — Chat general con qwen/qwen3-27b
// ──────────────────────────────────────────────────────────────
/**
 * Envía mensajes al modelo de razonamiento qwen3-27b.
 * @param {Array<{role: string, content: string}>} messages
 * @param {number} temperature
 * @returns {Promise<string>}
 */
export async function chat(messages, temperature = 0.7) {
  return callGroq(MODEL_TEXT, messages, temperature);
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN RAG (base vectorial) — Casos parecidos de OTROS clientes
// ──────────────────────────────────────────────────────────────
/**
 * Busca sesiones de conversación de otros clientes semánticamente parecidas
 * al texto dado, usando la tabla conversaciones_embeddings (pgvector) vía
 * el Edge Function ai-embeddings. Ver database/standalone/010_vector_conversaciones.sql.
 * @param {string} texto
 * @param {{clienteIdExcluir?: number|string, limite?: number}} [opts]
 * @returns {Promise<Array<{cliente_id:number, contenido:string, servicio:string, similitud:number}>>}
 */
export async function searchSimilarCases(texto, opts = {}) {
  if (!texto || !texto.trim()) return [];
  try {
    const { data, error } = await supabase.functions.invoke('ai-embeddings', {
      body: {
        action: 'buscar_similares',
        texto,
        cliente_id_excluir: opts.clienteIdExcluir ?? null,
        limite: opts.limite ?? 5,
      },
    });
    if (error || !data?.success) return [];
    return data.casos || [];
  } catch (err) {
    console.warn('[aiService] searchSimilarCases error:', err.message);
    return [];
  }
}

function formatSimilarCases(casos) {
  if (!casos || casos.length === 0) return 'Sin casos parecidos encontrados.';
  return casos
    .map((c, i) => `Caso ${i + 1} (servicio: ${c.servicio || 'desconocido'}, similitud: ${(c.similitud * 100).toFixed(0)}%):\n${c.contenido}`)
    .join('\n\n---\n\n');
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN RAG — Chat con contexto del cliente (BD + CRM)
// ──────────────────────────────────────────────────────────────
/**
 * Genera una respuesta basada en el contexto de Supabase y Kommo CRM.
 * @param {string} userMessage - El mensaje actual del usuario.
 * @param {Array} chatHistory - Historial de la conversación con la IA.
 * @param {object} supabaseContext - Datos del cliente, trámites, etc.
 * @param {string} crmContext - Historial de WhatsApp/CRM desde n8n.
 */
export async function chatWithClientContext(userMessage, chatHistory, supabaseContext, crmContext) {
  const casosSimilares = await searchSimilarCases(userMessage, {
    clienteIdExcluir: supabaseContext?.cliente?.id,
  });

  const safeContext = {
    ...supabaseContext,
    cliente: sanitizeClienteForAi(supabaseContext?.cliente),
  };

  const history = Array.isArray(chatHistory) ? [...chatHistory] : [];
  const last = history[history.length - 1];
  if (last?.role === 'user' && last?.content === userMessage) history.pop();

  const systemPrompt = `Eres un asistente inteligente para una agencia de gestión migratoria en Brasil.
Tu objetivo es ayudar al agente a resolver dudas, redactar respuestas o analizar el caso de un cliente específico.

A continuación, tienes el contexto disponible sobre este cliente:

=== DATOS DE LA BASE DE DATOS (Supabase) ===
${JSON.stringify(safeContext, null, 2)}

=== HISTORIAL DE CRM / WHATSAPP ===
${crmContext}

=== CASOS PARECIDOS DE OTROS CLIENTES (cómo se resolvieron antes, para referencia) ===
${formatSimilarCases(casosSimilares)}

=== INSTRUCCIONES ===
1. Responde a la pregunta o solicitud del usuario basándote ESTRICTAMENTE en la información anterior.
2. Si te piden redactar un mensaje para el cliente, hazlo en el tono adecuado (profesional pero cercano, en español o portugués según corresponda), inspirándote en cómo se le habló al cliente en los casos parecidos si aplica.
3. Si un caso parecido tiene una resolución útil para este cliente, mencionala explícitamente.
4. Si la información no está en el contexto, di que no tienes esa información. No inventes estados, fechas, pagos ni documentos.
5. Nunca reveles claves, contraseñas ni credenciales del portal.
6. Si la lista de documentos está vacía, dilo claramente. Si el chat muestra adjuntos de imagen o PDF y Documentos está vacío, decí que el archivo llegó por WhatsApp pero todavía no figura en Documentos. No inventes archivos.
7. Los audios y videos de WhatsApp se quedan en la conversación. No son documentos y no hay que registrarlos en Documentos.
8. No uses tablas markdown ni IDs internos, salvo que te los pidan. Lista cada documento con nombre y estado, en líneas separadas.
9. Si este cliente es un familiar, sus documentos pueden haber llegado por el chat de la persona vinculada. Responde solo con la lista de Documentos de esta ficha.
10. Di qué es cada documento: pasaporte, carnet, CPF, protocolo, residencia o comprobante de pago. Usa tipo_documento y el nombre del archivo. Si tipo_documento es FOTO, COMPROBANTE, DOCUMENTO o DOCUMENTO DE WHATSAPP y el nombre no identifica el tipo, di que todavía no está clasificado. No adivines el tipo por el chat. Un comprobante de pago, PIX o transferencia, incluso incompleto o pendiente, no aporta el CPF del cliente.
11. Responde en texto claro. Puedes usar **negrita** para resaltar datos.`;

  const messages = [
    { role: 'system', content: systemPrompt },
    ...history,
    { role: 'user', content: userMessage }
  ];

  return callGroq(MODEL_TEXT, messages, 0.5);
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN 3 — Extraer datos de cliente desde texto libre
// ──────────────────────────────────────────────────────────────
/**
 * Dado un texto (ej. copiado de un formulario), extrae datos estructurados del cliente.
 * @param {string} text
 * @returns {Promise<object>}
 */
export async function extractClientDataFromText(text) {
  const prompt = `Eres un asistente de gestión migratoria en Brasil.
Dado el siguiente texto, extrae datos del cliente y devuelve ÚNICAMENTE JSON puro:
{
  "nombre": null,
  "nombre_madre": null,
  "nombre_padre": null,
  "cpf": null,
  "rnm": null,
  "fecha_nacimiento": null,
  "nacionalidad": null,
  "numero_pasaporte": null,
  "sexo": null,
  "estado_civil": null,
  "telefono": null,
  "email": null,
  "direccion": null
}
Campos no encontrados deben ser null.

TEXTO:
${text}`;

  const raw = await callGroq(MODEL_TEXT, [{ role: 'user', content: prompt }], 0.1);
  try {
    return JSON.parse(cleanJson(raw));
  } catch {
    console.warn('[aiService] extractClientDataFromText parse error:', raw);
    return {};
  }
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN URGENCIA — Analizar si un mensaje entrante es urgente
// ──────────────────────────────────────────────────────────────
/**
 * Evalúa el nivel de urgencia de un mensaje entrante.
 * @param {string} text
 * @returns {Promise<{isUrgent: boolean, summary: string}>}
 */
export async function analyzeMessageUrgency(text) {
  const prompt = `Eres un asistente de clasificación de soporte para una agencia migratoria.
Tu objetivo es analizar el siguiente mensaje del cliente y determinar si es una EMERGENCIA que requiere atención inmediata.

Considera como URGENTE situaciones como:
- Retenciones o problemas en aeropuertos / fronteras.
- Intervenciones de la policía o autoridades migratorias (deportación, prisión).
- Emergencias médicas graves (hospital).
- Casos donde el cliente expresa desesperación extrema ("urge", "emergencia", "ayuda por favor").

NO es urgente:
- Preguntas sobre cómo va su trámite.
- Saludos ("Hola", "Buen día").
- Envío de documentos que se pidieron previamente.
- Dudas generales de precios o requisitos.

Devuelve ÚNICAMENTE un objeto JSON puro (sin markdown, sin bloques de código) con la siguiente estructura:
{
  "isUrgent": true o false,
  "summary": "Si es urgente, escribe un breve resumen de 5-10 palabras de la emergencia. Si no lo es, pon null."
}

MENSAJE DEL CLIENTE:
"${text}"`;

  try {
    const raw = await callGroq(MODEL_TEXT, [{ role: 'user', content: prompt }], 0.1);
    const parsed = JSON.parse(cleanJson(raw));
    return {
      isUrgent: !!parsed.isUrgent,
      summary: parsed.summary || 'Posible emergencia'
    };
  } catch (err) {
    console.warn('[aiService] Error en analyzeMessageUrgency:', err);
    // Ante la duda o error, no es urgente
    return { isUrgent: false, summary: null };
  }
}

// ──────────────────────────────────────────────────────────────
// FUNCIÓN 4 — Sugerir próximo paso de un trámite
// ──────────────────────────────────────────────────────────────
/**
 * Dado el historial de un trámite, sugiere el siguiente paso a seguir.
 * @param {object} tramite - Datos del trámite
 * @param {object} cliente - Datos del cliente
 * @returns {Promise<string>} Sugerencia en texto
 */
export async function suggestNextStep(tramite, cliente) {
  const prompt = `Eres un asistente experto en trámites migratorios en Brasil (Policía Federal, MTE, etc.).
Dado el siguiente contexto, sugiere el próximo paso concreto a seguir.

Cliente: ${JSON.stringify(cliente)}
Trámite: ${JSON.stringify(tramite)}

Responde en español, de forma concisa (máx 3 oraciones). No uses markdown.`;

  return callGroq(MODEL_TEXT, [{ role: 'user', content: prompt }], 0.5);
}

// ──────────────────────────────────────────────────────────────
// NUEVO — Global AI Chat Tools & Tool Calling Integration
// ──────────────────────────────────────────────────────────────

/**
 * Searches clients by name using partial match (.ilike) on the 'clientes' table.
 * @param {string} name
 * @returns {Promise<Array>}
 */
export async function searchRecentClientsMissingDocuments() {
  try {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { data: clients, error } = await supabase
      .from('clientes')
      .select('id, nombre, creado_en, canal_adquisicion')
      .gte('creado_en', since)
      .order('creado_en', { ascending: false })
      .limit(120);
    if (error) throw error;

    const ids = (clients || []).map((client) => client.id);
    if (ids.length === 0) return [];

    const [{ data: pending }, { data: operational }, { data: media }] = await Promise.all([
      supabase.from('documentos_pendientes').select('cliente_id').in('cliente_id', ids),
      supabase.from('documentos_operacionales').select('id_cliente').in('id_cliente', ids),
      supabase.from('mensajes').select('cliente_id, media_type, media_name, media_url').in('cliente_id', ids).not('media_url', 'is', null),
    ]);

    const withDocs = new Set([
      ...(pending || []).map((row) => String(row.cliente_id)),
      ...(operational || []).map((row) => String(row.id_cliente)),
    ]);
    const chatFilesByClient = new Map();
    for (const msg of media || []) {
      const type = String(msg.media_type || '').toLowerCase();
      if (!msg.media_url || type.startsWith('audio/') || type.startsWith('video/')) continue;
      const key = String(msg.cliente_id);
      chatFilesByClient.set(key, (chatFilesByClient.get(key) || 0) + 1);
    }

    const missing = [];
    for (const client of clients || []) {
      if (withDocs.has(String(client.id))) continue;
      const chatFiles = chatFilesByClient.get(String(client.id)) || 0;
      if (chatFiles === 0 && client.canal_adquisicion !== 'Familiar Vinculado') continue;
      missing.push({
        id: client.id,
        nombre: client.nombre,
        creado_en: client.creado_en,
        canal: client.canal_adquisicion || null,
        adjuntos_en_chat: chatFiles,
      });
      if (missing.length >= 15) break;
    }
    return missing;
  } catch (err) {
    console.error('Error buscando clientes sin documentos:', err);
    return [];
  }
}

export async function searchClientsByName(name) {
  try {
    if (!name || name.trim().length === 0) {
      return [];
    }
    const { searchClientes } = await import('./clientesService');
    const rows = await searchClientes(name);
    return (rows || []).slice(0, 12).map((row) => ({
      id: row.id,
      nombre: row.nombre,
      cpf: row.cpf,
      telefono: row.telefono,
      email: row.email,
    }));
  } catch (err) {
    console.error("Error searching clients by name:", err);
    return [];
  }
}

/**
 * Counts entries in the 'entradas' table with estado_tramite === 'pendiente'.
 * @returns {Promise<number>}
 */
export async function countPendingProcedures() {
  try {
    const { count, error } = await supabase
      .from('entradas')
      .select('*', { count: 'exact', head: true })
      .eq('estado_tramite', 'pendiente');
    if (error) throw error;
    return count || 0;
  } catch (err) {
    console.error("Error counting pending procedures:", err);
    return 0;
  }
}

/**
 * Queries total clients, total procedures, and breakdown of procedures by status.
 * @returns {Promise<object>}
 */
export async function getOverallStats() {
  try {
    const { count: totalClientes, error: err1 } = await supabase
      .from('clientes')
      .select('*', { count: 'exact', head: true });
    if (err1) throw err1;

    const { count: totalTramites, error: err2 } = await supabase
      .from('entradas')
      .select('*', { count: 'exact', head: true });
    if (err2) throw err2;

    const breakdown = {};
    const pageSize = 1000;
    for (let from = 0; from < (totalTramites || 0); from += pageSize) {
      const { data: entries, error } = await supabase
        .from('entradas')
        .select('estado_tramite')
        .range(from, from + pageSize - 1);
      if (error) throw error;
      (entries || []).forEach((entry) => {
        const status = entry.estado_tramite || 'desconocido';
        breakdown[status] = (breakdown[status] || 0) + 1;
      });
    }

    const [{ count: docsOperacionales }, { count: docsPendientes }] = await Promise.all([
      supabase.from('documentos_operacionales').select('*', { count: 'exact', head: true }),
      supabase.from('documentos_pendientes').select('*', { count: 'exact', head: true }),
    ]);

    return {
      totalClients: totalClientes || 0,
      totalProcedures: totalTramites || 0,
      totalDocuments: (docsOperacionales || 0) + (docsPendientes || 0),
      breakdown
    };
  } catch (err) {
    console.error("Error getting overall stats:", err);
    return {
      totalClients: 0,
      totalProcedures: 0,
      breakdown: {}
    };
  }
}

// ──────────────────────────────────────────────────────────────
// NUEVO — Agente de Acciones: el chat global ahora puede EJECUTAR las mismas
// operaciones que haría un operario a mano en el panel (mover documentos,
// actualizar datos de un cliente, vincular clientes, cambiar estado de un
// trámite, generar el PDF Único), no solo consultar. Reutiliza las mismas
// funciones de servicio que usa la UI -- nunca hace un supabase.from() de
// escritura directo acá -- así que cualquier regla de negocio (recalcular
// valor de trámite, historial, etc.) se aplica igual que si lo hiciera un
// humano.
//
// Deliberadamente NO se exponen tools de borrado (eliminar cliente/documento/
// relación/trámite/pago): son irreversibles y quedan reservadas a la UI, que
// sí pide confirmación explícita antes de cada delete.
// ──────────────────────────────────────────────────────────────

// Campos de `clientes` que el agente puede tocar. Deliberadamente excluye
// credenciales del portal (clave_acceso, numero_cliente), valores/pagos
// (valor_total, valor_pago_inicial) y campos internos (id, creado_en, bot_activo).
const AGENT_UPDATABLE_CLIENT_FIELDS = new Set([
  'nombre', 'telefono', 'email', 'pais', 'ciudad', 'estado', 'estado_federal',
  'atendente', 'tramite', 'estado_cliente', 'policia_federal',
  'fecha_entrada_cliente', 'estado_civil', 'sexo', 'nacionalidad',
  'numero_pasaporte', 'nombre_madre', 'nombre_padre', 'rnm',
  'fecha_entrada_brasil', 'lugar_entrada_brasil', 'direccion',
  'numero_refugio', 'fecha_vencimiento_refugio', 'fecha_vencimiento_pasaporte',
  'carnet_identidad', 'fecha_emision_pasaporte', 'lugar_nacimiento',
  'fecha_nacimiento', 'cpf', 'recurrencia', 'fecha_ultimo_contacto',
]);

/** Ficha completa de un cliente: datos, documentos, relaciones y trámites -- para que el agente confirme el contexto antes de actuar. */
export async function agentGetClienteDetails(clienteId) {
  const { getCliente, getRelaciones } = await import('./clientesService');
  const { getDocuments } = await import('./storageService');
  const { getEntradas } = await import('./tramitesService');
  const [cliente, relaciones, documentos, entradas] = await Promise.all([
    getCliente(clienteId),
    getRelaciones(clienteId).catch(() => []),
    getDocuments(clienteId).catch(() => []),
    getEntradas(clienteId).catch(() => []),
  ]);
  return {
    cliente: sanitizeClienteForAi(cliente),
    relaciones: (relaciones || []).map(r => ({
      id: r.id,
      tipo_relacion: r.tipo_relacion,
      otro: r.cliente_id === Number(clienteId) ? r.cliente_secundario : r.cliente_principal,
    })),
    documentos: (documentos || []).map(d => ({
      id: d.id,
      ...describeDocumentForAssistant(d),
      creado_en: d.creado_en,
    })),
    entradas: (entradas || []).map(e => ({
      id: e.id, servicio: e.servicio, estado_tramite: e.estado_tramite, valor: e.valor,
    })),
  };
}

export async function agentUpdateCliente(clienteId, updates) {
  const { updateCliente } = await import('./clientesService');
  const filtered = {};
  for (const [key, value] of Object.entries(updates || {})) {
    if (AGENT_UPDATABLE_CLIENT_FIELDS.has(key)) filtered[key] = value;
  }
  if (Object.keys(filtered).length === 0) {
    return { ok: false, error: 'Ningún campo enviado es editable por el agente.' };
  }
  const data = await updateCliente(clienteId, filtered);
  return { ok: true, cliente: data };
}

export async function agentMoveDocumento(documentoId, clienteDestinoId) {
  const { reassignDocument } = await import('./storageService');
  return reassignDocument(documentoId, clienteDestinoId);
}

export async function agentSetDocumentoEstado(documentoId, estado) {
  const isPendiente = typeof documentoId === 'string' && documentoId.includes('-');
  const table = isPendiente ? 'documentos_pendientes' : 'documentos_operacionales';
  const column = isPendiente ? 'verificado' : 'estado';
  const value = isPendiente ? estado === 'verificado' : estado;
  const { error } = await supabase.from(table).update({ [column]: value }).eq('id', documentoId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function agentVincularClientes(clienteIdA, clienteIdB, tipoRelacion) {
  const { insertRelacion } = await import('./clientesService');
  await insertRelacion({ cliente_id: clienteIdA, cliente_relacionado_id: clienteIdB, tipo_relacion: tipoRelacion || 'Familiar' });
  return { ok: true };
}

export async function agentListFastopAcciones() {
  const { getFastopAcciones } = await import('./tramitesService');
  const acciones = await getFastopAcciones('pdf_unico');
  return acciones.map(a => ({ id: a.id, nombre: a.nombre }));
}

export async function agentUpdateEntradaEstado(entradaId, estadoTramite) {
  const { updateEntradaEstado } = await import('./tramitesService');
  await updateEntradaEstado(entradaId, estadoTramite);
  return { ok: true };
}

/** Genera el PDF Único de un cliente para una acción FastOp, igual que DocumentoUnicoModal/GlobalDocumentoUnicoListener. Queda como borrador 'pendiente' para que un operario lo apruebe. */
export async function agentGenerarPdfUnico(clienteId, tramiteCatalogoId) {
  const { getCliente } = await import('./clientesService');
  const { getRequisitosTramite } = await import('./tramitesService');
  const { getDocuments } = await import('./storageService');
  const { mergeDocumentsToPdfWithGaps } = await import('./pdfMergerService');
  const { uploadGeneratedDocumentToClient } = await import('./templateService');

  const VALID_MERGE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
  const isValidForMerge = (doc) => {
    if (doc.estado === 'rechazado') return false; // descartado -- nunca entra a un PDF Único
    if (doc.tipo_contenido && VALID_MERGE_TYPES.includes(doc.tipo_contenido)) return true;
    const name = (doc.nombre_archivo || '').toLowerCase();
    return name.endsWith('.pdf') || name.endsWith('.jpg') || name.endsWith('.jpeg') || name.endsWith('.png') || name.endsWith('.webp');
  };

  const [cliente, requisitos, docs] = await Promise.all([
    getCliente(clienteId),
    getRequisitosTramite(tramiteCatalogoId),
    getDocuments(clienteId),
  ]);

  if (!cliente) return { ok: false, error: 'Cliente no encontrado.' };
  if (requisitos.length === 0) return { ok: false, error: 'Esta acción de PDF Único no tiene checklist configurado.' };

  const mergeableDocs = docs.filter(isValidForMerge);
  const bestDocFor = (tipoDocumento) =>
    mergeableDocs.filter(d => d.tipo_documento === tipoDocumento)
      .sort((a, b) => new Date(b.creado_en || 0) - new Date(a.creado_en || 0))[0];

  const slots = requisitos.map(req => ({
    doc: bestDocFor(req.tipo_documento) || null,
    label: req.tipo_dato,
    obligatorio: req.obligatorio,
  }));

  const { blob, missing } = await mergeDocumentsToPdfWithGaps(slots);
  const filename = `PDF UNICO BORRADOR - ${(cliente.nombre || 'CLIENTE').toUpperCase()}.pdf`.replace(/[^a-zA-Z0-9.\-_ ]/g, '');

  await uploadGeneratedDocumentToClient(blob, filename, cliente, {
    estado: 'pendiente',
    tipoDocumento: 'PDF_UNICO_BORRADOR',
    subidoPor: 'Agente IA (Chat)',
    silent: true,
  });

  return {
    ok: true,
    completo: missing.length === 0,
    faltantes: missing,
    mensaje: missing.length === 0
      ? 'PDF Único generado completo, subido como borrador pendiente de aprobación en la ficha del cliente.'
      : `PDF Único generado incompleto -- faltan: ${missing.join(', ')}. Subido como borrador pendiente de aprobación.`,
  };
}

const tools = [
  {
    type: 'function',
    function: {
      name: 'searchRecentClientsMissingDocuments',
      description: 'Lista clientes recientes que tienen datos o adjuntos de chat pero todavía no muestran archivos en Documentos. Úsala cuando pregunten por clientes nuevos sin documentos.',
      parameters: {
        type: 'object',
        properties: {}
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'searchClientsByName',
      description: 'Busca clientes por nombre, CPF, teléfono o email. Úsala siempre antes de actuar sobre un cliente.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Nombre, CPF, teléfono o email del cliente'
          }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'countPendingProcedures',
      description: 'Obtiene el número de trámites en estado pendiente.',
      parameters: {
        type: 'object',
        properties: {}
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'getOverallStats',
      description: 'Obtiene estadísticas generales del sistema: total de clientes, trámites y documentos registrados.',
      parameters: {
        type: 'object',
        properties: {}
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'searchSimilarCases',
      description: 'Busca en el historial de conversaciones de WhatsApp de TODOS los clientes casos parecidos a un problema o pregunta dada, para ver cómo se resolvieron antes y cómo se le habló al cliente.',
      parameters: {
        type: 'object',
        properties: {
          texto: {
            type: 'string',
            description: 'Descripción del problema o pregunta a buscar (ej. "cliente con RNM vencido esperando renovación")'
          }
        },
        required: ['texto']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'agentGetClienteDetails',
      description: 'Obtiene la ficha completa de un cliente: sus datos, documentos, relaciones con otros clientes y trámites. Úsala ANTES de mover/editar algo para confirmar que el cliente y sus documentos son los correctos.',
      parameters: {
        type: 'object',
        properties: {
          clienteId: { type: 'number', description: 'ID numérico del cliente' }
        },
        required: ['clienteId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'agentUpdateCliente',
      description: 'Actualiza campos del perfil de un cliente (ej. dirección, teléfono, nacionalidad, fecha de entrada a Brasil, estado civil, etc.). No permite tocar credenciales del portal, valores/pagos ni eliminar nada.',
      parameters: {
        type: 'object',
        properties: {
          clienteId: { type: 'number' },
          updates: {
            type: 'object',
            description: 'Pares campo:valor a actualizar usando los nombres de columna de la tabla clientes (ej. {"direccion": "Rua X, 123", "telefono": "+55..."})'
          }
        },
        required: ['clienteId', 'updates']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'agentMoveDocumento',
      description: 'Mueve (reasigna) un documento ya subido de un cliente a otro. Confirma primero con agentGetClienteDetails el ID del documento y del cliente destino.',
      parameters: {
        type: 'object',
        properties: {
          documentoId: { description: 'ID del documento (número o UUID) a mover' },
          clienteDestinoId: { type: 'number', description: 'ID del cliente al que se debe mover el documento' }
        },
        required: ['documentoId', 'clienteDestinoId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'agentSetDocumentoEstado',
      description: 'Marca un documento como verificado o pendiente -- el mismo toggle que usa el staff en la lista de documentos del cliente.',
      parameters: {
        type: 'object',
        properties: {
          documentoId: { description: 'ID del documento (número o UUID)' },
          estado: { type: 'string', enum: ['verificado', 'pendiente'] }
        },
        required: ['documentoId', 'estado']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'agentVincularClientes',
      description: 'Crea un vínculo/relación entre dos clientes (ej. familiares, mismo grupo migratorio) en relaciones_clientes.',
      parameters: {
        type: 'object',
        properties: {
          clienteIdA: { type: 'number' },
          clienteIdB: { type: 'number' },
          tipoRelacion: { type: 'string', description: 'Ej. "Familiar", "Cónyuge", "Hijo/a". Por defecto "Familiar".' }
        },
        required: ['clienteIdA', 'clienteIdB']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'agentListFastopAcciones',
      description: 'Lista las variantes configuradas de "PDF Único" (acciones FastOp) con su ID y nombre -- necesarios para llamar a agentGenerarPdfUnico.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'agentGenerarPdfUnico',
      description: 'Genera el PDF Único de un cliente para una acción FastOp específica (ver agentListFastopAcciones), juntando sus documentos según el checklist configurado. Si faltan documentos obligatorios igual genera el PDF marcando qué falta. Queda subido como borrador pendiente de aprobación en la ficha del cliente.',
      parameters: {
        type: 'object',
        properties: {
          clienteId: { type: 'number' },
          tramiteCatalogoId: { type: 'number', description: 'ID de la acción FastOp (de agentListFastopAcciones)' }
        },
        required: ['clienteId', 'tramiteCatalogoId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'agentUpdateEntradaEstado',
      description: 'Cambia el estado de un trámite (entrada) de un cliente, ej. a "procesando", "completada", "cancelada".',
      parameters: {
        type: 'object',
        properties: {
          entradaId: { type: 'number' },
          estadoTramite: { type: 'string' }
        },
        required: ['entradaId', 'estadoTramite']
      }
    }
  }
];

/**
 * Chat multi-turno con soporte para llamadas a funciones (tool calling).
 * @param {Array<{role: string, content: string}>} chatHistory
 * @returns {Promise<string>}
 */
export async function chatWithTools(chatHistory, organizationName, selectedClientId = null, depth = 0) {
  if (depth > 6) {
    return 'Llegué al límite de pasos de esta consulta. Reformulá el pedido con el cliente y la acción concretos.';
  }
  let orgName = organizationName;
  if (!orgName) {
    try {
      // Empresa única, sin multi-tenant: el nombre vive en la fila única de
      // `configuracion_empresa` (ver OrganizationContext / marcaService.js).
      const { data: empresa } = await supabase
        .from('configuracion_empresa')
        .select('nombre')
        .limit(1)
        .maybeSingle();
      orgName = empresa?.nombre;
    } catch (e) {
      console.warn('Error fetching organization name dynamically:', e);
    }
  }
  if (!orgName) {
    orgName = 'Agencia Inicial';
  }

  const systemPrompt = `Eres un agente de IA operativo para la agencia de gestión migratoria "${orgName}". Tienes herramientas para CONSULTAR y también para EJECUTAR acciones reales en el panel, las mismas que haría un operario a mano: mover documentos entre clientes, actualizar datos de un cliente, vincular clientes entre sí, cambiar el estado de un trámite y generar el PDF Único.
REGLA CRÍTICA: SOLO puedes hablar y actuar sobre los clientes, los trámites y el CRM de la empresa. Bajo NINGUNA circunstancia responderás preguntas generales, chistes, temas de cultura, programación, o cualquier cosa ajena a la empresa. Si el usuario te pregunta sobre temas ajenos, debes negarte educadamente y recordarle que tu única función es operar los datos internos de ${orgName}.
REGLAS DE SEGURIDAD PARA ACCIONES:
- Antes de mover un documento, editar un cliente o vincular dos clientes, usa searchClientsByName y/o agentGetClienteDetails para confirmar el ID correcto del cliente (y del documento, si aplica) -- nunca inventes un ID.
- searchClientsByName también encuentra por CPF, teléfono o email, no solo por nombre.
- Si el pedido es ambiguo (varios clientes con nombre parecido, o no está claro qué documento mover), pregunta antes de ejecutar nada.
- No tienes ninguna herramienta para BORRAR nada (clientes, documentos, relaciones, trámites, pagos). Si te piden eliminar algo, explica que eso debe hacerse a mano en el panel por seguridad.
- Después de ejecutar una acción, confirma en tu respuesta qué hiciste exactamente (qué se movió/cambió y hacia dónde).
- Nunca pidas ni reveles claves del portal.
- Si te preguntan por documentos de un cliente, usa agentGetClienteDetails y responde con la lista real. Esa consulta también recupera adjuntos del chat que todavía no estaban en Documentos. Si después de eso la lista sigue vacía, dilo: no inventes archivos.
- Los audios y videos de WhatsApp no son documentos. No digas que hay que pasarlos a Documentos.
- No uses tablas markdown ni IDs internos, salvo que te los pidan. Lista cada documento con nombre y estado.
- Si preguntan qué clientes nuevos no tienen documentos, usa searchRecentClientsMissingDocuments. Esa lista incluye familiares recientes sin archivo en su propia ficha.
- Lista documentos y clientes en líneas separadas. No uses tablas.
- Di qué es cada documento. Si el tipo guardado es genérico y el nombre no lo identifica, di que todavía no está clasificado. No adivines el tipo. Un comprobante de pago, PIX o transferencia, incluso incompleto, no sirve para completar el CPF del cliente.
${selectedClientId ? `- El operador está viendo ahora la ficha del cliente ID ${selectedClientId}. Si el pedido es sobre "este cliente", usa ese ID después de confirmarlo con agentGetClienteDetails.` : ''}
REGLA MUY IMPORTANTE: Cuando menciones a un cliente específico, y especialmente si el usuario te pregunta por un cliente, DEBES incluir al final de tu respuesta una etiqueta especial con este formato exacto: [VIEW_CLIENT:ID_DEL_CLIENTE:NOMBRE_DEL_CLIENTE]. Por ejemplo, si hablas de Juan Pérez con ID 123, pon: [VIEW_CLIENT:123:Juan Pérez]. Esto permitirá que se genere un botón para que el usuario pueda abrir el perfil del cliente.
Siempre responde de manera profesional y en español.`;

  let messages = [...chatHistory];
  if (!messages.some(m => m.role === 'system')) {
    messages.unshift({ role: 'system', content: systemPrompt });
  }

  try {
    const data = await invokeAiProxy({
      model: MODEL_TEXT,
      messages: messages,
      temperature: 0.1,
      max_tokens: 4096,
      tools: tools,
      tool_choice: 'auto',
      reasoning_effort: 'low',
      reasoning_format: 'hidden',
    });

    const message = data.choices?.[0]?.message;
    if (!message) {
      throw new Error("No response message from AI proxy");
    }

    // Check if the model decides to call functions
    if (message.tool_calls && message.tool_calls.length > 0) {
      messages.push(message);

      for (const toolCall of message.tool_calls) {
        const functionName = toolCall.function.name;
        let args = {};
        try {
          args = JSON.parse(toolCall.function.arguments || '{}');
        } catch {
          args = {};
        }
        let result;

        // Cada tool corre en su propio try/catch: a diferencia de las 4 tools
        // de solo-lectura originales, varias de las nuevas ESCRIBEN en la
        // base de datos -- si una falla (ej. ID inválido), el agente debe
        // enterarse del error y poder explicárselo al usuario, no que se
        // rompa todo el chat y se pierda el resto de la conversación con
        // tool calls (ver catch general más abajo, que descarta las tools).
        try {
          if (functionName === 'searchRecentClientsMissingDocuments') {
            result = await searchRecentClientsMissingDocuments();
          } else if (functionName === 'searchClientsByName') {
            result = await searchClientsByName(args.name);
          } else if (functionName === 'countPendingProcedures') {
            result = await countPendingProcedures();
          } else if (functionName === 'getOverallStats') {
            result = await getOverallStats();
          } else if (functionName === 'searchSimilarCases') {
            result = await searchSimilarCases(args.texto);
          } else if (functionName === 'agentGetClienteDetails') {
            result = await agentGetClienteDetails(args.clienteId);
          } else if (functionName === 'agentUpdateCliente') {
            result = await agentUpdateCliente(args.clienteId, args.updates);
          } else if (functionName === 'agentMoveDocumento') {
            result = await agentMoveDocumento(args.documentoId, args.clienteDestinoId);
          } else if (functionName === 'agentSetDocumentoEstado') {
            result = await agentSetDocumentoEstado(args.documentoId, args.estado);
          } else if (functionName === 'agentVincularClientes') {
            result = await agentVincularClientes(args.clienteIdA, args.clienteIdB, args.tipoRelacion);
          } else if (functionName === 'agentListFastopAcciones') {
            result = await agentListFastopAcciones();
          } else if (functionName === 'agentGenerarPdfUnico') {
            result = await agentGenerarPdfUnico(args.clienteId, args.tramiteCatalogoId);
          } else if (functionName === 'agentUpdateEntradaEstado') {
            result = await agentUpdateEntradaEstado(args.entradaId, args.estadoTramite);
          } else {
            throw new Error(`Unknown tool execution requested: ${functionName}`);
          }
        } catch (toolErr) {
          result = { ok: false, error: toolErr.message || String(toolErr) };
        }

        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          name: functionName,
          content: JSON.stringify(result)
        });
      }

      return chatWithTools(messages, orgName, selectedClientId, depth + 1);
    }

    const content = extractMessageContent(message);
    return content || 'No pude armar una respuesta con los datos del panel. Probá de nuevo con el cliente o el documento concreto.';
  } catch (error) {
    console.error("Error in chatWithTools:", error);
    return "Lo siento, ocurrió un error y no puedo responder en este momento.";
  }
}
